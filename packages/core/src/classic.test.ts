// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import type { Action } from './actions.js';
import { createGame } from './game.js';
import { reduce, seatOrder } from './reduce.js';
import { CLASSIC_RULESET } from './ruleset.js';
import type { Board, City, Coord, DemandCard, GameState, Milepost, Player, TrackSegment } from './types.js';
import { asGameId, asPlayerId } from './types.js';

const P1 = asPlayerId('p1');
const P2 = asPlayerId('p2');
const P3 = asPlayerId('p3');

const major = (name: string): City => ({ name, size: 'major', produces: ['steel'], great: true });
const small = (name: string): City => ({ name, size: 'small', produces: ['grain'], great: false });

// An invented strip: Alpha(major) - plain - mountain - Sml(small) - plain - Beta(major)
// along r=0, a second line along r=-1 from Alpha to Beta, and two mileposts on r=1
// beside Sml.
const C = (q: number, r = 0): Coord => ({ q, r });
const board: Board = {
  id: 'strip',
  name: 'Strip',
  mileposts: [
    { coord: C(0), terrain: 'plain', city: major('Alpha') },
    { coord: C(1), terrain: 'plain' },
    { coord: C(2), terrain: 'mountain' },
    { coord: C(3), terrain: 'plain', city: small('Sml') },
    { coord: C(4), terrain: 'plain' },
    { coord: C(5), terrain: 'plain', city: major('Beta') },
    ...[1, 2, 3, 4, 5].map((q) => ({ coord: C(q, -1), terrain: 'plain' as const })),
    { coord: C(2, 1), terrain: 'plain' },
    { coord: C(3, 1), terrain: 'plain' },
  ] satisfies Milepost[],
};

function player(id: string, over: Partial<Player> = {}): Player {
  return { id: asPlayerId(id), name: id, color: '#fff', cash: 50, hand: [], train: { tier: 0, at: null, load: [] }, ...over };
}

/** A classic game in its third round (normal turns), p1 to play, in the move phase. */
function midGame(over: Partial<GameState> = {}): GameState {
  return {
    id: asGameId('c'),
    board,
    ruleset: CLASSIC_RULESET,
    players: [player('p1'), player('p2'), player('p3')],
    track: [],
    demandDeck: [],
    turn: { player: 0, round: 3, seq: 0, phase: 'move', spentThisTurn: 0, movedThisTurn: 0, majorBuilds: 0, rented: [], acted: false },
    rngState: 1,
    winner: null,
    firstPlayer: 0,
    ...over,
  };
}

const build = (s: GameState): GameState => ({ ...s, turn: { ...s.turn, phase: 'build' } });
const seg = (a: Coord, b: Coord, owner = P1): TrackSegment => ({ a, b, owner });

function run(s: GameState, actions: readonly Action[]): GameState {
  for (const a of actions) {
    const r = reduce(s, a);
    if (!r.ok) throw new Error(`${a.type}: ${r.error}`);
    s = r.state;
  }
  return s;
}

const card = (id: string, payout: number): DemandCard => ({ id, offers: [{ commodity: 'steel', city: 'Beta', payout }] });

describe('classic rules: turn order', () => {
  it('opens with the biggest payout, two build-only rounds, switchback, then operate-then-build', () => {
    // Three players get one card each from a three-card deck; seat 2 (p2) gets the 30.
    const g = createGame({
      id: asGameId('g'),
      board,
      ruleset: { ...CLASSIC_RULESET, handSize: 1 },
      players: [P1, P2, P3].map((id) => ({ id, name: id, color: '#fff' })),
      demandDeck: [card('a', 10), card('b', 30), card('c', 20)],
      seed: 3,
    });
    const first = g.players.findIndex((p) => p.hand[0]?.offers[0]?.payout === 30);
    expect(g.firstPlayer).toBe(first);
    expect(g.turn).toMatchObject({ player: first, round: 1, phase: 'build' });

    // Every turn of rounds 1 and 2 is a single build phase; record who plays.
    const seats: number[] = [];
    let s = g;
    for (let i = 0; i < 6; i++) {
      seats.push(s.turn.player);
      expect(s.turn.phase).toBe('build');
      s = run(s, [{ type: 'END_PHASE', player: s.players[s.turn.player]!.id }]);
    }
    const r1 = seatOrder(g, 1);
    expect(seats).toEqual([...r1, ...[...r1].reverse()]);
    // Round 3: back to the normal order, and the move comes first.
    expect(s.turn).toMatchObject({ player: r1[0], round: 3, phase: 'move' });
    s = run(s, [{ type: 'END_PHASE', player: s.players[s.turn.player]!.id }]);
    expect(s.turn.phase).toBe('build');
    s = run(s, [{ type: 'END_PHASE', player: s.players[s.turn.player]!.id }]);
    expect(s.turn).toMatchObject({ player: r1[1], round: 3, phase: 'move' });
  });
});

describe('classic rules: building', () => {
  it('starts only from a major city, and prices cities and mountains', () => {
    const s = build(midGame());
    expect(reduce(s, { type: 'BUILD_TRACK', player: P1, a: C(3), b: C(4) }).ok).toBe(false); // small city
    const t = run(s, [
      { type: 'BUILD_TRACK', player: P1, a: C(0), b: C(1) }, // into plain: 1
      { type: 'BUILD_TRACK', player: P1, a: C(1), b: C(2) }, // into mountain: 2
      { type: 'BUILD_TRACK', player: P1, a: C(2), b: C(3) }, // into a small city: 3
      { type: 'BUILD_TRACK', player: P1, a: C(5), b: C(4) }, // a second piece, from another major: 1
    ]);
    expect(t.players[0]!.cash).toBe(50 - 7);
    expect(t.turn.spentThisTurn).toBe(7);
  });

  it('charges 5 to build into a major city', () => {
    const s = build(midGame({ track: [seg(C(3), C(4))] }));
    const t = run(s, [{ type: 'BUILD_TRACK', player: P1, a: C(4), b: C(5) }]);
    expect(t.players[0]!.cash).toBe(45);
  });

  it('allows only two segments out of major cities per turn', () => {
    const s = build(midGame());
    const t = run(s, [
      { type: 'BUILD_TRACK', player: P1, a: C(0), b: C(1) },
      { type: 'BUILD_TRACK', player: P1, a: C(5), b: C(4) },
    ]);
    const third = reduce(t, { type: 'BUILD_TRACK', player: P1, a: C(5), b: C(5, -1) });
    expect(third.ok).toBe(false);
    if (!third.ok) expect(third.error).toMatch(/out of major cities/);
  });

  it('lets only two players into a small city', () => {
    const track = [seg(C(2), C(3), P1), seg(C(4), C(3), P2), seg(C(2, 1), C(3, 1), P3)];
    const s = build(midGame({ track, turn: { ...midGame().turn, player: 2, phase: 'build' } }));
    const r = reduce(s, { type: 'BUILD_TRACK', player: P3, a: C(3, 1), b: C(3) });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/2 players/);
  });
});

describe('classic rules: running trains', () => {
  const line = [seg(C(0), C(1), P1), seg(C(1), C(2), P1), seg(C(2), C(3), P2), seg(C(3), C(4), P2)];

  it("charges 4 once per turn to each opponent whose track is used, paid to them", () => {
    const s = midGame({ track: line, players: [player('p1', { train: { tier: 0, at: C(0), load: [] } }), player('p2'), player('p3')] });
    const t = run(s, [
      { type: 'MOVE_TRAIN', player: P1, path: [C(0), C(1), C(2), C(3)] },
      { type: 'MOVE_TRAIN', player: P1, path: [C(3), C(4)] },
    ]);
    expect(t.players[0]!.cash).toBe(46);
    expect(t.players[1]!.cash).toBe(54);
  });

  it('reverses only at a city', () => {
    const s = midGame({ track: line, players: [player('p1', { train: { tier: 0, at: C(0), load: [] } }), player('p2'), player('p3')] });
    expect(reduce(s, { type: 'MOVE_TRAIN', player: P1, path: [C(0), C(1), C(2), C(1)] }).ok).toBe(false);
    expect(reduce(s, { type: 'MOVE_TRAIN', player: P1, path: [C(0), C(1), C(2), C(3), C(2)] }).ok).toBe(true); // turned at Sml
    // Facing is kept between moves: stopping at q=2 and then turning back is still a reversal.
    const t = run(s, [{ type: 'MOVE_TRAIN', player: P1, path: [C(0), C(1), C(2)] }]);
    expect(reduce(t, { type: 'MOVE_TRAIN', player: P1, path: [C(2), C(1)] }).ok).toBe(false);
  });
});

describe('classic rules: hands and winning', () => {
  it('trades the whole hand in place of the turn, but only before doing anything', () => {
    const s = midGame({
      players: [player('p1', { hand: [card('a', 1), card('b', 2), card('c', 3)] }), player('p2'), player('p3')],
      demandDeck: [card('d', 4), card('e', 5), card('f', 6)],
    });
    const t = run(s, [{ type: 'DISCARD_HAND', player: P1 }]);
    expect(t.players[0]!.hand.map((c) => c.id)).toEqual(['d', 'e', 'f']);
    expect(t.demandDeck.map((c) => c.id)).toEqual(['a', 'b', 'c']);
    expect(t.turn.player).toBe(1);
    const moved = run(s, [{ type: 'END_PHASE', player: P1 }]);
    expect(reduce(moved, { type: 'DISCARD_HAND', player: P1 }).ok).toBe(false);
  });

  /** p1 (along r=0) and p2 (along r=-1) both join Alpha and Beta; cash decides. */
  function finish(cash1: number, cash2: number): GameState {
    const rules = { ...CLASSIC_RULESET, greatCitiesToWin: 2, wealthGoal: 100 };
    const path = (cs: Coord[], o: typeof P1) => cs.slice(1).map((c, i) => seg(cs[i]!, c, o));
    const track = [
      ...path([C(0), C(1), C(2), C(3), C(4), C(5)], P1),
      ...path([C(0), C(1, -1), C(2, -1), C(3, -1), C(4, -1), C(5, -1), C(5)], P2),
    ];
    return midGame({ ruleset: rules, track, players: [player('p1', { cash: cash1 }), player('p2', { cash: cash2 }), player('p3')] });
  }

  it('settles the win at the end of the round, not mid-round', () => {
    let s = finish(300, 50);
    const end = (id: typeof P1) => ({ type: 'END_PHASE', player: id }) as const;
    s = run(s, [end(P1), end(P1)]); // p1 qualifies at the end of the turn
    expect(s.winner).toBeNull();
    expect(s.finishers).toEqual([P1]);
    s = run(s, [end(P2), end(P2), end(P3), end(P3)]);
    expect(s.winner).toBe(P1);
  });

  it('gives the win to the most cash, and raises the goal on a tie', () => {
    const end = (id: typeof P1) => ({ type: 'END_PHASE', player: id }) as const;
    const all = [end(P1), end(P1), end(P2), end(P2), end(P3), end(P3)];
    expect(run(finish(300, 400), all).winner).toBe(P2);
    const tied = run(finish(300, 300), all);
    expect(tied.winner).toBeNull();
    expect(tied.wealthGoalRaise).toBe(50);
  });
});
