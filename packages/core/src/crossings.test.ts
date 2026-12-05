// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import { bridgeCost, riverCrossings } from './crossings.js';
import { landDistances } from './demand.js';
import { reduce } from './reduce.js';
import { DEFAULT_RULESET } from './ruleset.js';
import { segmentKey } from './grid.js';
import type { Board, GameState } from './types.js';
import { asGameId, asPlayerId } from './types.js';

const P1 = asPlayerId('p1');
const A = { q: 0, r: 0 };
const B = { q: 1, r: 0 };
const C = { q: 0, r: 1 };

// An invented board: a river runs north-south between q=0 and q=1.
const board: Board = {
  id: 'river',
  name: 'River',
  mileposts: [
    { coord: A, terrain: 'plain', city: { name: 'A', size: 'small', produces: [], great: false } },
    { coord: B, terrain: 'plain' },
    { coord: C, terrain: 'plain' },
  ],
  features: [{ kind: 'river', path: [0.5, -1, 0.5, 0.25, 0.6, 2] }],
};

function state(): GameState {
  return {
    id: asGameId('g'),
    board,
    ruleset: DEFAULT_RULESET,
    players: [{ id: P1, name: 'P1', color: '#fff', cash: 50, hand: [], train: { tier: 0, at: null, load: [] } }],
    track: [],
    demandDeck: [],
    turn: { player: 0, phase: 'build', spentThisTurn: 0, movedThisTurn: 0 },
    rngState: 1,
    winner: null,
  };
}

describe('river crossings', () => {
  it('finds the segments a river cuts, and only those', () => {
    const set = riverCrossings(board);
    expect(set.has(segmentKey(A, B))).toBe(true);
    expect(set.has(segmentKey(A, C))).toBe(false);
  });

  it('ignores coastlines and borders', () => {
    const coast: Board = { ...board, features: [{ kind: 'coast', path: [0.5, -1, 0.5, 2] }] };
    expect(riverCrossings(coast).size).toBe(0);
  });

  it('charges the bridge surcharge on top of the terrain cost', () => {
    const s = state();
    expect(bridgeCost(s, A, B)).toBe(2);
    const over = reduce(s, { type: 'BUILD_TRACK', player: P1, a: A, b: B });
    const along = reduce(s, { type: 'BUILD_TRACK', player: P1, a: A, b: C });
    expect(over.ok && over.state.players[0]!.cash).toBe(47);
    expect(along.ok && along.state.players[0]!.cash).toBe(49);
  });

  it('is free when the ruleset sets no bridge cost', () => {
    const s = { ...state(), ruleset: { ...DEFAULT_RULESET, riverCrossingCost: 0 } };
    expect(bridgeCost(s, A, B)).toBe(0);
  });

  it('rejects an open-water shortcut and charges for the narrow crossing and grade', () => {
    const s: GameState = {
      ...state(),
      board: {
        ...board,
        features: [],
        trackLinks: [{ a: B, b: A, water: 'blocked' }, { a: A, b: C, water: 'bridge', gradeCost: 1 }],
      },
    };
    expect(reduce(s, { type: 'BUILD_TRACK', player: P1, a: A, b: B })).toEqual({
      ok: false, error: 'open water blocks this segment',
    });
    const over = reduce(s, { type: 'BUILD_TRACK', player: P1, a: A, b: C });
    expect(over.ok && over.state.players[0]!.cash).toBe(46);
    expect(landDistances(s.board, [A]).get('1,0')).toBe(2);
  });
});
