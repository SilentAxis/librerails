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

export type Terrain =
  | 'plain'
  | 'forest'
  | 'hill'
  | 'mountain'
  | 'alpine'
  | 'hot-desert'
  | 'cold-desert'
  | 'tundra'
  | 'wetland'
  | 'water';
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
 * A line drawn on the map: a coastline, lake shore, river or border. River
 * lines also determine which links need bridges.
 */
export interface MapFeature {
  readonly kind: MapFeatureKind;
  /** Points as a flat list `q0, r0, q1, r1, …` in axial units; may be fractional. */
  readonly path: readonly number[];
}

/** Construction constraints for one undirected link between adjacent mileposts. */
export interface TrackLink {
  readonly a: Coord;
  readonly b: Coord;
  readonly water?: 'bridge' | 'blocked';
  readonly gradeCost?: number;
}

/**
 * The grid of a real-world map: an azimuthal equal-area projection around
 * `lat0, lon0`; mileposts `spacingKm` apart; the projection's centre at axial
 * `originQ, originR`.
 */
export interface BoardGeo {
  readonly lat0: number;
  readonly lon0: number;
  readonly spacingKm: number;
  readonly originQ: number;
  readonly originR: number;
}

export interface Board {
  readonly id: string;
  readonly name: string;
  readonly mileposts: readonly Milepost[];
  readonly layout?: BoardLayout;
  readonly features?: readonly MapFeature[];
  readonly trackLinks?: readonly TrackLink[];
  /** The map's own contracts; without it a deck is generated with defaults. */
  readonly demand?: BoardDemand;
  /** Where a real-world map lies on the globe: its disasters suit the climate there. */
  readonly geo?: BoardGeo;
}

/** How a generated deck of demand cards is made. Every field is optional. */
export interface DemandSettings {
  /** Cards in the deck (default: two per city, at least 24). */
  readonly size?: number;
  /** Offers printed on each card (default 3). */
  readonly offersPerCard?: number;
  /** Lowest and highest payout of an offer (default 10 and 48, the latter more on big maps). */
  readonly minPayout?: number;
  readonly maxPayout?: number;
  /**
   * Payout per milepost of the shortest land route from the nearest place
   * that produces the good. Without it the rate is set so that a long haul on
   * this map pays about `maxPayout`.
   */
  readonly perMilepost?: number;
}

/**
 * A map's card set: cards written by hand, settings for generated cards, or
 * both (the written cards, topped up with generated ones to `generate.size`).
 */
export interface BoardDemand {
  readonly cards?: readonly DemandCard[];
  readonly generate?: DemandSettings;
}

/* ------------------------------------------------------------------ */
/* Track                                                             */
/* ------------------------------------------------------------------ */

export interface TrackSegment {
  readonly a: Coord;
  readonly b: Coord;
  readonly owner: PlayerId;
  /** What the owner paid to build it (bridge included); older saves leave it out. */
  readonly cost?: number;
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
  /** What the card pays for; empty on a disaster card. */
  readonly offers: readonly DemandOffer[];
  /** A disaster card: it strikes when drawn, instead of going into a hand. */
  readonly disaster?: Disaster;
}

/* ------------------------------------------------------------------ */
/* Disasters                                                           */
/* ------------------------------------------------------------------ */

export type DisasterKind = 'blizzard' | 'sandstorm' | 'flood' | 'derailment' | 'strike' | 'conflict' | 'outbreak';

/** A disaster strikes the mileposts within `radius` steps of a city. */
export interface Disaster {
  readonly kind: DisasterKind;
  readonly city: string;
  readonly center: Coord;
  readonly radius: number;
}

/** A disaster that has struck and lasts until the turn of the player who drew it comes round again. */
export interface ActiveDisaster {
  readonly cardId: string;
  readonly disaster: Disaster;
  readonly drawnBy: PlayerId;
  /** Track segments it destroyed, with their owners (to tell players). */
  readonly destroyed?: readonly TrackSegment[];
  /** Players whose trains it derailed. */
  readonly derailed?: readonly PlayerId[];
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
  /** The milepost the train last came from: it faces away from it. */
  readonly from?: Coord | null;
  readonly load: readonly string[];
}

export interface Player {
  readonly id: PlayerId;
  readonly name: string;
  readonly color: string;
  readonly cash: number;
  readonly hand: readonly DemandCard[];
  readonly train: Train;
  /** Derailed: the train misses its next move. */
  readonly derailed?: boolean;
  /**
   * Out of the game: stranded on rivals' track, unable to pay the fee even
   * after selling all their own track. They take no more turns and cannot win.
   */
  readonly out?: boolean;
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

  /* Everything below is optional: leaving a rule out keeps the original
   * LibreRails behaviour, so each published rules version is a preset. */

  /** Short id of this rules version, e.g. `classic`. */
  readonly id?: string;
  /** Display name of this rules version. */
  readonly name?: string;
  /** The phases of a normal turn, in order. Default: build, move, transfer, end. */
  readonly phases?: readonly TurnPhase[];
  /** Opening rounds in which players only build (no move). Default 0. */
  readonly initialBuildTurns?: number;
  /** The second opening round runs in reverse seat order. */
  readonly switchbackStart?: boolean;
  /** The player holding the single biggest payout goes first (else seat 1). */
  readonly firstPlayerByPayout?: boolean;
  /** Building into a city milepost costs this, instead of the terrain. */
  readonly cityCost?: Readonly<Partial<Record<CitySize, number>>>;
  /** Where new track may start: any city (default, first track only) or any major city milepost at any time. */
  readonly buildFrom?: 'any-city' | 'major-city';
  /** Most segments a player may build out of major city mileposts in one turn. */
  readonly majorCityBuildsPerTurn?: number;
  /** How many players may build into a city of each size. */
  readonly cityEntryLimit?: Readonly<Partial<Record<CitySize, number>>>;
  /** Most segments one player may build into a small or medium city. */
  readonly maxOwnSegmentsIntoCity?: number;
  /** Fee per turn to each opponent whose track your train uses. Leave out: own track only. */
  readonly trackUseFee?: number;
  /** A train may only reverse direction at a city. */
  readonly reverseOnlyAtCity?: boolean;
  /** Instead of a turn, a player may discard the whole hand and draw anew. */
  readonly discardHand?: boolean;
  /** The win is checked at the end of a turn and the round is finished; most cash wins. */
  readonly equalTurns?: boolean;
  /** When finishers tie on cash, the wealth goal rises by this and play goes on. */
  readonly winTieRaise?: number;
}

export interface TurnState {
  /** Index into GameState.players. */
  readonly player: number;
  /** 1-based round number (every player has one turn per round). */
  readonly round?: number;
  /** Position of this turn within the round. */
  readonly seq?: number;
  /** Segments built out of major city mileposts this turn. */
  readonly majorBuilds?: number;
  /** Opponents whose track this turn's moves have used (and paid for). */
  readonly rented?: readonly PlayerId[];
  /** Anything done this turn yet (discarding a hand must come first). */
  readonly acted?: boolean;
  readonly phase: TurnPhase;
  /** Money spent building/upgrading this turn (capped by the build budget). */
  readonly spentThisTurn: number;
  /** Mileposts moved this turn (capped by the train's speed); a milepost in a blizzard counts twice. */
  readonly movedThisTurn: number;
  /** The train was derailed and cannot move this turn. */
  readonly noMove?: boolean;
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
  /** Seat that opens each round. Default 0. */
  readonly firstPlayer?: number;
  /** Players who met the win condition this round (equal-turns games). */
  readonly finishers?: readonly PlayerId[];
  /** How far the wealth goal has risen after tied finishes. */
  readonly wealthGoalRaise?: number;
  /** Disasters in force, oldest first. */
  readonly disasters?: readonly ActiveDisaster[];
}
