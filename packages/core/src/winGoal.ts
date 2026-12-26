// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/** What it takes to win, as chosen when a game is set up. */

import { landDistances, mapScale } from './demand.js';
import { coordKey } from './grid.js';
import type { Board, Coord, Ruleset } from './types.js';

/** The cash a game can be played to. */
export const WEALTH_GOAL = { min: 150, max: 500, step: 10 } as const;

export const isWealthGoal = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= WEALTH_GOAL.min && v <= WEALTH_GOAL.max;

/**
 * How many great cities to join: `auto` is the number the rules give, but
 * never quite all of them on a big map; the others count the map's own.
 */
export type CityGoal = 'auto' | 'all-but-one' | 'all';

export const CITY_GOALS: readonly CityGoal[] = ['auto', 'all-but-one', 'all'];

export interface WinGoal {
  /** Cash to hold; the rules' own when left out. */
  readonly wealth?: number;
  /** Default `auto`. */
  readonly cities?: CityGoal;
}

/** The most great cities track can join on this map: those sharing one landmass. */
export function joinableGreatCities(board: Board): number {
  let left: Coord[] = board.mileposts.filter((m) => m.city?.great).map((m) => m.coord);
  let best = 0;
  while (left.length > 0) {
    const reach = landDistances(board, [left[0]!]);
    const apart = left.slice(1).filter((c) => !reach.has(coordKey(c)));
    best = Math.max(best, left.length - apart.length);
    left = apart;
  }
  return best;
}

/** What a map's great cities mean for the win: enough to say it before a game starts. */
export interface GreatCityCount {
  /** Great cities on the map. */
  readonly total: number;
  /** The most that track can join. */
  readonly joinable: number;
  /** A big map (mapScale above 1), where `auto` never asks for quite all. */
  readonly big: boolean;
}

export function countGreatCities(board: Board): GreatCityCount {
  return {
    total: board.mileposts.filter((m) => m.city?.great).length,
    joinable: joinableGreatCities(board),
    big: mapScale(board) > 1,
  };
}

/** How many great cities a choice asks for, where the rules' own number is `usual`. */
export function citiesToJoin(goal: CityGoal, usual: number, map: GreatCityCount): number {
  const butOne = Math.max(1, map.joinable - 1);
  if (goal === 'all') return map.joinable;
  if (goal === 'all-but-one') return butOne;
  return Math.min(usual, map.big ? butOne : map.total);
}

/** The rules with the win condition chosen for a game on this board. */
export function withWinGoal(ruleset: Ruleset, board: Board, goal: WinGoal = {}): Ruleset {
  return {
    ...ruleset,
    wealthGoal: goal.wealth ?? ruleset.wealthGoal,
    greatCitiesToWin: citiesToJoin(goal.cities ?? 'auto', ruleset.greatCitiesToWin, countGreatCities(board)),
  };
}
