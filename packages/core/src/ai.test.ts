// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import { BOT_TURN_ACTION_LIMIT, chooseBotAction } from './ai.js';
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
function playOut(start: GameState, maxTurns: number) {
  let s = start;
  let turns = 0;
  let deliveries = 0;
  let drops = 0;
  let enRoute = 0;
  let actionsThisTurn = 0;
  let longestTurn = 0;
  while (!s.winner && turns < maxTurns) {
    const action = chooseBotAction(s);
    expect(action, 'a bot always has an action until the game ends').not.toBeNull();
    const r = reduce(s, action!);
    if (!r.ok) throw new Error(`bot chose an illegal action ${JSON.stringify(action)}: ${r.error}`);
    if (action!.type === 'UNLOAD') deliveries++;
    if (action!.type === 'UNLOAD' && s.turn.phase === 'move') enRoute++;
    if (action!.type === 'DROP_LOAD') drops++;
    actionsThisTurn++;
    if (r.state.turn.player !== s.turn.player) {
      turns++;
      longestTurn = Math.max(longestTurn, actionsThisTurn);
      actionsThisTurn = 0;
    }
    s = r.state;
  }
  return { state: s, turns, deliveries, drops, enRoute, longestTurn };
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

  it('is deterministic', () => {
    const a = playOut(newGame(2, 9), 40).state;
    const b = playOut(newGame(2, 9), 40).state;
    expect(b).toEqual(a);
  });

  it('returns null once the game is over', () => {
    const s = newGame(1, 1);
    expect(chooseBotAction({ ...s, winner: s.players[0]!.id })).toBeNull();
  });
});
