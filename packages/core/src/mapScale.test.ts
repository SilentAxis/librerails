// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import { MAX_MAP_SCALE, mapScale, rulesetForBoard, USUAL_LONG_HAUL } from './mapScale.js';
import { CLASSIC_RULESET } from './ruleset.js';
import type { Board, Milepost } from './types.js';

/** A straight line of mileposts with one city at each end, `length` apart. */
function line(length: number): Board {
  const mileposts: Milepost[] = Array.from({ length: length + 1 }, (_, q) => ({ coord: { q, r: 0 }, terrain: 'plain' as const }));
  mileposts[0] = { ...mileposts[0]!, city: { name: 'A', size: 'major', produces: ['steel'], great: true } };
  mileposts[length] = { ...mileposts[length]!, city: { name: 'B', size: 'major', produces: ['grain'], great: true } };
  return { id: 'line', name: 'Line', mileposts };
}

const amounts = (length: number): [number, number] => {
  const r = rulesetForBoard(CLASSIC_RULESET, line(length));
  return [r.startingCash, r.buildBudgetPerTurn];
};

describe('rulesetForBoard', () => {
  it('leaves small and usual maps as they are', () => {
    expect(amounts(5)).toEqual([50, 20]);
    expect(amounts(USUAL_LONG_HAUL)).toEqual([50, 20]);
    expect(rulesetForBoard(CLASSIC_RULESET, line(5))).toEqual(CLASSIC_RULESET);
  });

  it('gives more to start and to build with where goods travel far, in round amounts', () => {
    expect(amounts(USUAL_LONG_HAUL * 1.5)).toEqual([80, 30]);
    expect(amounts(USUAL_LONG_HAUL * 2)).toEqual([100, 40]);
  });

  it('stops at a limit, and copes with a map without goods', () => {
    expect(mapScale(line(USUAL_LONG_HAUL * 10))).toBe(MAX_MAP_SCALE);
    expect(mapScale({ id: 'x', name: 'X', mileposts: [{ coord: { q: 0, r: 0 }, terrain: 'plain' }] })).toBe(1);
  });

  it('changes nothing else in the rules', () => {
    const { startingCash, buildBudgetPerTurn, ...rest } = rulesetForBoard(CLASSIC_RULESET, line(100));
    expect(startingCash).toBeGreaterThan(50);
    expect(buildBudgetPerTurn).toBeGreaterThan(20);
    expect(CLASSIC_RULESET).toMatchObject(rest);
  });
});
