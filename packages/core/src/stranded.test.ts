// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import type { Board, GameState, Player, PlayerId, TrackSegment } from './types.js';
import { asGameId, asPlayerId } from './types.js';
import { CLASSIC_RULESET } from './ruleset.js';
import { reduce } from './reduce.js';
import { chooseBotAction } from './ai.js';
import { cannotRaiseFee, strandedFee, suggestTrackSale, trackSaleValue } from './stranded.js';
import type { Action } from './actions.js';

const P1 = asPlayerId('p1');
const P2 = asPlayerId('p2');
const P3 = asPlayerId('p3');

// Row 0: A (major) – X – Y – B (medium); row 1: D – E – F, open ground.
const A = { q: 0, r: 0 };
const X = { q: 1, r: 0 };
const Y = { q: 2, r: 0 };
const B = { q: 3, r: 0 };
const D = { q: 0, r: 1 };
const E = { q: 1, r: 1 };
const F = { q: 2, r: 1 };

const board: Board = {
  id: 't',
  name: 'T',
  mileposts: [
    { coord: A, terrain: 'plain', city: { name: 'A', size: 'major', produces: ['steel'], great: true } },
    { coord: X, terrain: 'plain' },
    { coord: Y, terrain: 'plain' },
    { coord: B, terrain: 'plain', city: { name: 'B', size: 'medium', produces: ['grain'], great: false } },
    { coord: D, terrain: 'plain' },
    { coord: E, terrain: 'plain' },
    { coord: F, terrain: 'plain' },
  ],
};

/** P2's line from A to B; P1's own track off to the side, worth $8 built. */
const rivalLine: TrackSegment[] = [
  { a: A, b: X, owner: P2, cost: 5 },
  { a: X, b: Y, owner: P2, cost: 1 },
  { a: Y, b: B, owner: P2, cost: 3 },
];
const p1Track: TrackSegment[] = [
  { a: D, b: E, owner: P1, cost: 5 },
  { a: E, b: F, owner: P1, cost: 3 },
];

function player(id: PlayerId, over: Partial<Player> = {}): Player {
  return { id, name: id, color: '#fff', cash: 50, hand: [], train: { tier: 0, at: null, load: [] }, ...over };
}

/** P1's train at X, having come from A: it cannot reverse off the city, so its only way on is P2's track to Y. */
const strandedP1 = (cash = 1, over: Partial<Player> = {}): Player =>
  player(P1, { cash, train: { tier: 0, at: X, from: A, load: [] }, ...over });

function state(over: Partial<GameState> = {}): GameState {
  return {
    id: asGameId('t'),
    board,
    ruleset: CLASSIC_RULESET,
    players: [strandedP1(), player(P2)],
    track: [...rivalLine, ...p1Track],
    demandDeck: [],
    turn: { player: 0, round: 5, seq: 0, phase: 'move', spentThisTurn: 0, movedThisTurn: 0, rented: [] },
    rngState: 1,
    winner: null,
    ...over,
  };
}

const sell = (...segs: TrackSegment[]): Action => ({ type: 'SELL_TRACK', player: P1, segments: segs.map(({ a, b }) => ({ a, b })) });

describe('stranded trains', () => {
  it('a train whose only way on is unpaid rival track, without the fee, is stranded', () => {
    expect(strandedFee(state(), P1)).toBe(4);
    expect(cannotRaiseFee(state(), P1)).toBe(false);
  });

  it('is not stranded with the fee in hand, a way on along own track, or the rival already paid', () => {
    expect(strandedFee(state({ players: [strandedP1(4), player(P2)] }), P1)).toBeNull();
    expect(strandedFee(state({ track: [...rivalLine, ...p1Track, { a: X, b: E, owner: P1 }] }), P1)).toBeNull();
    expect(strandedFee(state({ turn: { ...state().turn, rented: [P2] } }), P1)).toBeNull();
  });

  it('is not stranded at a city where it can deliver a load', () => {
    const atB = strandedP1(1, {
      train: { tier: 0, at: B, from: Y, load: ['steel'] },
      hand: [{ id: 'c', offers: [{ commodity: 'steel', city: 'B', payout: 12 }] }],
    });
    expect(strandedFee(state({ players: [atB, player(P2)] }), P1)).toBeNull();
    expect(strandedFee(state({ players: [{ ...atB, hand: [] }, player(P2)] }), P1)).toBe(4);
  });

  it('is never stranded under rules with no track fee', () => {
    const { trackUseFee: _, ...noFee } = CLASSIC_RULESET;
    expect(strandedFee(state({ ruleset: noFee }), P1)).toBeNull();
  });
});

describe('SELL_TRACK', () => {
  it('pays half the build cost, rounded down on the total, and removes the track', () => {
    const r = reduce(state(), sell(p1Track[0]!));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.state.players[0]!.cash).toBe(1 + 2); // $5 track: $2.50, rounded down
    expect(r.state.track).toHaveLength(4);
    expect(strandedFee(r.state, P1)).toBe(4);

    const both = reduce(state(), sell(...p1Track));
    expect(both.ok && both.state.players[0]!.cash).toBe(1 + 4); // $8 track: $4
  });

  it('lets the train move on, paying the fee to the owner of the track', () => {
    const sold = reduce(state(), sell(...p1Track));
    expect(sold.ok).toBe(true);
    if (!sold.ok) return;
    expect(strandedFee(sold.state, P1)).toBeNull();
    const moved = reduce(sold.state, { type: 'MOVE_TRAIN', player: P1, path: [X, Y, B] });
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    expect(moved.state.players[0]!.cash).toBe(1);
    expect(moved.state.players[1]!.cash).toBe(54);
  });

  it('is refused when not stranded, for track that is not yours, or for track worth under $1', () => {
    expect(reduce(state({ players: [strandedP1(10), player(P2)] }), sell(p1Track[0]!)).ok).toBe(false);
    expect(reduce(state(), sell(rivalLine[2]!)).ok).toBe(false);
    expect(reduce(state(), sell({ a: D, b: F, owner: P1 })).ok).toBe(false);
    expect(reduce(state(), { type: 'SELL_TRACK', player: P1, segments: [] }).ok).toBe(false);
    const cheap = state({ track: [...rivalLine, { a: D, b: E, owner: P1, cost: 1 }] });
    expect(reduce(cheap, sell({ a: D, b: E, owner: P1 })).ok).toBe(false);
  });

  it('values track built before costs were recorded from the board', () => {
    expect(trackSaleValue(state(), [{ a: D, b: E, owner: P1 }, { a: E, b: F, owner: P1 }])).toBe(1);
  });

  it('records what new track cost', () => {
    const s = state({ players: [player(P1)], turn: { ...state().turn, phase: 'build' }, track: [] });
    const r = reduce(s, { type: 'BUILD_TRACK', player: P1, a: A, b: X });
    expect(r.ok && r.state.track[0]!.cost).toBe(1);
  });
});

describe('a player who cannot raise the fee', () => {
  // P1 has $1 and only $1 of track to sell: $1 short of the $4 fee, even selling everything.
  const broke = (players: Player[]): GameState =>
    state({
      players,
      track: [...rivalLine, { a: D, b: E, owner: P1, cost: 2 }],
      turn: { player: players.length - 1, round: 5, seq: players.length - 1, phase: 'build', spentThisTurn: 0, movedThisTurn: 0 },
    });

  it('is out when their turn comes, and the last player left wins', () => {
    const s = broke([strandedP1(1), player(P2)]);
    expect(cannotRaiseFee(s, P1)).toBe(true);
    const r = reduce(s, { type: 'END_PHASE', player: P2 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.state.players[0]!.out).toBe(true);
    expect(r.state.winner).toBe(P2);
  });

  it('is passed over while the others play on, and their track becomes free to use', () => {
    const s = broke([strandedP1(1), player(P2, { train: { tier: 0, at: D, load: [] } }), player(P3)]);
    const r = reduce(s, { type: 'END_PHASE', player: P3 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.state.players[0]!.out).toBe(true);
    expect(r.state.winner).toBeNull();
    expect(r.state.turn.player).toBe(1);

    const moved = reduce(r.state, { type: 'MOVE_TRAIN', player: P2, path: [D, E] });
    expect(moved.ok && moved.state.players[1]!.cash).toBe(50);

    // The next time round, P1's seat is skipped again.
    let t = moved.ok ? moved.state : r.state;
    for (const p of [P2, P2, P3, P3]) {
      const n = reduce(t, { type: 'END_PHASE', player: p });
      expect(n.ok).toBe(true);
      if (n.ok) t = n.state;
    }
    expect(t.turn.player).toBe(1);
  });
});

describe('computer players', () => {
  it('sell track when stranded, loose ends and cheap track first', () => {
    expect(suggestTrackSale(state(), P1)).toHaveLength(2);
    const a = chooseBotAction(state());
    expect(a?.type).toBe('SELL_TRACK');
  });
});
