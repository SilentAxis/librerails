// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import type { Board, GameState, Player, Ruleset, TrackSegment } from './types.js';
import { asGameId, asPlayerId } from './types.js';
import { DEFAULT_RULESET } from './ruleset.js';
import { reduce } from './reduce.js';

const P1 = asPlayerId('p1');

const A = { q: 0, r: 0 };
const M = { q: 1, r: 0 };
const B = { q: 2, r: 0 };

const board: Board = {
  id: 't',
  name: 'T',
  mileposts: [
    { coord: A, terrain: 'plain', city: { name: 'A', size: 'major', produces: ['steel'], great: true } },
    { coord: M, terrain: 'plain' },
    { coord: B, terrain: 'plain', city: { name: 'B', size: 'medium', produces: ['grain'], great: false } },
  ],
};

const fullTrack: TrackSegment[] = [
  { a: A, b: M, owner: P1 },
  { a: M, b: B, owner: P1 },
];

function player(over: Partial<Player> = {}): Player {
  return {
    id: P1,
    name: 'P1',
    color: '#fff',
    cash: 50,
    hand: [],
    train: { tier: 0, at: null, load: [] },
    ...over,
  };
}

function state(over: Partial<GameState> = {}, ruleset: Ruleset = DEFAULT_RULESET): GameState {
  return {
    id: asGameId('t'),
    board,
    ruleset,
    players: [player()],
    track: fullTrack,
    demandDeck: [],
    turn: { player: 0, phase: 'move', spentThisTurn: 0, movedThisTurn: 0 },
    rngState: 1,
    winner: null,
    ...over,
  };
}

describe('MOVE_TRAIN', () => {
  it('places at a city and moves along own track', () => {
    const r = reduce(state(), { type: 'MOVE_TRAIN', player: P1, path: [A, M, B] });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.state.players[0]!.train.at).toEqual(B);
      expect(r.state.turn.movedThisTurn).toBe(2);
    }
  });

  it('rejects moving off your own track', () => {
    const r = reduce(state({ track: [] }), { type: 'MOVE_TRAIN', player: P1, path: [A, M] });
    expect(r.ok).toBe(false);
  });

  it('rejects exceeding train speed', () => {
    const slow: Ruleset = {
      ...DEFAULT_RULESET,
      trainTiers: [{ name: 'slow', speed: 1, capacity: 2, upgradeCost: 0 }],
    };
    const r = reduce(state({}, slow), { type: 'MOVE_TRAIN', player: P1, path: [A, M, B] });
    expect(r.ok).toBe(false);
  });

  it('rejects moving outside the move phase', () => {
    const r = reduce(state({ turn: { player: 0, phase: 'build', spentThisTurn: 0, movedThisTurn: 0 } }), {
      type: 'MOVE_TRAIN',
      player: P1,
      path: [A, M],
    });
    expect(r.ok).toBe(false);
  });
});

describe('LOAD', () => {
  const transfer = { player: 0, phase: 'transfer' as const, spentThisTurn: 0, movedThisTurn: 0 };

  it('loads a produced commodity at a city', () => {
    const r = reduce(
      state({ players: [player({ train: { tier: 0, at: B, load: [] } })], turn: transfer }),
      { type: 'LOAD', player: P1, commodity: 'grain' },
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.state.players[0]!.train.load).toEqual(['grain']);
  });

  it('rejects loading a commodity the city does not produce', () => {
    const r = reduce(
      state({ players: [player({ train: { tier: 0, at: A, load: [] } })], turn: transfer }),
      { type: 'LOAD', player: P1, commodity: 'grain' },
    );
    expect(r.ok).toBe(false);
  });

  it('rejects loading beyond capacity', () => {
    const r = reduce(
      state({ players: [player({ train: { tier: 0, at: B, load: ['grain', 'grain'] } })], turn: transfer }),
      { type: 'LOAD', player: P1, commodity: 'grain' },
    );
    expect(r.ok).toBe(false);
  });
});

describe('UNLOAD', () => {
  const transfer = { player: 0, phase: 'transfer' as const, spentThisTurn: 0, movedThisTurn: 0 };
  const card = { id: 'd1', offers: [{ commodity: 'grain', city: 'A', payout: 30 }] };
  const d2 = { id: 'd2', offers: [{ commodity: 'steel', city: 'B', payout: 20 }] };

  it('delivers a matching contract: pays out, discards, and redraws', () => {
    const r = reduce(
      state({
        players: [player({ cash: 10, hand: [card], train: { tier: 0, at: A, load: ['grain'] } })],
        demandDeck: [d2],
        turn: transfer,
      }),
      { type: 'UNLOAD', player: P1, commodity: 'grain', cardId: 'd1' },
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      const p = r.state.players[0]!;
      expect(p.cash).toBe(40);
      expect(p.train.load).toEqual([]);
      expect(p.hand.map((c) => c.id)).toEqual(['d2']); // card discarded, replacement drawn
      expect(r.state.demandDeck.map((c) => c.id)).toEqual(['d1']); // the used card goes to the bottom
    }
  });

  it('rejects a contract that does not match the delivery city', () => {
    const r = reduce(
      state({
        players: [player({ hand: [card], train: { tier: 0, at: B, load: ['grain'] } })],
        turn: transfer,
      }),
      { type: 'UNLOAD', player: P1, commodity: 'grain', cardId: 'd1' },
    );
    expect(r.ok).toBe(false);
  });

  it('rejects delivering a commodity not being carried', () => {
    const r = reduce(
      state({
        players: [player({ hand: [card], train: { tier: 0, at: A, load: [] } })],
        turn: transfer,
      }),
      { type: 'UNLOAD', player: P1, commodity: 'grain', cardId: 'd1' },
    );
    expect(r.ok).toBe(false);
  });
});

describe('cargo during the move', () => {
  const move = { player: 0, phase: 'move' as const, spentThisTurn: 0, movedThisTurn: 0 };
  const card = { id: 'd1', offers: [{ commodity: 'grain', city: 'A', payout: 30 }] };

  it('loads at a city, keeps moving with the speed left, and delivers on the way', () => {
    let s = state({ players: [player({ hand: [card], train: { tier: 0, at: B, load: [] } })], turn: move });
    const steps = [
      { type: 'LOAD', player: P1, commodity: 'grain' },
      { type: 'MOVE_TRAIN', player: P1, path: [B, M, A] },
      { type: 'UNLOAD', player: P1, commodity: 'grain', cardId: 'd1' },
    ] as const;
    for (const a of steps) {
      const r = reduce(s, a);
      if (!r.ok) throw new Error(`${a.type}: ${r.error}`);
      s = r.state;
    }
    const p = s.players[0]!;
    expect(s.turn.phase).toBe('move');
    expect(s.turn.movedThisTurn).toBe(2);
    expect(p.cash).toBe(80);
    expect(p.train.load).toEqual([]);
  });

  it('rejects loading between cities', () => {
    const r = reduce(state({ players: [player({ train: { tier: 0, at: M, load: [] } })], turn: move }), {
      type: 'LOAD',
      player: P1,
      commodity: 'grain',
    });
    expect(r.ok).toBe(false);
  });

  it('rejects cargo handling in the build phase', () => {
    const build = { ...move, phase: 'build' as const };
    const r = reduce(state({ players: [player({ train: { tier: 0, at: B, load: [] } })], turn: build }), {
      type: 'LOAD',
      player: P1,
      commodity: 'grain',
    });
    expect(r.ok).toBe(false);
  });
});

describe('DROP_LOAD', () => {
  const move = { player: 0, phase: 'move' as const, spentThisTurn: 0, movedThisTurn: 0 };
  const loaded = (at: typeof A) => player({ cash: 10, train: { tier: 0, at, load: ['steel', 'grain'] } });

  it('dumps one unit at any city for no payout, making room for another load', () => {
    const r = reduce(state({ players: [loaded(B)], turn: move }), { type: 'DROP_LOAD', player: P1, commodity: 'steel' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.state.players[0]!.train.load).toEqual(['grain']);
    expect(r.state.players[0]!.cash).toBe(10);
    const again = reduce(r.state, { type: 'LOAD', player: P1, commodity: 'grain' });
    expect(again.ok).toBe(true);
    if (again.ok) expect(again.state.players[0]!.train.load).toEqual(['grain', 'grain']);
  });

  it('works in the transfer phase too', () => {
    const transfer = { ...move, phase: 'transfer' as const };
    const r = reduce(state({ players: [loaded(A)], turn: transfer }), { type: 'DROP_LOAD', player: P1, commodity: 'grain' });
    expect(r.ok).toBe(true);
  });

  it('rejects dropping between cities, outside the move or transfer, or cargo not carried', () => {
    const build = { ...move, phase: 'build' as const };
    expect(reduce(state({ players: [loaded(M)], turn: move }), { type: 'DROP_LOAD', player: P1, commodity: 'steel' }).ok).toBe(false);
    expect(reduce(state({ players: [loaded(B)], turn: build }), { type: 'DROP_LOAD', player: P1, commodity: 'steel' }).ok).toBe(false);
    expect(reduce(state({ players: [loaded(B)], turn: move }), { type: 'DROP_LOAD', player: P1, commodity: 'wood' }).ok).toBe(false);
  });
});

describe('UPGRADE_TRAIN', () => {
  const build = { player: 0, phase: 'build' as const, spentThisTurn: 0, movedThisTurn: 0 };

  it('upgrades within budget and charges the cost', () => {
    const r = reduce(state({ turn: build }), { type: 'UPGRADE_TRAIN', player: P1, tier: 1 });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.state.players[0]!.train.tier).toBe(1);
      expect(r.state.players[0]!.cash).toBe(50 - DEFAULT_RULESET.trainTiers[1]!.upgradeCost);
    }
  });

  it('rejects an upgrade that exceeds the build budget', () => {
    const r = reduce(state({ turn: build }), { type: 'UPGRADE_TRAIN', player: P1, tier: 3 });
    expect(r.ok).toBe(false); // tier 3 costs 40 > budget 20
  });

  it('only upgrades to a better train: Fast Freight can become Superfreight, not Heavy Freight', () => {
    const fast = state({ players: [player({ train: { tier: 1, at: null, load: [] } })], turn: build });
    expect(reduce(fast, { type: 'UPGRADE_TRAIN', player: P1, tier: 2 }).ok).toBe(false); // Heavy: slower
    expect(reduce(fast, { type: 'UPGRADE_TRAIN', player: P1, tier: 0 }).ok).toBe(false); // back to Freight
    const r = reduce(fast, { type: 'UPGRADE_TRAIN', player: P1, tier: 3 });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.state.players[0]!.train.tier).toBe(3);
      expect(r.state.players[0]!.cash).toBe(30); // pays the $20 difference, within one turn's budget
    }
  });

  it('rejects upgrading outside the build phase', () => {
    const r = reduce(state(), { type: 'UPGRADE_TRAIN', player: P1, tier: 1 });
    expect(r.ok).toBe(false);
  });
});

describe('win condition', () => {
  it('declares a winner when great cities connected and wealth goal met', () => {
    const ruleset: Ruleset = { ...DEFAULT_RULESET, greatCitiesToWin: 1, wealthGoal: 100 };
    const card = { id: 'd1', offers: [{ commodity: 'grain', city: 'A', payout: 30 }] };
    const r = reduce(
      state(
        {
          players: [player({ cash: 80, hand: [card], train: { tier: 0, at: A, load: ['grain'] } })],
          turn: { player: 0, phase: 'transfer', spentThisTurn: 0, movedThisTurn: 0 },
        },
        ruleset,
      ),
      { type: 'UNLOAD', player: P1, commodity: 'grain', cardId: 'd1' },
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.state.players[0]!.cash).toBe(110);
      expect(r.state.winner).toBe(P1);
    }
  });
});
