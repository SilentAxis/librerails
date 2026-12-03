// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import type { RngState } from './rng.js';

/* ------------------------------------------------------------------ */
/* Identifiers                                                         */
/* ------------------------------------------------------------------ */

export type PlayerId = string & { readonly __brand: 'PlayerId' };
export type GameId = string & { readonly __brand: 'GameId' };

export const asPlayerId = (s: string): PlayerId => s as PlayerId;
export const asGameId = (s: string): GameId => s as GameId;

/* ------------------------------------------------------------------ */
/* Board                                                               */
/* ------------------------------------------------------------------ */

export type Terrain = 'plain' | 'forest' | 'hill' | 'mountain' | 'alpine' | 'water';
export type CitySize = 'small' | 'medium' | 'major';

/** Integer grid coordinate of a milepost. */
export interface Coord {
  readonly q: number;
  readonly r: number;
}

export interface City {
  readonly name: string;
  readonly size: CitySize;
  /** Commodities produced here (and therefore loadable here). */
  readonly produces: readonly string[];
  /** Counts toward the "great cities" win condition. */
  readonly great: boolean;
}

export interface Milepost {
  readonly coord: Coord;
  readonly terrain: Terrain;
  /** Present when this milepost is a city. */
  readonly city?: City;
}

/**
 * How the axial grid is drawn. Rules never depend on it: adjacency is the
 * same six axial directions either way. Default `pointy`.
 */
export type BoardLayout = 'pointy' | 'flat';

export type MapFeatureKind = 'coast' | 'lake' | 'river' | 'border';

/**
 * A line drawn on the map: a coastline, lake shore, river or border. Drawing
 * only, for now: no rule reads these.
 */
export interface MapFeature {
  readonly kind: MapFeatureKind;
  /** Points as a flat list `q0, r0, q1, r1, …` in axial units; may be fractional. */
  readonly path: readonly number[];
}

export interface Board {
  readonly id: string;
  readonly name: string;
  readonly mileposts: readonly Milepost[];
  readonly layout?: BoardLayout;
  readonly features?: readonly MapFeature[];
}

/* ------------------------------------------------------------------ */
/* Track                                                               */
/* ------------------------------------------------------------------ */

export interface TrackSegment {
  readonly a: Coord;
  readonly b: Coord;
  readonly owner: PlayerId;
}

/* ------------------------------------------------------------------ */
/* Cargo & demand                                                      */
/* ------------------------------------------------------------------ */

export interface DemandOffer {
  readonly commodity: string;
  readonly city: string;
  readonly payout: number;
}

export interface DemandCard {
  readonly id: string;
  readonly offers: readonly DemandOffer[];
}

/* ------------------------------------------------------------------ */
/* Players & trains                                                    */
/* ------------------------------------------------------------------ */

export interface TrainTier {
  readonly name: string;
  readonly speed: number;
  readonly capacity: number;
  /** Cost to upgrade *into* this tier. */
  readonly upgradeCost: number;
}

export interface Train {
  /** Index into Ruleset.trainTiers. */
  readonly tier: number;
  readonly at: Coord | null;
  readonly load: readonly string[];
}

export interface Player {
  readonly id: PlayerId;
  readonly name: string;
  readonly color: string;
  readonly cash: number;
  readonly hand: readonly DemandCard[];
  readonly train: Train;
}

/* ------------------------------------------------------------------ */
/* Ruleset & game state                                                */
/* ------------------------------------------------------------------ */

export type TurnPhase = 'build' | 'move' | 'transfer' | 'end';

export interface Ruleset {
  readonly startingCash: number;
  readonly buildBudgetPerTurn: number;
  readonly handSize: number;
  readonly greatCitiesToWin: number;
  readonly wealthGoal: number;
  readonly trainTiers: readonly TrainTier[];
  readonly terrainCost: Readonly<Record<Terrain, number>>;
  /** Bridge surcharge for a segment that crosses a river (none if left out). */
  readonly riverCrossingCost?: number;
}

export interface TurnState {
  /** Index into GameState.players. */
  readonly player: number;
  readonly phase: TurnPhase;
  /** Money spent building/upgrading this turn (capped by the build budget). */
  readonly spentThisTurn: number;
  /** Mileposts moved this turn (capped by the train's speed). */
  readonly movedThisTurn: number;
}

export interface GameState {
  readonly id: GameId;
  readonly board: Board;
  readonly ruleset: Ruleset;
  readonly players: readonly Player[];
  readonly track: readonly TrackSegment[];
  readonly demandDeck: readonly DemandCard[];
  readonly turn: TurnState;
  readonly rngState: RngState;
  readonly winner: PlayerId | null;
}
