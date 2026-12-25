// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { useState } from 'react';
import { CITY_GOALS, rulesetById, WEALTH_GOAL } from '@librerails/core';
import type { CityGoal, WinGoal } from '@librerails/core';

const CITY_GOAL_NAME: Record<CityGoal, string> = {
  auto: 'As the rules say (one fewer on big maps)',
  'all-but-one': 'All but one',
  all: 'All of them',
};

/** How a room's win condition reads, before the map's cities are counted. */
export function winSummary(room: { readonly wealthGoal: number; readonly cityGoal: CityGoal }): string {
  const cities = { auto: 'the great cities', 'all-but-one': 'all great cities but one', all: 'all great cities' }[room.cityGoal];
  return `join ${cities} and hold $${room.wealthGoal}`;
}

/** The win condition for a new game. Until the slider is touched, the cash follows the chosen rules. */
export function useWinGoal(rulesetId: string): { win: WinGoal; wealth: number; setWealth(n: number): void; cities: CityGoal; setCities(c: CityGoal): void } {
  const [chosen, setWealth] = useState<number | null>(null);
  const [cities, setCities] = useState<CityGoal>('auto');
  const wealth = chosen ?? rulesetById(rulesetId).wealthGoal;
  return { win: { wealth, cities }, wealth, setWealth, cities, setCities };
}

export function WinSettings({ goal }: { goal: ReturnType<typeof useWinGoal> }) {
  return (
    <>
      <label className="field">
        <span>
          Cash to win: <b className="win-cash">${goal.wealth}</b>
        </span>
        <input
          type="range"
          min={WEALTH_GOAL.min}
          max={WEALTH_GOAL.max}
          step={WEALTH_GOAL.step}
          value={goal.wealth}
          aria-valuetext={`$${goal.wealth}`}
          onChange={(e) => goal.setWealth(Number(e.target.value))}
        />
      </label>
      <label className="field">
        <span>Great cities to join</span>
        <select value={goal.cities} onChange={(e) => goal.setCities(e.target.value as CityGoal)}>
          {CITY_GOALS.map((c) => (
            <option key={c} value={c}>
              {CITY_GOAL_NAME[c]}
            </option>
          ))}
        </select>
      </label>
    </>
  );
}
