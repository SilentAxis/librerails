// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * Fitting a rules version to the size of a map. On a big map goods come from
 * far away, so the first line costs more track than the usual starting money
 * and build limit were meant for. (Generated contracts pay more there too: see
 * `payRates` in demand.ts.)
 */

import type { Board, Ruleset } from './types.js';
import { mapScale } from './demand.js';

const roundTo = (x: number, step: number): number => Math.round(x / step) * step;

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
