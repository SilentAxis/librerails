// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { useState } from 'react';
import { CITY_GOALS, citiesToJoin, rulesetById, WEALTH_GOAL } from '@librerails/core';
import type { CityGoal, GreatCityCount, WinGoal } from '@librerails/core';

/**
 * A choice of great cities, with what it comes to on the chosen map: "All but
 * one (9 of 10)". Without the map's count (still loading) only the name.
 */
export function cityGoalLabel(goal: CityGoal, usual: number, map?: GreatCityCount): string {
  const name = { auto: 'Standard', 'all-but-one': 'All but one', all: 'All of them' }[goal];
  if (!map) return name;
  const n = citiesToJoin(goal, usual, map);
  // Cities across the sea cannot be joined, so "all" may be fewer than there are.
  return `${name} (${n} of ${map.total})`;
}

/** "any 6 of the 10 great cities", or "all 5 great cities". */
export function citiesPhrase(n: number, total: number): string {
  if (n < total) return `any ${n} of the ${total} great cities`;
  return total === 1 ? 'the great city' : `all ${total} great cities`;
}

/** How a room's win condition reads, before the game starts. */
export function winSummary(
  room: { readonly wealthGoal: number; readonly cityGoal: CityGoal; readonly rulesetId: string },
  map?: GreatCityCount,
): string {
  const named = { auto: 'the great cities', 'all-but-one': 'all great cities but one', all: 'all great cities' }[room.cityGoal];
  const n = map && citiesToJoin(room.cityGoal, rulesetById(room.rulesetId).greatCitiesToWin, map);
  const cities = map && n !== undefined ? citiesPhrase(n, map.total) : named;
  return `join ${cities} and hold $${room.wealthGoal}`;
}

/** The win condition for a new game. Until the slider is touched, the cash follows the chosen rules. */
export function useWinGoal(rulesetId: string): { win: WinGoal; wealth: number; setWealth(n: number): void; cities: CityGoal; setCities(c: CityGoal): void } {
  const [chosen, setWealth] = useState<number | null>(null);
  const [cities, setCities] = useState<CityGoal>('auto');
  const wealth = chosen ?? rulesetById(rulesetId).wealthGoal;
  return { win: { wealth, cities }, wealth, setWealth, cities, setCities };
}

export function WinSettings({ goal, rulesetId, map }: { goal: ReturnType<typeof useWinGoal>; rulesetId: string; map?: GreatCityCount | undefined }) {
  const usual = rulesetById(rulesetId).greatCitiesToWin;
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
              {cityGoalLabel(c, usual, map)}
            </option>
          ))}
        </select>
      </label>
    </>
  );
}
