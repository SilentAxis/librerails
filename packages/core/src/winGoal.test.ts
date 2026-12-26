// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import { CLASSIC_RULESET } from './ruleset.js';
import type { Board, Milepost } from './types.js';
import { citiesToJoin, countGreatCities, isWealthGoal, joinableGreatCities, withWinGoal } from './winGoal.js';

/** Great cities along a line, `gap` apart, with water after the first `mainland` of them. */
function line(cities: number, gap: number, mainland = cities): Board {
  const mileposts: Milepost[] = Array.from({ length: (cities - 1) * gap + 1 }, (_, q) => ({
    coord: { q, r: 0 },
    terrain: q === (mainland - 1) * gap + 1 && mainland < cities ? ('water' as const) : ('plain' as const),
    ...(q % gap === 0 ? { city: { name: `C${q / gap}`, size: 'major' as const, produces: [`g${q / gap}`], great: true } } : {}),
  }));
  return { id: 'line', name: 'Line', mileposts };
}

const needed = (board: Board, cities?: 'auto' | 'all-but-one' | 'all'): number =>
  withWinGoal(CLASSIC_RULESET, board, cities ? { cities } : {}).greatCitiesToWin;

describe('withWinGoal', () => {
  it('leaves the rules alone on a usual map', () => {
    expect(withWinGoal(CLASSIC_RULESET, line(6, 3))).toEqual(CLASSIC_RULESET);
  });

  it('never asks for quite all the great cities of a big map', () => {
    expect(needed(line(5, 30))).toBe(4);
    expect(needed(line(6, 30))).toBe(5);
    // With plenty of them, the rules' own number is already fewer.
    expect(needed(line(10, 30))).toBe(6);
  });

  it('says beforehand what each choice asks for', () => {
    const say = (b: Board) => (['auto', 'all-but-one', 'all'] as const).map((g) => citiesToJoin(g, 6, countGreatCities(b)));
    expect(countGreatCities(line(10, 30))).toEqual({ total: 10, joinable: 10, big: true });
    expect(say(line(10, 30))).toEqual([6, 9, 10]);
    expect(say(line(5, 30))).toEqual([4, 4, 5]);
    // A small map with fewer than the rules ask for: all it has.
    expect(say(line(5, 3))).toEqual([5, 4, 5]);
    expect(countGreatCities(line(6, 3, 4))).toEqual({ total: 6, joinable: 4, big: false });
  });

  it('counts the map’s own cities when asked to', () => {
    expect(needed(line(8, 3), 'all')).toBe(8);
    expect(needed(line(8, 3), 'all-but-one')).toBe(7);
    expect(needed(line(1, 3), 'all-but-one')).toBe(1);
  });

  it('leaves out great cities no track can join to the rest', () => {
    const islands = line(6, 3, 4);
    expect(joinableGreatCities(islands)).toBe(4);
    expect(needed(islands, 'all')).toBe(4);
  });

  it('sets the cash to win', () => {
    expect(withWinGoal(CLASSIC_RULESET, line(5, 3), { wealth: 400 }).wealthGoal).toBe(400);
    expect([150, 250, 500].every(isWealthGoal)).toBe(true);
    expect([149, 501, 200.5, '200', NaN, undefined].some(isWealthGoal)).toBe(false);
  });
});
