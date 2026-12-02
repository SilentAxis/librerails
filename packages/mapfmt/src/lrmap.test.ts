// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import { LRMAP_FORMAT, parseLrMap, serializeBoard } from './lrmap.js';

const doc = {
  format: LRMAP_FORMAT,
  version: 1,
  id: 'demo',
  name: 'Demo',
  mileposts: [
    { q: 0, r: 0, terrain: 'plain', city: { name: 'A', size: 'major', produces: ['steel'], great: true } },
    { q: 1, r: 0, terrain: 'mountain' },
  ],
};

describe('lrmap', () => {
  it('parses a valid document into a Board', () => {
    const board = parseLrMap(doc);
    expect(board.id).toBe('demo');
    expect(board.mileposts).toHaveLength(2);
    expect(board.mileposts[0]!.city?.name).toBe('A');
    expect(board.mileposts[1]!.terrain).toBe('mountain');
  });

  it('round-trips through serializeBoard', () => {
    const board = parseLrMap(doc);
    const again = parseLrMap(serializeBoard(board));
    expect(again).toEqual(board);
  });

  it('rejects malformed input', () => {
    expect(() => parseLrMap({ format: 'nope' })).toThrow();
    expect(() => parseLrMap({ format: LRMAP_FORMAT, version: 1, id: 'x', name: 'y', mileposts: [{ q: 0 }] })).toThrow();
  });
});
