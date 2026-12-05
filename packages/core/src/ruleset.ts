// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import type { Milepost, Ruleset, Terrain, TrainTier, TurnPhase } from './types.js';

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
  'hot-desert': 2,
  'cold-desert': 2,
  tundra: 3,
  wetland: 3,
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
 * The classic crayon-rail rules, version 1: operate first, then build; two
 * opening build-only rounds with a switchback order; cheap mountains, costly
 * cities; new track from any major city; limits on building out of major
 * cities and into small and medium ones; a fee for running on rivals' track;
 * trains reverse only at cities; a whole hand may be traded in for a turn;
 * and the win is settled at the end of the round, most cash first.
 *
 * Numbers and mechanics only (rules are not copyrightable); the wording is
 * LibreRails' own. Random events are not implemented yet.
 */
export const CLASSIC_RULESET: Ruleset = {
  id: 'classic',
  name: 'Classic (v1)',
  startingCash: 50,
  buildBudgetPerTurn: 20,
  handSize: 3,
  greatCitiesToWin: 6,
  wealthGoal: 250,
  trainTiers: DEFAULT_TRAIN_TIERS,
  // Deserts are open ground; tundra is frozen and boggy, priced like a mountain.
  terrainCost: { plain: 1, forest: 1, hill: 2, mountain: 2, alpine: 2, 'hot-desert': 1, 'cold-desert': 1, tundra: 2, wetland: 3, water: 0 },
  riverCrossingCost: 2,
  phases: ['move', 'build'],
  initialBuildTurns: 2,
  switchbackStart: true,
  firstPlayerByPayout: true,
  cityCost: { small: 3, medium: 3, major: 5 },
  buildFrom: 'major-city',
  majorCityBuildsPerTurn: 2,
  cityEntryLimit: { small: 2, medium: 3 },
  maxOwnSegmentsIntoCity: 3,
  trackUseFee: 4,
  reverseOnlyAtCity: true,
  discardHand: true,
  equalTurns: true,
  winTieRaise: 50,
};

/** The classic rules with the "fast trains" option: every train runs faster. */
export const CLASSIC_FAST_RULESET: Ruleset = {
  ...CLASSIC_RULESET,
  id: 'classic-fast',
  name: 'Classic (v1), fast trains',
  trainTiers: DEFAULT_TRAIN_TIERS.map((t) => ({ ...t, speed: t.speed === 9 ? 12 : 16 })),
};

/** LibreRails' own house rules: the original defaults. */
export const HOUSE_RULESET: Ruleset = { ...DEFAULT_RULESET, id: 'house', name: 'LibreRails house rules' };

/** Every rules version a room can be set up with, by id. The first is the default. */
export const RULESETS: readonly Ruleset[] = [CLASSIC_RULESET, CLASSIC_FAST_RULESET, HOUSE_RULESET];

export function rulesetById(id: string | undefined): Ruleset {
  return RULESETS.find((r) => r.id === id) ?? RULESETS[0]!;
}

/** Phases of the current turn: opening rounds are build-only. */
export function turnPhases(ruleset: Ruleset, round: number): readonly TurnPhase[] {
  if (round <= (ruleset.initialBuildTurns ?? 0)) return ['build'];
  return ruleset.phases ?? ['build', 'move', 'transfer', 'end'];
}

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

/** What building into a milepost costs (before any bridge): a city's own price, else its terrain's. */
export function buildCostInto(ruleset: Ruleset, m: Milepost): number {
  const c = m.city ? ruleset.cityCost?.[m.city.size] : undefined;
  return Math.max(1, c ?? terrainBuildCost(ruleset, m.terrain));
}

/** A terrain's build cost; one a ruleset (say, from an older saved game) does not price costs like plain. */
export function terrainBuildCost(ruleset: Ruleset, terrain: Terrain): number {
  return ruleset.terrainCost[terrain] ?? (terrain === 'wetland' ? DEFAULT_TERRAIN_COST.wetland : ruleset.terrainCost.plain);
}
