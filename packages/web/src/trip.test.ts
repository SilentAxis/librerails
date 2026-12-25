// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import { asGameId, asPlayerId, CLASSIC_RULESET, createGame, HOUSE_RULESET, reduce } from '@librerails/core';
import type { Board, Coord, GameState, Ruleset, TrackSegment } from '@librerails/core';
import { planTrip, tripGoal, tripStep, turnsLeft, wayAhead, type Trip } from './trip';

const P1 = asPlayerId('p1');
const P2 = asPlayerId('p2');
const at = (q: number): Coord => ({ q, r: 0 });
const way = (from: number, to: number): Coord[] => Array.from({ length: to - from + 1 }, (_, i) => at(from + i));

/** A line of 31 mileposts: West at 0, Midway at 18, East at 30. */
const board: Board = {
  id: 'l',
  name: 'L',
  mileposts: Array.from({ length: 31 }, (_, q) => {
    const name = ({ 0: 'West', 18: 'Midway', 30: 'East' } as Record<number, string>)[q];
    return {
      coord: at(q),
      terrain: 'plain' as const,
      ...(name ? { city: { name, size: 'major' as const, produces: [name === 'Midway' ? 'coal' : name], great: true } } : {}),
    };
  }),
};

/** p1's train at West, about to move (9 a turn), on a finished line of p1's. */
function game(ruleset: Ruleset = CLASSIC_RULESET, rival: (q: number) => boolean = () => false): GameState {
  const g = createGame({
    id: asGameId('g'),
    board,
    ruleset,
    players: ['p1', 'p2'].map((id) => ({ id, name: id, color: '#888' })),
  });
  const track: TrackSegment[] = way(0, 29).map((a) => ({ a, b: at(a.q + 1), owner: rival(a.q) ? P2 : P1, cost: 1 }));
  return {
    ...g,
    track,
    players: g.players.map((p) => ({ ...p, train: { ...p.train, at: at(0) } })),
    turn: { ...g.turn, player: 0, round: 5, seq: 0, phase: 'move' },
  };
}

const play = (s: GameState, actions: readonly Parameters<typeof reduce>[1][]): GameState =>
  actions.reduce((g, a) => {
    const r = reduce(g, a);
    if (!r.ok) throw new Error(r.error);
    return r.state;
  }, s);

/** p2 passes; back to p1. */
const passRival = (s: GameState): GameState => {
  let g = s;
  while (g.players[g.turn.player]!.id === P2) g = play(g, [{ type: 'END_PHASE', player: P2 }]);
  return g;
};

const trainAt = (s: GameState): number => s.players[0]!.train.at!.q;
const trip = (skipBuild = false, to = 30): Trip => ({ path: way(0, to), skipBuild });

describe('planTrip', () => {
  it('says how many turns a long way takes, this one included', () => {
    expect(planTrip(game(), P1, way(0, 30))).toEqual({ steps: 30, turns: 4 });
    expect(planTrip(game(), P1, way(0, 18))).toEqual({ steps: 18, turns: 2 });
    const moved = game();
    const used = { ...moved, turn: { ...moved.turn, movedThisTurn: 9 } };
    expect(planTrip(used, P1, way(0, 18))!.turns).toBe(2);
  });

  it('has nothing to say about a way that fits this turn, or that has no track', () => {
    expect(planTrip(game(), P1, way(0, 9))).toBeNull();
    const cut = game();
    expect(planTrip({ ...cut, track: cut.track.slice(0, 20) }, P1, way(0, 30))).toBeNull();
  });

  it('warns of the fee for other players’ track', () => {
    expect(planTrip(game(CLASSIC_RULESET, (q) => q > 20), P1, way(0, 30))!.fee).toBe(4);
  });
});

describe('tripStep', () => {
  it('drives turn by turn and arrives, leaving each build phase to the player', () => {
    let s = game();
    const seen: number[] = [];
    for (let turn = 0; turn < 4; turn++) {
      const step = tripStep(s, P1, trip());
      expect(step.kind).toBe(turn < 3 ? 'go' : 'arrive');
      if (step.kind !== 'go' && step.kind !== 'arrive') return;
      s = play(s, step.actions);
      seen.push(trainAt(s));
      if (turn === 3) break;
      expect(s.turn).toMatchObject({ player: 0, phase: 'build' });
      expect(tripStep(s, P1, trip()).kind).toBe('none');
      s = passRival(play(s, [{ type: 'END_PHASE', player: P1 }]));
    }
    expect(seen).toEqual([9, 18, 27, 30]);
    // At the end the rest of the turn is the player's, to load or deliver.
    expect(s.turn).toMatchObject({ player: 0, phase: 'move' });
  });

  it('can pass the rest of each turn', () => {
    const step = tripStep(game(), P1, trip(true));
    if (step.kind !== 'go') throw new Error(step.kind);
    expect(play(game(), step.actions).turn.player).toBe(1);
  });

  it('works under rules that build first', () => {
    const s = game(HOUSE_RULESET);
    const building: GameState = { ...s, turn: { ...s.turn, phase: 'build' } };
    expect(tripStep(building, P1, trip()).kind).toBe('none');
    const skip = tripStep(building, P1, trip(true));
    if (skip.kind !== 'go') throw new Error(skip.kind);
    expect(play(building, skip.actions).turn.phase).toBe('move');
    // Nothing is left to do after the move, so the turn ends.
    const move = tripStep(s, P1, trip());
    if (move.kind !== 'go') throw new Error(move.kind);
    expect(play(s, move.actions).turn.player).toBe(1);
  });

  it('stays in the move where there is something to deliver or load', () => {
    const s = game();
    const from9: GameState = {
      ...s,
      players: s.players.map((p, i) =>
        i === 0
          ? { ...p, train: { ...p.train, at: at(9) }, hand: [{ id: 'c', offers: [{ commodity: 'coal', city: 'East', payout: 20 }] }] }
          : p,
      ),
    };
    const step = tripStep(from9, P1, trip(true));
    if (step.kind !== 'go') throw new Error(step.kind);
    expect(step.actions.map((a) => a.type)).toEqual(['MOVE_TRAIN']);
    expect(trainAt(play(from9, step.actions))).toBe(18);
  });

  it('waits when the train cannot move, and stops when the way is lost', () => {
    const s = game();
    expect(tripStep({ ...s, turn: { ...s.turn, noMove: true } }, P1, trip())).toMatchObject({ kind: 'wait' });
    expect(tripStep({ ...s, track: s.track.slice(0, 20) }, P1, trip())).toMatchObject({ kind: 'stop' });
    const astray = { ...s, players: s.players.map((p) => ({ ...p, train: { ...p.train, at: at(25) } })) };
    expect(tripStep(astray, P1, trip(false, 18))).toMatchObject({ kind: 'stop' });
  });

  it('waits rather than use rivals’ track without the fee', () => {
    const s = game(CLASSIC_RULESET, () => true);
    const broke = { ...s, players: s.players.map((p) => ({ ...p, cash: 3 })) };
    expect(tripStep(broke, P1, trip())).toMatchObject({ kind: 'wait', reason: expect.stringContaining('$4') as string });
  });

  it('does nothing out of turn', () => {
    const s = game();
    expect(tripStep({ ...s, turn: { ...s.turn, player: 1 } }, P1, trip()).kind).toBe('none');
  });
});

describe('a trip under way', () => {
  it('knows what is left', () => {
    const s = play(game(), [{ type: 'MOVE_TRAIN', player: P1, path: way(0, 9) }]);
    expect(wayAhead(s, P1, trip())).toHaveLength(22);
    expect(turnsLeft(s, P1, trip())).toBe(3);
    expect(tripGoal(s, trip().path)).toBe('East');
  });
});
