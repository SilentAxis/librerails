// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import type { Board } from './types.js';
import { asGameId, asPlayerId } from './types.js';
import { createGame } from './game.js';
import { reduce } from './reduce.js';

const board: Board = {
  id: 'test',
  name: 'Test Line',
  mileposts: [
    {
      coord: { q: 0, r: 0 },
      terrain: 'plain',
      city: { name: 'Alpha', size: 'major', produces: ['coal'], great: true },
    },
    { coord: { q: 1, r: 0 }, terrain: 'plain' },
    { coord: { q: 2, r: 0 }, terrain: 'mountain' },
  ],
};

function newGame() {
  return createGame({
    id: asGameId('g1'),
    board,
    players: [
      { id: 'p1', name: 'P1', color: 'red' },
      { id: 'p2', name: 'P2', color: 'blue' },
    ],
    seed: 42,
  });
}

describe('BUILD_TRACK', () => {
  it('builds a first segment from a city and charges terrain cost', () => {
    const g = newGame();
    const r = reduce(g, { type: 'BUILD_TRACK', player: asPlayerId('p1'), a: { q: 0, r: 0 }, b: { q: 1, r: 0 } });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.state.track).toHaveLength(1);
      expect(r.state.players[0]!.cash).toBe(g.ruleset.startingCash - 1);
      expect(r.state.turn.spentThisTurn).toBe(1);
    }
  });

  it('rejects a first segment that touches no city', () => {
    const r = reduce(newGame(), {
      type: 'BUILD_TRACK',
      player: asPlayerId('p1'),
      a: { q: 1, r: 0 },
      b: { q: 2, r: 0 },
    });
    expect(r.ok).toBe(false);
  });

  it('rejects building when it is not your turn', () => {
    const r = reduce(newGame(), {
      type: 'BUILD_TRACK',
      player: asPlayerId('p2'),
      a: { q: 0, r: 0 },
      b: { q: 1, r: 0 },
    });
    expect(r.ok).toBe(false);
  });

  it('rejects non-adjacent mileposts', () => {
    const r = reduce(newGame(), {
      type: 'BUILD_TRACK',
      player: asPlayerId('p1'),
      a: { q: 0, r: 0 },
      b: { q: 2, r: 0 },
    });
    expect(r.ok).toBe(false);
  });
});

describe('END_PHASE', () => {
  it('cycles build → move → transfer → end → next player', () => {
    let s = newGame();
    for (let i = 0; i < 4; i++) {
      const r = reduce(s, { type: 'END_PHASE', player: asPlayerId('p1') });
      expect(r.ok).toBe(true);
      if (r.ok) s = r.state;
    }
    expect(s.turn.player).toBe(1);
    expect(s.turn.phase).toBe('build');
    expect(s.turn.spentThisTurn).toBe(0);
  });
});

describe('determinism', () => {
  it('produces an identical initial state for the same seed', () => {
    expect(JSON.stringify(newGame())).toEqual(JSON.stringify(newGame()));
  });
});
