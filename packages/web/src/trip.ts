// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * Trips: a train move that takes several turns. The player picks the way once;
 * then, on each of their turns, this page moves the train as far along it as
 * the turn allows, until it arrives or they stop it.
 *
 * As in the planner, the engine judges every step: these functions only decide
 * which ordinary actions to send.
 */

import { coordKey, milepostAt, reduce, sameCoord, segmentKey, turnPhases } from '@librerails/core';
import type { Action, Coord, GameState, Player, PlayerId } from '@librerails/core';
import { previewMove } from './planner';

export interface Trip {
  /** The whole way, from where the train stood when it was planned. */
  readonly path: readonly Coord[];
  /** Pass the rest of each turn on the way, building included. */
  readonly skipBuild: boolean;
}

export interface TripPlan {
  readonly steps: number;
  /** Turns it takes, this one included if the train can still move in it. */
  readonly turns: number;
  /** Fee for a turn on other players' track, if the way uses any. */
  readonly fee?: number;
}

const playerOf = (state: GameState, id: PlayerId): Player | undefined => state.players.find((p) => p.id === id);

const speedOf = (state: GameState, p: Player): number => state.ruleset.trainTiers[p.train.tier]?.speed ?? 0;

/** The same game, with trains fast enough to go anywhere in one move. */
const withoutSpeedLimit = (state: GameState): GameState => ({
  ...state,
  ruleset: { ...state.ruleset, trainTiers: state.ruleset.trainTiers.map((t) => ({ ...t, speed: Number.MAX_SAFE_INTEGER })) },
});

/** Turns for `steps` mileposts, with `left` moves still to go in this one. */
function turnsFor(steps: number, left: number, speed: number): number {
  if (left <= 0) return Math.ceil(steps / speed);
  return 1 + Math.ceil(Math.max(0, steps - left) / speed);
}

/**
 * What a planned way takes when it is too long for this turn, but fine
 * otherwise. Null when it fits this turn, or cannot be driven at all.
 */
export function planTrip(state: GameState, player: PlayerId, path: readonly Coord[]): TripPlan | null {
  const p = playerOf(state, player);
  if (!p?.train.at || path.length < 2 || previewMove(state, player, path).ok) return null;
  const whole = previewMove(withoutSpeedLimit(state), player, path);
  const speed = speedOf(state, p);
  if (!whole.ok || speed <= 0) return null;
  const owner = new Map(state.track.map((t) => [segmentKey(t.a, t.b), t.owner]));
  const rents = path.some((c, i) => {
    const o = i > 0 ? owner.get(segmentKey(path[i - 1]!, c)) : undefined;
    return o !== undefined && o !== player && !playerOf(state, o)?.out;
  });
  const fee = rents ? state.ruleset.trackUseFee : undefined;
  return {
    steps: whole.steps,
    turns: turnsFor(whole.steps, speed - state.turn.movedThisTurn, speed),
    ...(fee !== undefined ? { fee } : {}),
  };
}

/** The part of a trip still ahead of the train; null when the train is no longer on the way. */
export function wayAhead(state: GameState, player: PlayerId, trip: Trip): readonly Coord[] | null {
  const at = playerOf(state, player)?.train.at;
  if (!at) return null;
  // The last pass, so that a way crossing itself always makes headway.
  const i = trip.path.map(coordKey).lastIndexOf(coordKey(at));
  return i < 0 ? null : trip.path.slice(i);
}

/** Turns a trip still takes, counting this one if the player can still move in it. */
export function turnsLeft(state: GameState, player: PlayerId, trip: Trip): number {
  const p = playerOf(state, player);
  const ahead = wayAhead(state, player, trip);
  if (!p || !ahead) return 0;
  const speed = Math.max(1, speedOf(state, p));
  const phases = turnPhases(state.ruleset, state.turn.round ?? 1);
  const canMove =
    state.players[state.turn.player]?.id === player && phases.indexOf(state.turn.phase) <= phases.indexOf('move');
  return turnsFor(ahead.length - 1, canMove ? speed - state.turn.movedThisTurn : 0, speed);
}

export type TripStep =
  /** Send these; the trip goes on. */
  | { readonly kind: 'go'; readonly actions: readonly Action[] }
  /** Send these; the train is there. */
  | { readonly kind: 'arrive'; readonly actions: readonly Action[] }
  /** The train cannot move on this turn: try again next turn. */
  | { readonly kind: 'wait'; readonly reason: string }
  /** The trip cannot go on. */
  | { readonly kind: 'stop'; readonly reason: string }
  /** Not the moment for it. */
  | { readonly kind: 'none' };

/** Is there a load to deliver, or one a contract wants to pick up, where the train stands? */
function businessHere(state: GameState, player: PlayerId): boolean {
  const p = playerOf(state, player);
  const city = p?.train.at ? milepostAt(state.board, p.train.at)?.city : undefined;
  if (!p || !city) return false;
  const offers = p.hand.flatMap((c) => c.offers);
  if (offers.some((o) => o.city === city.name && p.train.load.includes(o.commodity))) return true;
  const room = p.train.load.length < (state.ruleset.trainTiers[p.train.tier]?.capacity ?? 0);
  return room && offers.some((o) => city.produces.includes(o.commodity) && !p.train.load.includes(o.commodity));
}

/** What a trip does now, for the player on turn. */
export function tripStep(state: GameState, player: PlayerId, trip: Trip): TripStep {
  const p = playerOf(state, player);
  if (state.winner || !p || state.players[state.turn.player]?.id !== player) return { kind: 'none' };
  const ahead = wayAhead(state, player, trip);
  if (!ahead) return { kind: 'stop', reason: 'your train left the planned way' };
  if (ahead.length < 2) return { kind: 'arrive', actions: [] };

  const end: Action = { type: 'END_PHASE', player };
  const phases = turnPhases(state.ruleset, state.turn.round ?? 1);
  const now = phases.indexOf(state.turn.phase);
  const move = phases.indexOf('move');
  if (now !== move) return trip.skipBuild && now < move ? { kind: 'go', actions: [end] } : { kind: 'none' };

  const track = new Set(state.track.map((t) => segmentKey(t.a, t.b)));
  if (ahead.some((c, i) => i > 0 && !track.has(segmentKey(ahead[i - 1]!, c)))) {
    return { kind: 'stop', reason: 'track on the way is gone' };
  }

  const left = speedOf(state, p) - state.turn.movedThisTurn;
  if (left <= 0) return { kind: 'none' };
  // As far as this turn allows: a blizzard slows the train, a closed area holds it at the edge.
  for (let n = Math.min(ahead.length, left + 1); n >= 2; n--) {
    const leg = ahead.slice(0, n);
    const action = previewMove(state, player, leg).action;
    if (!action) continue;
    if (n === ahead.length) return { kind: 'arrive', actions: [action] };
    const moved = reduce(state, action);
    // Somewhere useful on the way: leave the rest of the turn to the player.
    if (!moved.ok || businessHere(moved.state, player)) return { kind: 'go', actions: [action] };
    // On to building, if that is still to come; otherwise nothing is left to do this turn.
    const buildsLater = phases.indexOf('build') > now;
    const rest = buildsLater && !trip.skipBuild ? phases.indexOf('build') - now : phases.length - now;
    return { kind: 'go', actions: [action, ...Array.from({ length: rest }, () => end)] };
  }
  const why = previewMove(state, player, ahead.slice(0, 2)).error;
  return { kind: 'wait', reason: why ?? 'the way is closed' };
}

/** Where a trip goes, in words. */
export function tripGoal(state: GameState, path: readonly Coord[]): string {
  const to = path[path.length - 1];
  return (to && state.board.mileposts.find((m) => sameCoord(m.coord, to))?.city?.name) ?? 'the end of the way';
}

/* ------------------------------------------------------------------ */
/* Kept in this tab, so that reloading the page does not lose a trip   */
/* ------------------------------------------------------------------ */

const keyFor = (roomId: string): string => `librerails:trips:${roomId}`;

export type Trips = Readonly<Record<string, Trip>>;

export function loadTrips(roomId: string | null): Trips {
  if (!roomId) return {};
  try {
    const v = JSON.parse(sessionStorage.getItem(keyFor(roomId)) ?? '{}') as unknown;
    return typeof v === 'object' && v !== null ? (v as Trips) : {};
  } catch {
    return {};
  }
}

export function saveTrips(roomId: string | null, trips: Trips): void {
  if (!roomId) return;
  try {
    if (Object.keys(trips).length === 0) sessionStorage.removeItem(keyFor(roomId));
    else sessionStorage.setItem(keyFor(roomId), JSON.stringify(trips));
  } catch {
    /* storage is full or blocked: the trip just does not survive a reload */
  }
}
