// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import { areAdjacent, asGameId, asPlayerId, createGame, reduce } from '@librerails/core';
import type { Coord } from '@librerails/core';
import { importBoard, importMap, ImportError, IMPORTED_LICENSE } from '../importer.js';
import { parseLrMap, serializeBoard } from '../lrmap.js';
import { convertLegacyMap, parsePosition, toAxial } from './legacyCrayonRail.js';

// An invented file in the legacy layout. No real map content.
const FIXTURE = [
  '[map]',
  'name=Test Plains',
  'version=1.0',
  'milepostsx=4',
  'milepostsy=2',
  '',
  '[dots]',
  'AC2;C;;Alphaton', //  x=2,  y=2 → (0, 0) city
  'AG4;M', //            x=6,  y=4 → (1, 0)
  'AK2;N', //            x=10, y=2 → (2,-1)
  'AK6;C;;Betaburg', //  x=10, y=6 → (2, 0) city
  'AC6;H', //            x=2,  y=6 → (0, 1)
  'AO4;Q', //            x=14, y=4 → (3,-1) unknown code
  'ab3;R', //            fine-grid river point
  'ab5;O', //            fine-grid coastline point
  'AD2;N', //            x=3: not on the milepost grid
  'AC2;N', //            duplicate of (0, 0)
  '',
  '[cities]',
  'Alphaton;2;0;0;Widgets|Gizmos;;1;1',
  'Betaburg;0;0;0;;;0;1',
  'Gammaville;1;0;0;Sprockets;;0;1',
  '',
  '[demands]',
  '1;Alphaton;Widgets;10;Betaburg;Gizmos;12;Alphaton;Sprockets;9',
].join('\r\n');

const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);

describe('positions', () => {
  it('decodes letters as base-26 columns and case as the point kind', () => {
    expect(parsePosition('AC2')).toEqual({ x: 2, y: 2, milepost: true });
    expect(parsePosition('BA10')).toEqual({ x: 26, y: 10, milepost: true });
    expect(parsePosition('ab3')).toEqual({ x: 1, y: 3, milepost: false });
    expect(parsePosition('Ab3')).toBeNull();
    expect(parsePosition('A3')).toBeNull();
  });

  it('maps every file neighbour offset to an axial neighbour', () => {
    const origin = { x: 10, y: 6 }; // a milepost: x ≡ 2 (mod 8) with y ≡ 2 (mod 4)
    const o = toAxial(origin)!;
    const offsets = [
      [0, 4],
      [0, -4],
      [4, 2],
      [4, -2],
      [-4, 2],
      [-4, -2],
    ] as const;
    for (const [dx, dy] of offsets) {
      const n = toAxial({ x: origin.x + dx, y: origin.y + dy });
      expect(n, `offset ${dx},${dy}`).not.toBeNull();
      expect(areAdjacent(o, n!)).toBe(true);
    }
    expect(toAxial({ x: 3, y: 2 })).toBeNull();
    expect(toAxial({ x: 2, y: 4 })).toBeNull();
  });
});

describe('convertLegacyMap', () => {
  const { map, warnings } = convertLegacyMap(bytes(FIXTURE));
  const at = (q: number, r: number) => map.mileposts.find((m) => m.q === q && m.r === r);

  it('imports mileposts, terrain and cities on a flat-top layout', () => {
    expect(map.name).toBe('Test Plains');
    expect(map.id).toBe('imported-test-plains');
    expect(map.layout).toBe('flat');
    expect(map.mileposts).toHaveLength(6);
    expect(at(0, 0)?.city).toEqual({ name: 'Alphaton', size: 'major', produces: ['widgets', 'gizmos'], great: true });
    expect(at(2, 0)?.city).toMatchObject({ name: 'Betaburg', size: 'small', produces: [] });
    expect(at(1, 0)?.terrain).toBe('mountain');
    expect(at(0, 1)?.terrain).toBe('hill');
    expect(at(2, -1)?.terrain).toBe('plain');
  });

  it('marks the result as the user’s own, not redistributable', () => {
    expect(map.license).toBe(IMPORTED_LICENSE);
    expect(map.attribution).toMatch(/not for redistribution/i);
  });

  it('reports what it skipped or guessed instead of failing silently', () => {
    const all = warnings.join('\n');
    expect(all).toMatch(/terrain code "Q"/);
    expect(at(3, -1)?.terrain).toBe('plain');
    expect(all).toMatch(/2 river\/lake\/coastline drawing point/);
    expect(all).toMatch(/1 grid point\(s\) with unreadable positions/);
    expect(all).toMatch(/1 duplicate milepost/);
    expect(all).toMatch(/1 city record\(s\) have no milepost/);
    expect(all).toMatch(/demand cards are not imported/);
  });

  it('rejects files that are not maps', () => {
    expect(() => convertLegacyMap(bytes('[other]\r\nx=1'))).toThrow(ImportError);
    expect(() => convertLegacyMap(bytes('[map]\r\nname=Empty\r\n[dots]\r\n'))).toThrow(/no mileposts/);
  });
});

describe('registry', () => {
  it('recognises the format by content and extension', () => {
    expect(importMap(bytes(FIXTURE), '.ebm').map.name).toBe('Test Plains');
    expect(importMap(bytes(FIXTURE)).map.name).toBe('Test Plains');
    expect(() => importMap(bytes(FIXTURE), '.txt')).toThrow(ImportError);
    expect(() => importMap(bytes('{"format":"x"}'))).toThrow(ImportError);
  });

  it('produces a board the engine can play on, and that round-trips through .lrmap', () => {
    const board = importBoard(bytes(FIXTURE), '.ebm');
    expect(board.layout).toBe('flat');
    expect(parseLrMap(serializeBoard(board))).toEqual(board);

    const P1 = asPlayerId('p1');
    let s = createGame({ id: asGameId('t'), board, players: [{ id: 'p1', name: 'A', color: '#f00' }] });
    const a: Coord = { q: 0, r: 0 };
    const b: Coord = { q: 1, r: 0 };
    const r = reduce(s, { type: 'BUILD_TRACK', player: P1, a, b });
    expect(r.ok).toBe(true);
    s = (r as { state: typeof s }).state;
    expect(s.track).toHaveLength(1);
  });
});
