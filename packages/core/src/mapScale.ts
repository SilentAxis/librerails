// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * Fitting a rules version to the size of a map. On a big map goods come from
 * far away, so the first line costs more track than the usual starting money
 * and build limit were meant for.
 */

import type { Board, Ruleset } from './types.js';
import { longHaulOn } from './demand.js';

/** The long haul, in mileposts, that the rules' own amounts suit. */
export const USUAL_LONG_HAUL = 32;
/** However big the map, never more than this many times the usual amounts. */
export const MAX_MAP_SCALE = 3;

const roundTo = (x: number, step: number): number => Math.round(x / step) * step;

/** How many times the usual distance goods travel on this map: 1 (also for small maps) to MAX_MAP_SCALE. */
export function mapScale(board: Board): number {
  return Math.min(MAX_MAP_SCALE, Math.max(1, longHaulOn(board) / USUAL_LONG_HAUL));
}

/**
 * The rules as played on this board: more starting money (to the nearest $10)
 * and a higher build limit per turn (to the nearest $5) where hauls are long.
 */
export function rulesetForBoard(ruleset: Ruleset, board: Board): Ruleset {
  const scale = mapScale(board);
  return {
    ...ruleset,
    startingCash: Math.max(ruleset.startingCash, roundTo(ruleset.startingCash * scale, 10)),
    buildBudgetPerTurn: Math.max(ruleset.buildBudgetPerTurn, roundTo(ruleset.buildBudgetPerTurn * scale, 5)),
  };
}
