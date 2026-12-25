// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import { BOT_LEVELS, BOT_TURN_ACTION_LIMIT, chooseBotAction, type BotLevel } from './ai.js';
import { generateDemandDeck } from './demand.js';
import { createGame } from './game.js';
import { reduce } from './reduce.js';
import type { Board, City, GameState, Milepost, Ruleset, Terrain } from './types.js';
import { CLASSIC_RULESET } from './ruleset.js';
import { asGameId } from './types.js';

/** An invented 14×14 board: hills and a mountain ridge, eight cities, five great. */
function testBoard(): Board {
  const cities: Record<string, City> = {
    '1,1': { name: 'Anvil', size: 'major', produces: ['steel'], great: true },
    '12,1': { name: 'Bramble', size: 'major', produces: ['wood'], great: true },
    '1,12': { name: 'Cove', size: 'major', produces: ['fish'], great: true },
    '12,12': { name: 'Dune', size: 'major', produces: ['glass'], great: true },
    '7,6': { name: 'Ember', size: 'major', produces: ['coal'], great: true },
    '4,8': { name: 'Fallow', size: 'medium', produces: ['grain'], great: false },
    '9,3': { name: 'Gorse', size: 'small', produces: ['wool'], great: false },
    '10,9': { name: 'Heath', size: 'small', produces: ['grain', 'wool'], great: false },
  };
  const mileposts: Milepost[] = [];
  for (let q = 0; q < 14; q++) {
    for (let r = 0; r < 14; r++) {
      const key = `${q},${r}`;
      let terrain: Terrain = 'plain';
      if (q === 6 && r > 2 && r < 11) terrain = 'mountain';
      else if ((q + 2 * r) % 7 === 0) terrain = 'hill';
      const city = cities[key];
      mileposts.push({ coord: { q, r }, terrain: city ? 'plain' : terrain, ...(city ? { city } : {}) });
    }
  }
  return { id: 'bot-test', name: 'Bot Test', mileposts };
}

function newGame(players: number, seed: number, ruleset?: Ruleset): GameState {
  const board = testBoard();
  return createGame({
    id: asGameId('g'),
    board,
    ...(ruleset ? { ruleset } : {}),
    players: Array.from({ length: players }, (_, i) => ({ id: `p${i + 1}`, name: `Bot ${i + 1}`, color: '#888' })),
    demandDeck: generateDemandDeck(board, { seed, size: 60 }),
    seed,
  });
}

/** Let bots play every seat until someone wins or `maxTurns` pass. */
function playOut(start: GameState, maxTurns: number, levels: readonly BotLevel[] = []) {
  let s = start;
  let turns = 0;
  let deliveries = 0;
  let drops = 0;
  let enRoute = 0;
  let actionsThisTurn = 0;
  let longestTurn = 0;
  // Turns in a row a player did nothing at all but end its phases.
  const idle: number[] = [];
  const busy: boolean[] = [];
  let longestIdle = 0;
  while (!s.winner && turns < maxTurns) {
    const action = chooseBotAction(s, levels[s.turn.player] ?? 'normal');
    expect(action, 'a bot always has an action until the game ends').not.toBeNull();
    const r = reduce(s, action!);
    if (!r.ok) throw new Error(`bot chose an illegal action ${JSON.stringify(action)}: ${r.error}`);
    if (action!.type !== 'END_PHASE') busy[s.turn.player] = true;
    if (action!.type === 'UNLOAD') deliveries++;
    if (action!.type === 'UNLOAD' && s.turn.phase === 'move') enRoute++;
    if (action!.type === 'DROP_LOAD') drops++;
    actionsThisTurn++;
    if (r.state.turn.player !== s.turn.player || r.state.turn.round !== s.turn.round) {
      const p = s.turn.player;
      idle[p] = busy[p] ? 0 : (idle[p] ?? 0) + 1;
      longestIdle = Math.max(longestIdle, idle[p]!);
      busy[p] = false;
      turns++;
      longestTurn = Math.max(longestTurn, actionsThisTurn);
      actionsThisTurn = 0;
    }
    s = r.state;
  }
  return { state: s, turns, deliveries, drops, enRoute, longestTurn, longestIdle };
}

// These play whole games, which takes a few seconds on a slow CI runner.
describe('chooseBotAction', { timeout: 60_000 }, () => {
  it('only ever chooses legal actions, and finishes each turn well within the limit', () => {
    for (const seed of [1, 2, 3]) {
      const { longestTurn } = playOut(newGame(3, seed), 120);
      expect(longestTurn).toBeLessThan(BOT_TURN_ACTION_LIMIT / 4);
    }
  });

  it('builds from a city, places its train, picks up and delivers', () => {
    const { state, deliveries } = playOut(newGame(1, 7), 30);
    const me = state.players[0]!;
    expect(state.track.length).toBeGreaterThan(0);
    expect(me.train.at).not.toBeNull();
    expect(deliveries).toBeGreaterThan(0);
  });

  it('delivers while moving, without waiting for the transfer phase', () => {
    const { deliveries, enRoute } = playOut(newGame(2, 4), 200);
    expect(deliveries).toBeGreaterThan(0);
    expect(enRoute).toBeGreaterThan(0);
  });

  it('plays a whole game to a win', () => {
    for (const seed of [4, 5]) {
      const { state, turns } = playOut(newGame(2, seed), 1200);
      expect(state.winner, `seed ${seed} after ${turns} turns`).not.toBeNull();
    }
  });

  it('plays the classic rules legally, to a win', () => {
    for (const seed of [4, 6]) {
      const { state, turns, longestTurn } = playOut(newGame(3, seed, CLASSIC_RULESET), 1500);
      expect(state.winner, `seed ${seed} after ${turns} turns`).not.toBeNull();
      expect(longestTurn).toBeLessThan(BOT_TURN_ACTION_LIMIT / 4);
    }
  });

  it('never sits idle, at any level', () => {
    for (const seed of [4, 8]) {
      const { state, longestIdle } = playOut(newGame(3, seed, CLASSIC_RULESET), 1500, BOT_LEVELS);
      expect(state.winner, `seed ${seed}`).not.toBeNull();
      expect(longestIdle, `seed ${seed}`).toBeLessThanOrEqual(2);
    }
  });

  it('joins up its own track when the train sits on a different piece', () => {
    // Under the classic rules track may start at any major city, so a bot can
    // own two separate pieces. The train is on the Anvil piece; the only job
    // (glass from Dune to Cove) starts on the other piece. The bot must not
    // treat Dune as already reachable.
    const base = newGame(1, 3, CLASSIC_RULESET);
    const me = base.players[0]!;
    const seg = (a: [number, number], b: [number, number]) => ({ a: { q: a[0], r: a[1] }, b: { q: b[0], r: b[1] }, owner: me.id });
    const state: GameState = {
      ...base,
      track: [seg([1, 1], [2, 1]), seg([12, 12], [11, 12])],
      players: [{ ...me, cash: 200, hand: [{ id: 'x', offers: [{ commodity: 'glass', city: 'Cove', payout: 40 }] }], train: { tier: 0, at: { q: 1, r: 1 }, from: null, load: [] } }],
      turn: { ...base.turn, round: 5, seq: 0, phase: 'build', spentThisTurn: 0, majorBuilds: 0, acted: true },
    };
    const a = chooseBotAction(state);
    expect(a?.type).toBe('BUILD_TRACK');
    if (a?.type !== 'BUILD_TRACK') return;
    const piece = new Set(['1,1', '2,1']);
    expect(piece.has(`${a.a.q},${a.a.r}`) || piece.has(`${a.b.q},${a.b.r}`), JSON.stringify(a)).toBe(true);
  });

  it('plays better at higher levels', () => {
    // Over several seeds and seatings, hard finishes ahead of easy on cash.
    let hardAhead = 0;
    let games = 0;
    for (const seed of [21, 22, 23]) {
      for (const seats of [['easy', 'hard'], ['hard', 'easy']] as const) {
        const { state } = playOut(newGame(2, seed, CLASSIC_RULESET), 1500, seats);
        const cash = (l: BotLevel) => state.players[seats.indexOf(l as never)]!.cash;
        const won = state.winner ? seats[state.players.findIndex((p) => p.id === state.winner)] : null;
        if (won === 'hard' || (won === null && cash('hard') > cash('easy'))) hardAhead++;
        games++;
      }
    }
    expect(hardAhead).toBeGreaterThanOrEqual(games - 1);
  });

  it('is deterministic', () => {
    const a = playOut(newGame(2, 9), 40).state;
    const b = playOut(newGame(2, 9), 40).state;
    expect(b).toEqual(a);
  });

  it('returns null once the game is over', () => {
    const s = newGame(1, 1);
    expect(chooseBotAction({ ...s, winner: s.players[0]!.id })).toBeNull();
  });

  it('chooses the same whether or not it has searched this track before', () => {
    // Searches are kept between calls. Playing two games in turn throws them
    // away on every call, so any that went stale would show as a difference.
    const play = (interrupt: boolean): string[] => {
      let s = newGame(3, 9, CLASSIC_RULESET);
      const other = newGame(2, 5);
      const out: string[] = [];
      for (let i = 0; i < 400 && !s.winner; i++) {
        if (interrupt) chooseBotAction(other);
        const a = chooseBotAction(s, BOT_LEVELS[s.turn.player])!;
        out.push(JSON.stringify(a));
        const r = reduce(s, a);
        if (!r.ok) throw new Error(r.error);
        s = r.state;
      }
      return out;
    };
    expect(play(true)).toEqual(play(false));
  });

  it('decides quickly on a big map', () => {
    // 4,900 mileposts and 100 cities. This took seconds per action when every
    // action searched the whole map from every city.
    const goods = ['steel', 'wood', 'fish', 'glass', 'coal', 'grain', 'wool', 'salt'];
    const mileposts: Milepost[] = [];
    for (let q = 0; q < 70; q++) {
      for (let r = 0; r < 70; r++) {
        const n = q % 7 === 3 && r % 7 === 3 ? ((q - 3) / 7) * 10 + (r - 3) / 7 : -1;
        const city: City | undefined =
          n < 0 ? undefined : { name: `City ${n}`, size: n % 9 === 0 ? 'major' : 'small', produces: [goods[n % 8]!], great: n % 18 === 0 };
        mileposts.push({ coord: { q, r }, terrain: (q * 3 + r) % 5 === 0 ? 'hill' : 'plain', ...(city ? { city } : {}) });
      }
    }
    const board: Board = { id: 'big', name: 'Big', mileposts };
    let s = createGame({
      id: asGameId('g'),
      board,
      ruleset: CLASSIC_RULESET,
      players: ['p1', 'p2', 'p3'].map((id) => ({ id, name: id, color: '#888' })),
      demandDeck: generateDemandDeck(board, { seed: 1, size: 200 }),
      seed: 1,
    });
    const actions = 200;
    const start = performance.now();
    for (let i = 0; i < actions; i++) {
      const r = reduce(s, chooseBotAction(s, 'hard')!);
      if (!r.ok) throw new Error(r.error);
      s = r.state;
    }
    // A few ms each; the limit leaves plenty of room for a slow CI runner.
    expect((performance.now() - start) / actions).toBeLessThan(100);
  });
});
