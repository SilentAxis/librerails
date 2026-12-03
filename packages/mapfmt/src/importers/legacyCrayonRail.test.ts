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
  'AC6;H', //            x=2,  y=6 → (0, 1) water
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
    expect(at(0, 0)?.city).toEqual({ name: 'Alphaton', size: 'major', produces: ['widgets', 'gizmos'], great: true });
    expect(at(2, 0)?.city).toMatchObject({ name: 'Betaburg', size: 'small', produces: [] });
    expect(at(1, 0)?.terrain).toBe('mountain');
    expect(at(2, -1)?.terrain).toBe('plain');
  });

  it('fills the whole grid: unlisted points on land are plain, water points are left out', () => {
    // 4 × 2 grid = 8 points: 6 listed (one of them water) plus 2 unlisted.
    expect(map.mileposts).toHaveLength(7);
    expect(at(1, -1)?.terrain).toBe('plain');
    expect(at(3, -2)?.terrain).toBe('plain');
    expect(at(0, 1)).toBeUndefined();
  });

  it('marks the result as the user’s own, not redistributable', () => {
    expect(map.license).toBe(IMPORTED_LICENSE);
    expect(map.attribution).toMatch(/not for redistribution/i);
  });

  it('reports what it skipped or guessed instead of failing silently', () => {
    const all = warnings.join('\n');
    expect(all).toMatch(/terrain code "Q"/);
    expect(at(3, -1)?.terrain).toBe('plain');
    expect(all).toMatch(/2 river\/lake\/coastline\/border drawing point/);
    expect(all).toMatch(/2 unlisted grid point\(s\) on land added/);
    expect(all).toMatch(/1 grid point\(s\) marked as water/);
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

describe('land and water', () => {
  // A coastline (lowercase O points) runs down x = 8 and splits the grid:
  // a city on the west side, a water point on the east side.
  const coast = Array.from({ length: 8 }, (_, y) => `ai${y};O`);
  const file = [
    '[map]',
    'name=Coast Test',
    'milepostsx=4',
    'milepostsy=2',
    '[dots]',
    'AC2;C;;Westport',
    'AO4;H',
    ...coast,
    '[cities]',
    'Westport;1;0;0;Fish;;0;1',
  ].join('\r\n');

  it('adds unlisted points only on the land side of the coastline', () => {
    const { map } = convertLegacyMap(bytes(file));
    const keys = map.mileposts.map((m) => `${m.q},${m.r}`).sort();
    // West of the coast: x = 2 and 6 → q = 0 and 1. East (q = 2, 3) is sea.
    expect(keys).toEqual(['0,0', '0,1', '1,-1', '1,0']);
    expect(map.mileposts.every((m) => m.q <= 1)).toBe(true);
  });

  it('keeps the coastline as a line to draw, in axial units, through .lrmap', () => {
    const { map } = convertLegacyMap(bytes(file));
    expect(map.features).toHaveLength(1);
    const coastline = map.features![0]!;
    expect(coastline.kind).toBe('coast');
    // Eight points down x = 8 (q = 1.5), one end to the other.
    expect(coastline.path).toHaveLength(16);
    const qs = coastline.path.filter((_, i) => i % 2 === 0);
    expect(new Set(qs)).toEqual(new Set([1.5]));
    const board = parseLrMap(map);
    expect(board.features).toEqual(map.features);
    expect(parseLrMap(serializeBoard(board))).toEqual(board);
  });

  it('rejects malformed features', () => {
    const { map } = convertLegacyMap(bytes(file));
    expect(() => parseLrMap({ ...map, features: [{ kind: 'lava', path: [0, 0, 1, 1] }] })).toThrow(/kind/);
    expect(() => parseLrMap({ ...map, features: [{ kind: 'river', path: [0, 0, 1] }] })).toThrow(/path/);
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
