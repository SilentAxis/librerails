// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * Route planning for the board UI.
 *
 * Rule checks are never reimplemented here: every preview runs the planned
 * actions through the engine's own `reduce` on a copy of the state, so the
 * costs and errors shown are exactly what the server will compute. The route
 * finders are only UX helpers that suggest a path; the engine judges it.
 */

import { areAdjacent, buildCostInto, coordKey, neighbors, reduce, sameCoord, segmentKey, trackLinkBlocked, trackLinkCost } from '@librerails/core';
import type { Action, Coord, GameState, PlayerId } from '@librerails/core';

/* ------------------------------------------------------------------ */
/* Track building                                                      */
/* ------------------------------------------------------------------ */

export interface PlannedSegment {
  readonly a: Coord;
  readonly b: Coord;
  /** What building it costs; 0 for track the player already owns. */
  readonly cost: number;
  /** Already the player's track: no action is sent for it. */
  readonly existing: boolean;
  /** Why the engine refuses it (or an earlier segment), if it does. */
  readonly error?: string;
}

export interface TrackPreview {
  readonly segments: readonly PlannedSegment[];
  readonly total: number;
  readonly ok: boolean;
  /** The first refusal, if any. */
  readonly error?: string;
  /** The BUILD_TRACK actions to send, in order (only when `ok`). */
  readonly actions: readonly Action[];
  /** Budget left this turn if the plan is built. */
  readonly budgetLeft: number;
  /**
   * The whole plan, when only money or this turn's limits stand in its way:
   * what it costs in all, and the turns it takes from this one on.
   */
  readonly whole?: { readonly total: number; readonly segments: number; readonly turns: number };
}

/**
 * The same game without limits on what a turn may spend or start, and with
 * money for anything (the goal is out of reach, or being rich would win it).
 */
function withoutLimits(state: GameState, player: PlayerId): GameState {
  const { majorCityBuildsPerTurn: _limit, ...rules } = state.ruleset;
  return {
    ...state,
    ruleset: { ...rules, buildBudgetPerTurn: Infinity, wealthGoal: Infinity },
    players: state.players.map((p) => (p.id === player ? { ...p, cash: 1_000_000 } : p)),
  };
}

/** Turns to build segments at these prices, in order, with `left` of the budget to spend in this turn. */
function turnsToBuild(costs: readonly number[], left: number, budget: number): number {
  let turns = 1;
  let room = left;
  for (const c of costs) {
    if (c > room) {
      turns++;
      room = budget;
    }
    room -= c;
  }
  return turns;
}

function cashOf(state: GameState, player: PlayerId): number {
  return state.players.find((p) => p.id === player)?.cash ?? 0;
}

export function previewTrack(state: GameState, player: PlayerId, path: readonly Coord[]): TrackPreview {
  const now = simulateTrack(state, player, path);
  if (now.ok) return { ...now, whole: { total: now.total, segments: now.actions.length, turns: 1 } };
  const free = simulateTrack(withoutLimits(state, player), player, path);
  if (!free.ok) return now;
  const costs = free.segments.filter((s) => !s.existing).map((s) => s.cost);
  const budget = state.ruleset.buildBudgetPerTurn;
  const turns = turnsToBuild(costs, budget - state.turn.spentThisTurn, budget);
  return { ...now, whole: { total: free.total, segments: costs.length, turns } };
}

/** Build a planned route segment by segment in the engine, as far as it lets us. */
function simulateTrack(state: GameState, player: PlayerId, path: readonly Coord[]): TrackPreview {
  const segments: PlannedSegment[] = [];
  const actions: Action[] = [];
  let sim = state;
  let total = 0;
  let error: string | undefined;

  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!;
    const b = path[i]!;
    const key = segmentKey(a, b);
    const built = sim.track.find((s) => segmentKey(s.a, s.b) === key);
    if (built && built.owner === player) {
      segments.push({ a, b, cost: 0, existing: true, ...(error ? { error } : {}) });
      continue;
    }
    if (error) {
      segments.push({ a, b, cost: 0, existing: false, error });
      continue;
    }
    const action: Action = { type: 'BUILD_TRACK', player, a, b };
    const r = reduce(sim, action);
    if (!r.ok) {
      error = r.error;
      segments.push({ a, b, cost: 0, existing: false, error });
      continue;
    }
    const cost = cashOf(sim, player) - cashOf(r.state, player);
    total += cost;
    sim = r.state;
    actions.push(action);
    segments.push({ a, b, cost, existing: false });
  }

  return {
    segments,
    total,
    ok: !error,
    ...(error ? { error } : {}),
    actions: error ? [] : actions,
    budgetLeft: sim.ruleset.buildBudgetPerTurn - sim.turn.spentThisTurn,
  };
}

/* ------------------------------------------------------------------ */
/* Train movement                                                      */
/* ------------------------------------------------------------------ */

export interface MovePreview {
  readonly ok: boolean;
  readonly error?: string;
  readonly steps: number;
  /** Mileposts of movement left this turn after the move. */
  readonly remaining: number;
  /** Fees paid to other players for using their track. */
  readonly fee?: number;
  readonly action?: Action;
}

export function previewMove(state: GameState, player: PlayerId, path: readonly Coord[]): MovePreview {
  const p = state.players.find((x) => x.id === player);
  const speed = p ? (state.ruleset.trainTiers[p.train.tier]?.speed ?? 0) : 0;
  const left = speed - state.turn.movedThisTurn;
  if (path.length === 0) return { ok: false, error: 'empty move path', steps: 0, remaining: left };
  const action: Action = { type: 'MOVE_TRAIN', player, path };
  const r = reduce(state, action);
  if (!r.ok) return { ok: false, error: r.error, steps: path.length - 1, remaining: left };
  const steps = r.state.turn.movedThisTurn - state.turn.movedThisTurn;
  const fee = (p?.cash ?? 0) - (r.state.players.find((x) => x.id === player)?.cash ?? 0);
  return { ok: true, steps, remaining: speed - r.state.turn.movedThisTurn, fee, action };
}

/* ------------------------------------------------------------------ */
/* Route finders (UX helpers)                                          */
/* ------------------------------------------------------------------ */

/** Estimated cost of building into a milepost, used only to rank routes. */
/**
 * Cheapest-looking route from `from` to `to` for building. Own track is free,
 * other players' track is avoided. Returns the full path including both ends,
 * or null if there is none.
 */
export function suggestBuildRoute(
  state: GameState,
  player: PlayerId,
  from: Coord,
  to: Coord,
  maxNodes = 4000,
): Coord[] | null {
  if (sameCoord(from, to)) return [from];
  const onBoard = new Map(state.board.mileposts.map((m) => [coordKey(m.coord), m]));
  if (!onBoard.has(coordKey(to))) return null;
  const owner = new Map(state.track.map((s) => [segmentKey(s.a, s.b), s.owner]));

  const dist = new Map<string, number>([[coordKey(from), 0]]);
  const prev = new Map<string, Coord>();
  // Small boards: a simple array-based priority queue is plenty.
  const open: { c: Coord; d: number }[] = [{ c: from, d: 0 }];
  let visited = 0;

  while (open.length > 0 && visited < maxNodes) {
    let bi = 0;
    for (let i = 1; i < open.length; i++) if (open[i]!.d < open[bi]!.d) bi = i;
    const { c, d } = open.splice(bi, 1)[0]!;
    if (d > (dist.get(coordKey(c)) ?? Infinity)) continue;
    visited++;
    if (sameCoord(c, to)) break;
    for (const n of neighbors(c)) {
      const nk = coordKey(n);
      const milepost = onBoard.get(nk);
      if (!milepost) continue;
      const o = owner.get(segmentKey(c, n));
      if (o !== undefined && o !== player) continue;
      if (o !== player && trackLinkBlocked(state.board, c, n)) continue;
      const nd = d + (o === player ? 0 : buildCostInto(state.ruleset, milepost) + trackLinkCost(state, c, n));
      if (nd < (dist.get(nk) ?? Infinity)) {
        dist.set(nk, nd);
        prev.set(nk, c);
        open.push({ c: n, d: nd });
      }
    }
  }
  return unwind(prev, from, to);
}

/**
 * Shortest route along the player's own track, for moving the train. Where
 * the rules let trains rent other players' track, that is the fallback.
 */
export function suggestMoveRoute(
  state: GameState,
  player: PlayerId,
  from: Coord,
  to: Coord,
  anyTrack = false,
): Coord[] | null {
  if (sameCoord(from, to)) return [from];
  const own = moveRoute(state, player, from, to, anyTrack);
  if (own || anyTrack || state.ruleset.trackUseFee === undefined) return own;
  return moveRoute(state, player, from, to, true);
}

function moveRoute(state: GameState, player: PlayerId, from: Coord, to: Coord, anyTrack: boolean): Coord[] | null {
  const adj = new Map<string, Coord[]>();
  for (const s of state.track) {
    if (!anyTrack && s.owner !== player) continue;
    const ka = coordKey(s.a);
    const kb = coordKey(s.b);
    adj.set(ka, [...(adj.get(ka) ?? []), s.b]);
    adj.set(kb, [...(adj.get(kb) ?? []), s.a]);
  }
  const prev = new Map<string, Coord>();
  const seen = new Set([coordKey(from)]);
  const queue: Coord[] = [from];
  while (queue.length > 0) {
    const c = queue.shift()!;
    if (sameCoord(c, to)) break;
    for (const n of adj.get(coordKey(c)) ?? []) {
      const nk = coordKey(n);
      if (seen.has(nk)) continue;
      seen.add(nk);
      prev.set(nk, c);
      queue.push(n);
    }
  }
  return unwind(prev, from, to);
}

function unwind(prev: Map<string, Coord>, from: Coord, to: Coord): Coord[] | null {
  if (!prev.has(coordKey(to))) return null;
  const path: Coord[] = [to];
  let c = to;
  while (!sameCoord(c, from)) {
    c = prev.get(coordKey(c))!;
    path.push(c);
  }
  return path.reverse();
}

/**
 * Extend a planned path to reach `target`: adjacent targets are appended
 * directly; going back onto the previous point undoes the last step; anything
 * further is bridged with the route finder.
 */
export function extendPath(
  path: readonly Coord[],
  target: Coord,
  bridge: (from: Coord, to: Coord) => Coord[] | null,
): Coord[] {
  if (path.length === 0) return [target];
  const last = path[path.length - 1]!;
  if (sameCoord(last, target)) return path.slice();
  const prev = path[path.length - 2];
  if (prev && sameCoord(prev, target)) return path.slice(0, -1);
  const existingIdx = path.findIndex((c) => sameCoord(c, target));
  if (existingIdx >= 0) return path.slice(0, existingIdx + 1); // dragged back: trim
  if (areAdjacent(last, target)) return [...path, target];
  const route = bridge(last, target);
  return route ? [...path, ...route.slice(1)] : path.slice();
}
