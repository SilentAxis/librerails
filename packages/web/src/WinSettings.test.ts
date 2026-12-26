// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import { CITY_GOALS } from '@librerails/core';
import { citiesPhrase, cityGoalLabel, winSummary } from './WinSettings';

const big = { total: 10, joinable: 10, big: true };

describe('the win condition in words', () => {
  it('says how many cities each choice means on the map', () => {
    expect(CITY_GOALS.map((g) => cityGoalLabel(g, 6, big))).toEqual(['Standard (6 of 10)', 'All but one (9 of 10)', 'All of them (10 of 10)']);
    expect(cityGoalLabel('all', 6, { total: 6, joinable: 4, big: false })).toBe('All of them (4 of 6)');
    expect(cityGoalLabel('auto', 6)).toBe('Standard');
  });

  it('sums a room up', () => {
    const room = { wealthGoal: 350, cityGoal: 'auto' as const, rulesetId: 'classic-fast' };
    expect(winSummary(room, big)).toBe('join any 6 of the 10 great cities and hold $350');
    expect(winSummary({ ...room, cityGoal: 'all' }, big)).toBe('join all 10 great cities and hold $350');
    expect(citiesPhrase(5, 5)).toBe('all 5 great cities');
    expect(winSummary(room)).toBe('join the great cities and hold $350');
  });
});
