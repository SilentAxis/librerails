// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import { asGameId, CLASSIC_RULESET, createGame, HOUSE_RULESET } from '@librerails/core';
import type { Board, DemandCard, Ruleset } from '@librerails/core';
import { gameRules } from './gameRules';

const board: Board = {
  id: 'b',
  name: 'B',
  mileposts: [
    ...['Alpha', 'Beta', 'Gamma'].map((name, i) => ({
      coord: { q: i * 2, r: 0 },
      terrain: 'plain' as const,
      city: { name, size: 'major' as const, produces: ['Steel'], great: true },
    })),
    { coord: { q: 1, r: 0 }, terrain: 'mountain' },
    { coord: { q: 3, r: 0 }, terrain: 'water' },
  ],
};
const contracts: DemandCard[] = Array.from({ length: 8 }, (_, i) => ({ id: `c${i}`, offers: [{ commodity: 'Steel', city: 'Beta', payout: 10 }] }));
const strike: DemandCard = { id: 'd1', offers: [], disaster: { kind: 'strike', city: 'Beta', center: { q: 2, r: 0 }, radius: 3 } };

const rules = (ruleset: Ruleset, on = true, deck = [...contracts, strike]) => {
  const g = createGame({ id: asGameId('g'), board, players: [{ id: 'a', name: 'A', color: '#f00' }], demandDeck: deck, seed: 1, ruleset });
  return new Map(gameRules(g, on).map((s) => [s.title, s.lines.join('\n')]));
};

describe('the rules of a game in words', () => {
  it('takes its numbers from the game, not the rules version', () => {
    const r = rules({ ...CLASSIC_RULESET, greatCitiesToWin: 2, wealthGoal: 350, buildBudgetPerTurn: 40 });
    expect(r.get('Winning')).toContain('Join any 2 of the 3 great cities in one unbroken line of your own track, and hold $350.');
    expect(r.get('Winning')).toContain('Great cities: Alpha, Beta and Gamma.');
    expect(r.get('Building')).toContain('Spend up to $40 a turn');
    expect(r.get('Building')).toContain('Plain $1; mountain $2.'); // no water, nor ground this map lacks
    expect(r.get('Trains')).toContain('Superfreight: 12 mileposts a turn, 3 loads; $20 from Fast Freight or Heavy Freight.');
    expect(r.get('Trains')).toContain('costs $4 a turn');
    expect(r.get('Your turn')).toContain('Each turn: move and handle cargo, then build.');
  });

  it('leaves out what the house rules do not have', () => {
    const r = rules(HOUSE_RULESET);
    expect(r.get('Your turn')).toContain('Each turn: build, then move and handle cargo, then handle cargo.');
    expect(r.get('Your turn')).not.toContain('trade in');
    expect(r.get('Trains')).toContain('owner’s track only');
    expect(r.get('Winning')).toContain('wins at once');
    expect([...r.values()].join()).not.toMatch(/undefined|NaN|Infinity/);
  });

  it('explains only the disasters this game has', () => {
    expect(rules(CLASSIC_RULESET).get('Disasters')).toContain('Strike: ');
    expect(rules(CLASSIC_RULESET).get('Disasters')).not.toContain('Blizzard');
    expect(rules(CLASSIC_RULESET, false, contracts).get('Disasters')).toBe('Off in this game.');
  });
});
