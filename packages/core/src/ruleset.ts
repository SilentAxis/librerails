// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import type { Ruleset, Terrain, TrainTier } from './types.js';

/**
 * Default train tiers. These are LibreRails' own balance values, tunable per
 * ruleset/map. `upgradeCost` is what it costs to move *into* that tier.
 */
export const DEFAULT_TRAIN_TIERS: readonly TrainTier[] = [
  { name: 'Freight', speed: 9, capacity: 2, upgradeCost: 0 },
  { name: 'Fast Freight', speed: 12, capacity: 2, upgradeCost: 20 },
  { name: 'Heavy Freight', speed: 9, capacity: 3, upgradeCost: 20 },
  { name: 'Superfreight', speed: 12, capacity: 3, upgradeCost: 40 },
];

/** Base cost to build a segment entering a milepost of each terrain. */
export const DEFAULT_TERRAIN_COST: Readonly<Record<Terrain, number>> = {
  plain: 1,
  forest: 2,
  hill: 3,
  mountain: 5,
  alpine: 7,
  water: 0,
};

export const DEFAULT_RULESET: Ruleset = {
  startingCash: 50,
  buildBudgetPerTurn: 20,
  handSize: 3,
  greatCitiesToWin: 5,
  wealthGoal: 250,
  trainTiers: DEFAULT_TRAIN_TIERS,
  terrainCost: DEFAULT_TERRAIN_COST,
  riverCrossingCost: 2,
};

/**
 * A train can only be upgraded to one that is at least as fast and carries at
 * least as much, and is better in one of the two: Freight can become Fast or
 * Heavy Freight, and either of those can only become Superfreight.
 */
export function isTrainUpgrade(from: TrainTier, to: TrainTier): boolean {
  return to.speed >= from.speed && to.capacity >= from.capacity && (to.speed > from.speed || to.capacity > from.capacity);
}

/** What an upgrade costs: the difference in the tiers' prices, so a step up costs the same from any route. */
export function trainUpgradeCost(from: TrainTier, to: TrainTier): number {
  return Math.max(0, to.upgradeCost - from.upgradeCost);
}

export function terrainBuildCost(ruleset: Ruleset, terrain: Terrain): number {
  return ruleset.terrainCost[terrain];
}
