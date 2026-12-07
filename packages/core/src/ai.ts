// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * A computer player.
 *
 * `chooseBotAction` looks at the game state and returns the next action for
 * the player on turn. It keeps no memory between calls, so a bot picks up
 * exactly where it left off after a server restart, and it is deterministic,
 * so games stay replayable. Every choice is checked with the engine's own
 * `reduce`; when nothing useful is legal the bot ends the phase.
 *
 * Strategy, per turn:
 *  - pick the contract offer with the best payout for the track and travel it
 *    still needs (cargo already on board counts as half done);
 *  - build toward its source city and then its destination;
 *  - drive there, load, deliver;
 *  - with spare cash, upgrade the train and reach for great cities, which the
 *    win condition needs.
 *
 * Levels (see BOT_LEVELS) change how well it plays, not what it may do.
 */

import type { Action } from './actions.js';
import { coordKey, neighbors, segmentKey } from './grid.js';
import { trackLinkBlocked, trackLinkCost } from './crossings.js';
import { buildCostInto, trainUpgradeCost } from './ruleset.js';
import { cityEntryError, greatCitiesConnected, greatCitiesNeeded, reduce, wealthGoal } from './reduce.js';
import { suggestTrackSale } from './stranded.js';
import type { Board, Coord, GameState, Milepost, Player, PlayerId } from './types.js';

/* ------------------------------------------------------------------ */
/* Levels                                                              */
/* ------------------------------------------------------------------ */

export type BotLevel = 'easy' | 'normal' | 'hard';

export const BOT_LEVELS: readonly BotLevel[] = ['easy', 'normal', 'hard'];

interface Skill {
  /** Share of the build budget it spends each turn. */
  readonly buildShare: number;
  /** Buys faster or bigger trains. */
  readonly upgrades: boolean;
  /** Cash kept back before spending on extras. */
  readonly reserve: number;
  /** Weighs what a route's track costs when choosing a delivery. */
  readonly countsCost: boolean;
  /** Picks up goods other cards want while passing through a city. */
  readonly extraLoads: boolean;
  /** With a route finished, starts the track for the next delivery. */
  readonly plansAhead: boolean;
}

const SKILLS: Readonly<Record<BotLevel, Skill>> = {
  easy: { buildShare: 0.5, upgrades: false, reserve: 40, countsCost: false, extraLoads: false, plansAhead: false },
  normal: { buildShare: 1, upgrades: true, reserve: 40, countsCost: true, extraLoads: false, plansAhead: false },
  hard: { buildShare: 1, upgrades: true, reserve: 20, countsCost: true, extraLoads: true, plansAhead: true },
};

/* ------------------------------------------------------------------ */
/* Board lookups (cached per board)                                    */
/* ------------------------------------------------------------------ */

interface BoardInfo {
  readonly byKey: ReadonlyMap<string, Milepost>;
  readonly cityByName: ReadonlyMap<string, Milepost>;
  /** commodity → cities producing it, in board order. */
  readonly sources: ReadonlyMap<string, readonly Milepost[]>;
  readonly greatCities: readonly Milepost[];
}

const boardCache = new WeakMap<Board, BoardInfo>();

function boardInfo(board: Board): BoardInfo {
  let info = boardCache.get(board);
  if (info) return info;
  const byKey = new Map<string, Milepost>();
  const cityByName = new Map<string, Milepost>();
  const sources = new Map<string, Milepost[]>();
  const greatCities: Milepost[] = [];
  for (const m of board.mileposts) {
    byKey.set(coordKey(m.coord), m);
    if (!m.city) continue;
    cityByName.set(m.city.name, m);
    if (m.city.great) greatCities.push(m);
    for (const c of m.city.produces) {
      const list = sources.get(c) ?? [];
      list.push(m);
      sources.set(c, list);
    }
  }
  info = { byKey, cityByName, sources, greatCities };
  boardCache.set(board, info);
  return info;
}

const hexDistance = (a: Coord, b: Coord): number => {
  const dq = a.q - b.q;
  const dr = a.r - b.r;
  return (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
};

/* ------------------------------------------------------------------ */
/* Path finding                                                        */
/* ------------------------------------------------------------------ */

/** Tiny binary min-heap keyed by number. */
class Heap {
  private readonly items: { k: string; d: number }[] = [];
  get size(): number {
    return this.items.length;
  }
  push(k: string, d: number): void {
    const a = this.items;
    a.push({ k, d });
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p]!.d <= a[i]!.d) break;
      [a[p], a[i]] = [a[i]!, a[p]!];
      i = p;
    }
  }
  pop(): { k: string; d: number } {
    const a = this.items;
    const top = a[0]!;
    const last = a.pop()!;
    if (a.length > 0) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l]!.d < a[m]!.d) m = l;
        if (r < a.length && a[r]!.d < a[m]!.d) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i]!, a[m]!];
        i = m;
      }
    }
    return top;
  }
}

interface Tree {
  readonly dist: ReadonlyMap<string, number>;
  readonly prev: ReadonlyMap<string, string>;
}

/** What the bot knows about the track for one decision. */
interface View {
  readonly state: GameState;
  readonly me: Player;
  readonly info: BoardInfo;
  /** segment key → owner */
  readonly owner: ReadonlyMap<string, PlayerId>;
  /** Mileposts on my network. */
  readonly network: ReadonlySet<string>;
  /**
   * Mileposts the train can reach on my own track (just its milepost when it
   * stands off my track); null before the train is placed. My track may be in
   * several pieces, and only this one is any use to the train.
   */
  readonly trainPiece: ReadonlySet<string> | null;
  /** Memoised build-cost trees by source key. */
  readonly trees: Map<string, Tree>;
  readonly skill: Skill;
}

/** Mileposts joined to `start` by my own track. */
function pieceOf(state: GameState, me: PlayerId, start: string): Set<string> {
  const adj = new Map<string, string[]>();
  for (const t of state.track) {
    if (t.owner !== me) continue;
    const a = coordKey(t.a);
    const b = coordKey(t.b);
    (adj.get(a) ?? adj.set(a, []).get(a)!).push(b);
    (adj.get(b) ?? adj.set(b, []).get(b)!).push(a);
  }
  const seen = new Set([start]);
  const stack = [start];
  while (stack.length > 0) {
    for (const x of adj.get(stack.pop()!) ?? []) {
      if (!seen.has(x)) {
        seen.add(x);
        stack.push(x);
      }
    }
  }
  return seen;
}

function makeView(state: GameState, me: Player, level: BotLevel): View {
  const owner = new Map<string, PlayerId>();
  const network = new Set<string>();
  for (const s of state.track) {
    owner.set(segmentKey(s.a, s.b), s.owner);
    if (s.owner === me.id) {
      network.add(coordKey(s.a));
      network.add(coordKey(s.b));
    }
  }
  const trainPiece = me.train.at ? pieceOf(state, me.id, coordKey(me.train.at)) : null;
  return { state, me, info: boardInfo(state.board), owner, network, trainPiece, trees: new Map(), skill: SKILLS[level] };
}

const toCoord = (k: string): Coord => {
  const [q, r] = k.split(',');
  return { q: Number(q), r: Number(r) };
};

/**
 * Cheapest track to build from `sources` to every milepost: my own track is
 * free, other players' track cannot be built over, and entering a milepost
 * costs its terrain.
 */
function buildTree(v: View, sources: readonly string[]): Tree {
  const memoKey = sources.length === 1 ? sources[0]! : null;
  if (memoKey) {
    const hit = v.trees.get(memoKey);
    if (hit) return hit;
  }
  const dist = new Map<string, number>();
  const prev = new Map<string, string>();
  const heap = new Heap();
  for (const s of sources) {
    dist.set(s, 0);
    heap.push(s, 0);
  }
  const closed = new Map<string, boolean>();
  const isClosed = (mp: Milepost): boolean => {
    const k = coordKey(mp.coord);
    let c = closed.get(k);
    if (c === undefined) closed.set(k, (c = cityEntryError(v.state, v.me.id, mp) !== null));
    return c;
  };
  while (heap.size > 0) {
    const { k, d } = heap.pop();
    if (d > (dist.get(k) ?? Infinity)) continue;
    for (const n of neighbors(toCoord(k))) {
      const nk = coordKey(n);
      const mp = v.info.byKey.get(nk);
      if (!mp) continue;
      const seg = v.owner.get(segmentKey(toCoord(k), n));
      let w: number;
      if (seg === v.me.id) w = 0;
      else if (seg !== undefined) continue;
      else if (trackLinkBlocked(v.state.board, toCoord(k), n)) continue;
      else if (mp.city && isClosed(mp)) continue;
      else w = buildCostInto(v.state.ruleset, mp) + trackLinkCost(v.state, toCoord(k), n);
      const nd = d + w;
      if (nd < (dist.get(nk) ?? Infinity)) {
        dist.set(nk, nd);
        prev.set(nk, k);
        heap.push(nk, nd);
      }
    }
  }
  const tree = { dist, prev };
  if (memoKey) v.trees.set(memoKey, tree);
  return tree;
}

/** Path from the tree's source to `target`, as milepost keys. */
function pathTo(tree: Tree, target: string): string[] | null {
  if (!tree.dist.has(target)) return null;
  const out = [target];
  let k = target;
  while (tree.prev.has(k)) {
    k = tree.prev.get(k)!;
    out.push(k);
  }
  return out.reverse();
}

/**
 * Cheapest track out of my network. Once the train is on the board, only the
 * piece it can reach counts: track elsewhere is no use until joined to it.
 * Before that, where the rules let new track start at any major city, those
 * count as starting points too (unless `ownOnly`).
 */
function networkTree(v: View, ownOnly = false): Tree | null {
  const starts = new Set(v.trainPiece ?? v.network);
  if (!ownOnly && !v.trainPiece && v.state.ruleset.buildFrom === 'major-city') {
    for (const m of v.state.board.mileposts) if (m.city?.size === 'major') starts.add(coordKey(m.coord));
  }
  if (starts.size === 0) return null;
  const key = ownOnly ? '#own' : '#network';
  const hit = v.trees.get(key);
  if (hit) return hit;
  const tree = buildTree(v, [...starts].sort());
  v.trees.set(key, tree);
  return tree;
}

/**
 * Shortest drive along my own track to `to`, or to any city when `to` is
 * null. `behind` is a first step the train may not take (it cannot reverse
 * between cities).
 */
function drivePath(v: View, from: Coord, to: Coord | null, behind: Coord | null = null): Coord[] | null {
  const start = coordKey(from);
  const goal = to ? coordKey(to) : null;
  if (start === goal) return [from];
  const prev = new Map<string, string>([[start, start]]);
  const queue = [start];
  const blocked = behind ? coordKey(behind) : null;
  for (let i = 0; i < queue.length; i++) {
    const k = queue[i]!;
    const c = toCoord(k);
    for (const n of neighbors(c)) {
      const nk = coordKey(n);
      if (prev.has(nk) || v.owner.get(segmentKey(c, n)) !== v.me.id) continue;
      if (k === start && nk === blocked) continue;
      prev.set(nk, k);
      if (nk === goal || (goal === null && v.info.byKey.get(nk)?.city)) {
        const out = [nk];
        let x = nk;
        while (x !== start) {
          x = prev.get(x)!;
          out.push(x);
        }
        return out.reverse().map(toCoord);
      }
      queue.push(nk);
    }
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Choosing a delivery                                                 */
/* ------------------------------------------------------------------ */

interface Plan {
  readonly commodity: string;
  readonly cardId: string;
  readonly payout: number;
  /** Pick-up city; null when the cargo is already on the train. */
  readonly source: Milepost | null;
  readonly dest: Milepost;
  /** Track still to build, in order, as milepost keys. */
  readonly route: readonly string[];
  readonly buildCost: number;
}

function planRoute(v: View, source: Milepost | null, dest: Milepost): { route: string[]; cost: number } | null {
  const destKey = coordKey(dest.coord);
  const net = networkTree(v);
  if (!source) {
    if (!net) return null;
    const route = pathTo(net, destKey);
    return route ? { route, cost: net.dist.get(destKey)! } : null;
  }
  const srcKey = coordKey(source.coord);
  const fromSource = buildTree(v, [srcKey]);
  const leg2 = pathTo(fromSource, destKey);
  if (!leg2) return null;
  if (!net) return { route: leg2, cost: fromSource.dist.get(destKey)! };
  const leg1 = pathTo(net, srcKey);
  if (!leg1) return null;
  return {
    route: [...leg1, ...leg2.slice(1)],
    cost: net.dist.get(srcKey)! + fromSource.dist.get(destKey)!,
  };
}

/** The best delivery to work on, leaving out the contract `skipCard`. */
function choosePlan(v: View, skipCard?: string): Plan | null {
  const { me, state, info } = v;
  const tier = state.ruleset.trainTiers[me.train.tier];
  const speed = Math.max(1, tier?.speed ?? 1);
  const budget = Math.max(1, state.ruleset.buildBudgetPerTurn);
  const at = me.train.at;

  let best: Plan | null = null;
  let bestScore = -Infinity;
  for (const card of me.hand) {
    if (card.id === skipCard) continue;
    for (const offer of card.offers) {
      const dest = info.cityByName.get(offer.city);
      if (!dest) continue;
      const carried = me.train.load.includes(offer.commodity);
      const sources: (Milepost | null)[] = carried ? [null] : [...(info.sources.get(offer.commodity) ?? [])];
      for (const source of sources) {
        const r = planRoute(v, source, dest);
        if (!r || !buildable(v, r.route)) continue;
        const from = at ?? source?.coord ?? dest.coord;
        const travel = source
          ? hexDistance(from, source.coord) + hexDistance(source.coord, dest.coord)
          : hexDistance(from, dest.coord);
        const turns = Math.ceil(travel / speed) + Math.ceil(r.cost / budget) + (source ? 1 : 0);
        let score = (offer.payout - (v.skill.countsCost ? r.cost : 0)) / (turns + 1);
        // Track the bot cannot pay for may never get built.
        if (r.cost > me.cash) score -= 1000 + r.cost;
        if (score > bestScore) {
          bestScore = score;
          best = {
            commodity: offer.commodity,
            cardId: card.id,
            payout: offer.payout,
            source,
            dest,
            route: r.route,
            buildCost: r.cost,
          };
        }
      }
    }
  }
  return best;
}

/* ------------------------------------------------------------------ */
/* Actions per phase                                                   */
/* ------------------------------------------------------------------ */

const legal = (state: GameState, action: Action): boolean => reduce(state, action).ok;

/**
 * Can the next unbuilt segment of `route` be built at all, budget and the
 * per-turn limits aside? A route through a blocked city would stall forever.
 */
function buildable(v: View, route: readonly string[]): boolean {
  for (let i = 1; i < route.length; i++) {
    const a = toCoord(route[i - 1]!);
    const b = toCoord(route[i]!);
    if (v.owner.get(segmentKey(a, b)) === v.me.id) continue;
    const fresh: GameState = {
      ...v.state,
      players: v.state.players.map((p) => (p.id === v.me.id ? { ...p, cash: Math.max(p.cash, 1000) } : p)),
      turn: { ...v.state.turn, player: v.state.players.indexOf(v.me), phase: 'build', spentThisTurn: 0, majorBuilds: 0, acted: true },
    };
    return legal(fresh, { type: 'BUILD_TRACK', player: v.me.id, a, b });
  }
  return true;
}

/** The next segment of `route` I do not own yet, if building it is legal. */
function nextSegment(v: View, route: readonly string[]): Action | null {
  for (let i = 1; i < route.length; i++) {
    const a = toCoord(route[i - 1]!);
    const b = toCoord(route[i]!);
    if (v.owner.get(segmentKey(a, b)) === v.me.id) continue;
    const action: Action = { type: 'BUILD_TRACK', player: v.me.id, a, b };
    return legal(v.state, action) ? action : null;
  }
  return null;
}

/** Track toward the cheapest great city not on my network yet. */
function towardGreatCity(v: View): Action | null {
  const net = networkTree(v, true);
  if (!net) return null;
  let target: string | null = null;
  let cost = Infinity;
  for (const m of v.info.greatCities) {
    const k = coordKey(m.coord);
    if (v.network.has(k)) continue;
    const d = net.dist.get(k) ?? Infinity;
    if (d < cost) {
      cost = d;
      target = k;
    }
  }
  if (!target) return null;
  const route = pathTo(net, target);
  return route ? nextSegment(v, route) : null;
}


function buildPhase(v: View, plan: Plan | null): Action | null {
  const { state, me, skill } = v;
  const rules = state.ruleset;
  if (state.turn.spentThisTurn >= rules.buildBudgetPerTurn * skill.buildShare) return null;
  const needGreat = greatCitiesConnected(state, me.id) < greatCitiesNeeded(state);

  // Rich enough to win: the great cities are all that is missing.
  if (needGreat && me.cash >= wealthGoal(state)) {
    const a = towardGreatCity(v);
    if (a) return a;
  }

  if (plan) {
    const a = nextSegment(v, plan.route);
    if (a) return a;
  }

  // Route done (or none): a faster train before anything else.
  const routeDone = !plan || plan.route.every((k, i) => i === 0 || v.owner.get(segmentKey(toCoord(plan.route[i - 1]!), toCoord(k))) === me.id);
  if (skill.upgrades && routeDone && state.turn.spentThisTurn === 0) {
    const current = rules.trainTiers[me.train.tier];
    for (let t = 0; t < rules.trainTiers.length; t++) {
      const tier = rules.trainTiers[t]!;
      if (t === me.train.tier || !current) continue;
      const better = tier.speed >= current.speed && tier.capacity >= current.capacity && (tier.speed > current.speed || tier.capacity > current.capacity);
      if (!better || me.cash - trainUpgradeCost(current, tier) < skill.reserve) continue;
      const a: Action = { type: 'UPGRADE_TRAIN', player: me.id, tier: t };
      if (legal(state, a)) return a;
    }
  }

  if (routeDone && needGreat && me.cash > skill.reserve + 20) {
    const a = towardGreatCity(v);
    if (a) return a;
  }

  // Money left over: lay track for the next delivery already.
  if (routeDone && plan && skill.plansAhead && me.cash > skill.reserve) {
    const next = choosePlan(v, plan.cardId);
    const a = next ? nextSegment(v, next.route) : null;
    if (a) return a;
  }
  return null;
}

function movePhase(v: View, plan: Plan | null): Action | null {
  const { state, me } = v;
  const id = me.id;
  const tier = state.ruleset.trainTiers[me.train.tier];
  if (!tier || !plan) return null;
  const waypoint = plan.source && !me.train.load.includes(plan.commodity) ? plan.source : plan.dest;

  if (!me.train.at) {
    // Place the train on the piece of track the plan starts from, at the
    // city there closest to where it must go.
    const start = plan.route[0];
    const piece = !start ? v.network : v.network.has(start) ? pieceOf(state, id, start) : new Set<string>();
    let best: Milepost | null = start && !v.network.has(start) ? (v.info.byKey.get(start) ?? null) : null;
    for (const k of [...piece].sort()) {
      const m = v.info.byKey.get(k);
      if (!m?.city) continue;
      if (!best || hexDistance(m.coord, waypoint.coord) < hexDistance(best.coord, waypoint.coord)) best = m;
    }
    if (!best) return null;
    const a: Action = { type: 'MOVE_TRAIN', player: id, path: [best.coord] };
    return legal(state, a) ? a : null;
  }

  // Stopped at a city on the way: handle cargo there first, then drive on.
  const cargo = cargoAction(v, plan);
  if (cargo) return cargo;

  const left = tier.speed - state.turn.movedThisTurn;
  if (left <= 0) return null;
  // Between cities the train cannot turn back: if the way lies behind it,
  // run on to the nearest city ahead and turn there.
  const here = me.train.at;
  const behind = state.ruleset.reverseOnlyAtCity && !v.info.byKey.get(coordKey(here))?.city ? (me.train.from ?? null) : null;
  const path = drivePath(v, here, waypoint.coord, behind) ?? (behind ? drivePath(v, here, null, behind) : null);
  if (!path || path.length < 2) return null;
  // As far as it may go: a blizzard slows the train, and a closed area stops
  // it at the edge to wait.
  for (let n = Math.min(path.length, left + 1); n >= 2; n--) {
    const a: Action = { type: 'MOVE_TRAIN', player: id, path: path.slice(0, n) };
    if (legal(state, a)) return a;
  }
  return null;
}

/** Best payout in hand for a commodity (0 if no card wants it). */
function bestPayout(me: Player, commodity: string): number {
  let best = 0;
  for (const c of me.hand) for (const o of c.offers) if (o.commodity === commodity) best = Math.max(best, o.payout);
  return best;
}

/** Deliver, drop or load at the city the train stands on, during the move or after it. */
function cargoAction(v: View, plan: Plan | null): Action | null {
  const { state, me, info } = v;
  const at = me.train.at;
  if (!at) return null;
  const city = info.byKey.get(coordKey(at))?.city;
  if (!city) return null;

  // Deliver whatever pays best here.
  let best: { action: Action; payout: number } | null = null;
  for (const card of me.hand) {
    for (const o of card.offers) {
      if (o.city !== city.name || !me.train.load.includes(o.commodity)) continue;
      if (best && best.payout >= o.payout) continue;
      const action: Action = { type: 'UNLOAD', player: me.id, commodity: o.commodity, cardId: card.id };
      if (legal(state, action)) best = { action, payout: o.payout };
    }
  }
  if (best) return best.action;

  // Dump cargo no card in hand wants any more, to make room.
  const wanted = new Set(me.hand.flatMap((c) => c.offers.map((o) => o.commodity)));
  for (const commodity of me.train.load) {
    if (wanted.has(commodity)) continue;
    const action: Action = { type: 'DROP_LOAD', player: me.id, commodity };
    if (legal(state, action)) return action;
  }

  // Pick up the planned cargo, one unit, making room if the train is full.
  const capacity = state.ruleset.trainTiers[me.train.tier]?.capacity ?? 0;
  if (plan?.source && !me.train.load.includes(plan.commodity) && plan.source.city?.name === city.name) {
    if (me.train.load.length >= capacity) {
      const worst = [...me.train.load].sort((a, b) => bestPayout(me, a) - bestPayout(me, b))[0];
      const drop: Action = { type: 'DROP_LOAD', player: me.id, commodity: worst! };
      if (worst && legal(state, drop)) return drop;
    }
    const action: Action = { type: 'LOAD', player: me.id, commodity: plan.commodity };
    if (legal(state, action)) return action;
  }

  // Goods another card wants, while passing: always leave a place for the plan's own cargo.
  if (v.skill.extraLoads) {
    const keep = plan && !me.train.load.includes(plan.commodity) ? 1 : 0;
    for (const commodity of city.produces) {
      if (me.train.load.length + 1 + keep > capacity) break;
      if (me.train.load.includes(commodity) || bestPayout(me, commodity) === 0) continue;
      const action: Action = { type: 'LOAD', player: me.id, commodity };
      if (legal(state, action)) return action;
    }
  }
  return null;
}

/**
 * The next action for the player whose turn it is. Always returns an action
 * the engine accepts, unless the game is over (then it returns null).
 */
export function chooseBotAction(state: GameState, level: BotLevel = 'normal'): Action | null {
  if (state.winner) return null;
  const me = state.players[state.turn.player];
  if (!me) return null;
  // Stranded on rivals' track without the fee: sell track to raise it.
  const sale = suggestTrackSale(state, me.id);
  if (sale) {
    const a: Action = { type: 'SELL_TRACK', player: me.id, segments: sale.map(({ a, b }) => ({ a, b })) };
    if (legal(state, a)) return a;
  }

  const v = makeView(state, me, level);
  const plan = choosePlan(v);

  // Nothing in hand is worth doing (or can be done): trade the hand in, where
  // the rules allow, rather than sit still turn after turn.
  if (!plan && state.ruleset.discardHand && !state.turn.acted && me.train.load.length === 0) {
    const a: Action = { type: 'DISCARD_HAND', player: me.id };
    if (legal(state, a)) return a;
  }

  let action: Action | null = null;
  switch (state.turn.phase) {
    case 'build':
      action = buildPhase(v, plan);
      break;
    case 'move':
      action = movePhase(v, plan);
      break;
    case 'transfer':
      action = cargoAction(v, plan);
      break;
    case 'end':
      break;
  }
  return action ?? { type: 'END_PHASE', player: me.id };
}

/**
 * Most actions one bot turn may take before the caller should force the turn
 * to end. A turn is at most a budget's worth of single segments plus a few
 * moves and transfers; this is a safety net, not a rule.
 */
export const BOT_TURN_ACTION_LIMIT = 200;
