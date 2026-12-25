// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import type { Board, Coord, DemandCard, DemandOffer, DemandSettings } from './types.js';
import { coordKey, neighbors } from './grid.js';
import { trackLinkBlocked } from './crossings.js';
import { nextInt, seedRng, type RngState } from './rng.js';

export interface DemandDeckOptions extends DemandSettings {
  readonly seed?: number;
  /** Prefix of generated card ids (default `d`). */
  readonly idPrefix?: string;
}

const DEFAULTS = { size: 24, offersPerCard: 3, minPayout: 10, maxPayout: 48 } as const;

/** Hauls shorter than this are only offered when nothing farther exists. */
const SHORT_HAUL = 3;

/** Straight-line distance on the axial grid, in mileposts. */
export function hexDistance(a: Coord, b: Coord): number {
  const dq = a.q - b.q;
  const dr = a.r - b.r;
  return (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
}

/**
 * Mileposts along the shortest land route from the nearest of `sources` to
 * every milepost reachable from them, by key. Water is not crossed.
 */
export function landDistances(board: Board, sources: readonly Coord[]): Map<string, number> {
  const land = new Set<string>();
  for (const m of board.mileposts) if (m.terrain !== 'water') land.add(coordKey(m.coord));
  const dist = new Map<string, number>();
  let frontier: Coord[] = [];
  for (const s of sources) {
    const k = coordKey(s);
    if (land.has(k) && !dist.has(k)) {
      dist.set(k, 0);
      frontier.push(s);
    }
  }
  for (let d = 1; frontier.length > 0; d++) {
    const next: Coord[] = [];
    for (const c of frontier) {
      for (const n of neighbors(c)) {
        const k = coordKey(n);
        if (land.has(k) && !dist.has(k) && !trackLinkBlocked(board, c, n)) {
          dist.set(k, d);
          next.push(n);
        }
      }
    }
    frontier = next;
  }
  return dist;
}

interface Haul {
  readonly city: string;
  /** Mileposts from the nearest producer. */
  readonly distance: number;
}

interface CommodityHauls {
  readonly commodity: string;
  /** Places it can be sent to, farther ones first in preference. */
  readonly hauls: readonly Haul[];
}

/** For each commodity, how far each city that does not make it lies from the nearest one that does. */
function haulsByCommodity(board: Board): CommodityHauls[] {
  const cityPosts = new Map<string, Coord[]>();
  const producers = new Map<string, Coord[]>();
  const makes = new Map<string, Set<string>>();
  for (const m of board.mileposts) {
    const c = m.city;
    if (!c) continue;
    cityPosts.set(c.name, [...(cityPosts.get(c.name) ?? []), m.coord]);
    for (const g of c.produces) {
      producers.set(g, [...(producers.get(g) ?? []), m.coord]);
      makes.set(c.name, (makes.get(c.name) ?? new Set()).add(g));
    }
  }
  const out: CommodityHauls[] = [];
  for (const [commodity, sources] of producers) {
    const dist = landDistances(board, sources);
    const hauls: Haul[] = [];
    for (const [city, posts] of cityPosts) {
      if (makes.get(city)?.has(commodity)) continue;
      let best = Infinity;
      for (const p of posts) best = Math.min(best, dist.get(coordKey(p)) ?? Infinity);
      if (best === Infinity) {
        // Not reachable over land (an island): price it as a longer haul.
        for (const p of posts) for (const s of sources) best = Math.min(best, Math.ceil(hexDistance(p, s) * 1.5));
      }
      hauls.push({ city, distance: best });
    }
    if (hauls.length > 0) out.push({ commodity, hauls });
  }
  // Map iteration order follows the board, so the deck stays deterministic.
  return out;
}

/** The distance a long haul on this board covers: the 90th percentile of all hauls. */
function longHaul(all: readonly CommodityHauls[]): number {
  const ds = all.flatMap((c) => c.hauls.map((h) => h.distance)).sort((a, b) => a - b);
  if (ds.length === 0) return 1;
  return Math.max(1, ds[Math.min(ds.length - 1, Math.floor(ds.length * 0.9))]!);
}

/** The long haul, in mileposts, that the rules' usual amounts of money suit. */
export const USUAL_LONG_HAUL = 32;
/** However big the map, never more than this many times the usual amounts. */
export const MAX_MAP_SCALE = 3;

const scaleFor = (haul: number): number => Math.min(MAX_MAP_SCALE, Math.max(1, haul / USUAL_LONG_HAUL));

/** How many times the usual distance goods travel on this map: 1 (also for small maps) to MAX_MAP_SCALE. */
export function mapScale(board: Board): number {
  return scaleFor(longHaul(haulsByCommodity(board)));
}

/**
 * How offers are priced: `base` plus `rate` per milepost, within the limits.
 * Without a fixed rate, a long haul on this map pays about the maximum, which
 * is higher on a big map: track there costs more, for the same few contracts.
 */
function payRates(
  all: readonly CommodityHauls[],
  s: DemandSettings,
): { minPayout: number; maxPayout: number; rate: number; base: number } {
  const minPayout = s.minPayout ?? DEFAULTS.minPayout;
  if (s.perMilepost !== undefined) return { minPayout, maxPayout: s.maxPayout ?? Infinity, rate: s.perMilepost, base: 0 };
  const haul = longHaul(all);
  const maxPayout = s.maxPayout ?? Math.round(DEFAULTS.maxPayout * scaleFor(haul));
  return { minPayout, maxPayout, rate: (maxPayout - minPayout) / haul, base: minPayout };
}

/**
 * Build a deterministic deck of demand cards from a board's cities and the
 * commodities they produce. Each offer asks for a commodity at a city that
 * does not make it, and pays by how far it has to travel: the shortest land
 * route from the nearest producer, so a long haul pays more than a short one.
 */
export function generateDemandDeck(board: Board, opts: DemandDeckOptions = {}): DemandCard[] {
  const size = opts.size ?? DEFAULTS.size;
  const offersPerCard = Math.max(1, opts.offersPerCard ?? DEFAULTS.offersPerCard);
  const prefix = opts.idPrefix ?? 'd';

  const all = haulsByCommodity(board);
  if (all.length === 0) return [];

  const { minPayout, maxPayout, rate, base } = payRates(all, opts);
  /** `spread` is a factor near 1, so equal distances do not all pay the same. */
  const payout = (d: number, spread: number): number =>
    Math.max(1, Math.round(Math.min(maxPayout, Math.max(minPayout, (base + rate * d) * spread))));

  let state: RngState = seedRng(opts.seed ?? 1);
  const int = (n: number): number => {
    const r = nextInt(state, n);
    state = r.state;
    return r.value;
  };

  const cards: DemandCard[] = [];
  for (let i = 0; i < size; i++) {
    const offers: DemandOffer[] = [];
    const used = new Set<string>();
    for (let j = 0; j < offersPerCard; j++) {
      // A card asks for different goods when the map has enough of them.
      const fresh = all.filter((c) => !used.has(c.commodity));
      const pool = fresh.length > 0 ? fresh : all;
      const info = pool[int(pool.length)]!;
      used.add(info.commodity);
      const far = info.hauls.filter((h) => h.distance >= SHORT_HAUL);
      const options = far.length > 0 ? far : info.hauls;
      const haul = options[int(options.length)]!;
      offers.push({ commodity: info.commodity, city: haul.city, payout: payout(haul.distance, 0.9 + int(21) / 100) });
    }
    cards.push({ id: `${prefix}${i + 1}`, offers });
  }
  return cards;
}

/**
 * What a generated offer would pay, before its ±10% spread, for sending a
 * good to a city: for suggesting payouts on cards written by hand. Undefined
 * when no city makes the good, or the city makes it itself.
 */
export function payoutFor(board: Board, commodity: string, city: string, settings: DemandSettings = {}): number | undefined {
  const all = haulsByCommodity(board);
  const haul = all.find((c) => c.commodity === commodity)?.hauls.find((h) => h.city === city);
  if (!haul) return undefined;
  const { minPayout, maxPayout, rate, base } = payRates(all, settings);
  return Math.max(1, Math.round(Math.min(maxPayout, Math.max(minPayout, base + rate * haul.distance))));
}

/**
 * Every city a game's deck on this board could ask for deliveries to: the
 * cities named on the map's own cards, and, when cards are generated, every
 * city a generated offer could name (any city that lacks some good made
 * elsewhere on the map).
 */
export function deckCities(board: Board): Set<string> {
  const out = new Set<string>();
  const written = board.demand?.cards ?? [];
  for (const card of written) for (const o of card.offers) out.add(o.city);
  if (written.length === 0 || board.demand?.generate) {
    for (const c of haulsByCommodity(board)) for (const h of c.hauls) out.add(h.city);
  }
  return out;
}

/**
 * The deck a game on this board starts with: the map's own cards, generated
 * ones, or both, as the map's card set says. `defaultSize` is used when the
 * map does not give a size.
 */
export function buildDemandDeck(board: Board, seed: number, defaultSize: number = DEFAULTS.size): DemandCard[] {
  const written = board.demand?.cards ?? [];
  const gen = board.demand?.generate;
  if (written.length > 0 && !gen) return [...written];
  const size = gen?.size ?? defaultSize;
  const missing = Math.max(0, size - written.length);
  const generated = generateDemandDeck(board, { ...gen, seed, size: missing, idPrefix: written.length > 0 ? 'g' : 'd' });
  // Card ids must stay unique: rename any generated card a written one already uses.
  const taken = new Set(written.map((c) => c.id));
  const renamed = generated.map((c) => {
    let id = c.id;
    while (taken.has(id)) id = `g${id}`;
    taken.add(id);
    return id === c.id ? c : { ...c, id };
  });
  return [...written, ...renamed];
}
