// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import { BUILTIN_MAPS, listBuiltinMaps, loadBuiltinBoard } from './index.js';

describe('built-in maps', () => {
  it('lists demo-loop', () => {
    expect(listBuiltinMaps().some((m) => m.id === 'demo-loop')).toBe(true);
  });

  it('loads demo-loop as a valid board with a great city', () => {
    const board = loadBuiltinBoard('demo-loop');
    expect(board.id).toBe('demo-loop');
    expect(board.mileposts.length).toBeGreaterThan(0);
    expect(board.mileposts.some((m) => m.city?.great)).toBe(true);
  });

  it('throws on an unknown map id', () => {
    expect(() => loadBuiltinBoard('nope')).toThrow();
  });

  it('every built-in map parses into a valid board', () => {
    for (const id of Object.keys(BUILTIN_MAPS)) {
      expect(() => loadBuiltinBoard(id)).not.toThrow();
    }
  });
});
