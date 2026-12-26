// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import type {
  Board,
  BoardDemand,
  BoardGeo,
  BoardLayout,
  CitySize,
  Coord,
  DemandCard,
  DemandSettings,
  MapFeature,
  MapFeatureKind,
  Milepost,
  Terrain,
  TrackLink,
} from '@librerails/core';
import { areAdjacent, coordKey, segmentKey } from '@librerails/core';

/**
 * The native LibreRails map format: a small, documented JSON document. Content
 * assets (the maps themselves) are licensed CC-BY-SA-4.0; this code is AGPL.
 */
export const LRMAP_FORMAT = 'librerails-map' as const;
export const LRMAP_VERSION = 1 as const;

export interface LrCity {
  readonly name: string;
  readonly size: CitySize;
  readonly produces?: readonly string[];
  readonly great?: boolean;
}

export interface LrMilepost {
  readonly q: number;
  readonly r: number;
  readonly terrain: Terrain;
  readonly city?: LrCity;
}

export interface LrMapFile {
  readonly format: typeof LRMAP_FORMAT;
  readonly version: number;
  readonly id: string;
  readonly name: string;
  /** SPDX or human license of this map's *content* (e.g. "CC-BY-SA-4.0"). */
  readonly license?: string;
  readonly attribution?: string;
  /** Hex orientation for drawing; defaults to `pointy`. */
  readonly layout?: BoardLayout;
  readonly mileposts: readonly LrMilepost[];
  /** Coastlines, lake shores, rivers and borders. Rivers can require bridges. */
  readonly features?: readonly LrFeature[];
  /** Restrictions and surcharges on individual track segments. */
  readonly trackLinks?: readonly TrackLink[];
  /** The map's card set: written cards, generator settings, or both. */
  readonly demand?: LrDemand;
  /**
   * Where a real-world map lies on the globe: for the editor (suggesting goods
   * for a new city, lining up a picture), and for disasters that suit the
   * climate.
   */
  readonly geo?: LrGeo;
}

/** The grid of a real-world map (see BoardGeo in core). */
export type LrGeo = BoardGeo;

export interface LrOffer {
  readonly commodity: string;
  /** Name of a city on this map. */
  readonly city: string;
  readonly payout: number;
}

export interface LrCard {
  readonly id: string;
  readonly offers: readonly LrOffer[];
}

export interface LrDemand {
  /** Cards written by hand. Alone, they are the whole deck. */
  readonly cards?: readonly LrCard[];
  /** Generated cards; with written cards, they top the deck up to `size`. */
  readonly generate?: DemandSettings;
}

export interface LrFeature {
  readonly kind: MapFeatureKind;
  /** Flat `q0, r0, q1, r1, …`, axial units, at least two points. */
  readonly path: readonly number[];
}

const FEATURE_KINDS: readonly MapFeatureKind[] = ['coast', 'lake', 'river', 'border'];

export const TERRAINS: readonly Terrain[] = [
  'plain',
  'forest',
  'hill',
  'mountain',
  'alpine',
  'hot-desert',
  'cold-desert',
  'tundra',
  'wetland',
  'water',
];
const CITY_SIZES: readonly CitySize[] = ['small', 'medium', 'major'];

function fail(msg: string): never {
  throw new Error(`invalid .lrmap: ${msg}`);
}

function asRecord(v: unknown, what: string): Record<string, unknown> {
  if (typeof v !== 'object' || v === null) fail(`${what} must be an object`);
  return v as Record<string, unknown>;
}

const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
const count = (v: unknown, max: number): v is number => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= max;

function parseGenerate(raw: unknown): DemandSettings {
  const g = asRecord(raw, 'demand.generate');
  const out: { -readonly [K in keyof DemandSettings]: DemandSettings[K] } = {};
  if (g['size'] !== undefined) {
    if (!count(g['size'], 2000)) fail('demand.generate.size must be a whole number from 1 to 2000');
    out.size = g['size'];
  }
  if (g['offersPerCard'] !== undefined) {
    if (!count(g['offersPerCard'], 6)) fail('demand.generate.offersPerCard must be a whole number from 1 to 6');
    out.offersPerCard = g['offersPerCard'];
  }
  for (const k of ['minPayout', 'maxPayout', 'perMilepost'] as const) {
    if (g[k] === undefined) continue;
    if (!positive(g[k])) fail(`demand.generate.${k} must be a positive number`);
    out[k] = g[k] as number;
  }
  if (out.minPayout !== undefined && out.maxPayout !== undefined && out.minPayout > out.maxPayout) {
    fail('demand.generate.minPayout is above maxPayout');
  }
  return out;
}

/**
 * Check the map's card set against its mileposts: every offer names a city on
 * the map, and a good some city there produces (else it could never be met).
 */
function parseDemand(raw: unknown, mileposts: readonly Milepost[]): BoardDemand {
  const d = asRecord(raw, 'demand');
  const cities = new Set<string>();
  const goods = new Set<string>();
  for (const m of mileposts) {
    if (!m.city) continue;
    cities.add(m.city.name);
    for (const g of m.city.produces) goods.add(g);
  }
  let cards: DemandCard[] | undefined;
  if (d['cards'] !== undefined) {
    if (!Array.isArray(d['cards'])) fail('demand.cards must be an array');
    const ids = new Set<string>();
    cards = (d['cards'] as unknown[]).map((rawCard, i) => {
      const c = asRecord(rawCard, `demand.cards[${i}]`);
      const id = c['id'];
      if (typeof id !== 'string' || id === '') fail(`demand.cards[${i}] needs an id`);
      if (ids.has(id)) fail(`demand.cards has two cards with id "${id}"`);
      ids.add(id);
      const offers = c['offers'];
      if (!Array.isArray(offers) || offers.length === 0) fail(`demand.cards[${i}] needs at least one offer`);
      return {
        id,
        offers: (offers as unknown[]).map((rawOffer, j) => {
          const o = asRecord(rawOffer, `demand.cards[${i}].offers[${j}]`);
          const where = `demand.cards[${i}].offers[${j}]`;
          if (typeof o['city'] !== 'string' || !cities.has(o['city'])) fail(`${where} names no city on this map`);
          if (typeof o['commodity'] !== 'string' || !goods.has(o['commodity'])) {
            fail(`${where} asks for "${String(o['commodity'])}", which no city on this map produces`);
          }
          if (!positive(o['payout'])) fail(`${where} needs a positive payout`);
          return { commodity: o['commodity'], city: o['city'], payout: o['payout'] };
        }),
      };
    });
  }
  const generate = d['generate'] === undefined ? undefined : parseGenerate(d['generate']);
  if (!generate && (!cards || cards.length === 0)) fail('demand needs cards or generate settings');
  return { ...(cards && cards.length > 0 ? { cards } : {}), ...(generate ? { generate } : {}) };
}

function parseTrackLinks(raw: unknown, mileposts: readonly Milepost[]): TrackLink[] {
  if (!Array.isArray(raw)) fail('"trackLinks" must be an array');
  const coords = new Set(mileposts.map((m) => coordKey(m.coord)));
  const seen = new Set<string>();
  const endpoint = (value: unknown, label: string): Coord => {
    const { q, r } = asRecord(value, label);
    if (typeof q !== 'number' || typeof r !== 'number' || !coords.has(coordKey({ q, r }))) {
      fail(`${label} must identify a milepost`);
    }
    return { q, r };
  };
  return raw.map((value, i) => {
    const label = `trackLinks[${i}]`;
    const link = asRecord(value, label);
    const a = endpoint(link['a'], `${label}.a`);
    const b = endpoint(link['b'], `${label}.b`);
    const key = segmentKey(a, b);
    if (!areAdjacent(a, b) || seen.has(key)) fail(`${label} must identify a unique adjacent segment`);
    seen.add(key);
    const water = link['water'];
    const gradeCost = link['gradeCost'];
    if (water !== undefined && water !== 'bridge' && water !== 'blocked') fail(`${label}.water is invalid`);
    if (gradeCost !== undefined && (typeof gradeCost !== 'number' || !Number.isSafeInteger(gradeCost) || gradeCost < 1)) {
      fail(`${label}.gradeCost must be a positive integer`);
    }
    if (water === undefined && gradeCost === undefined) fail(`${label} needs a water restriction or grade cost`);
    return { a, b, ...(water === undefined ? {} : { water }), ...(gradeCost === undefined ? {} : { gradeCost }) };
  });
}

/** A map's place on the globe. A broken one is left out: the map plays without it. */
function parseGeo(raw: unknown): BoardGeo | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const { lat0, lon0, spacingKm, originQ, originR } = raw as Record<string, unknown>;
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  if (!num(lat0) || !num(lon0) || !num(originQ) || !num(originR) || !positive(spacingKm) || Math.abs(lat0) > 90) return undefined;
  return { lat0, lon0, spacingKm, originQ, originR };
}

/** Parse and validate an untrusted JSON value into an engine Board. */
export function parseLrMap(json: unknown): Board {
  const root = asRecord(json, 'document');
  if (root['format'] !== LRMAP_FORMAT) fail('wrong or missing "format"');
  if (typeof root['version'] !== 'number') fail('missing numeric "version"');
  if (typeof root['id'] !== 'string') fail('missing "id"');
  if (typeof root['name'] !== 'string') fail('missing "name"');
  if (!Array.isArray(root['mileposts'])) fail('"mileposts" must be an array');

  const mileposts: Milepost[] = (root['mileposts'] as unknown[]).map((raw, i) => {
    const m = asRecord(raw, `mileposts[${i}]`);
    if (typeof m['q'] !== 'number' || typeof m['r'] !== 'number') fail(`mileposts[${i}] needs numeric q,r`);
    const terrain = m['terrain'];
    if (typeof terrain !== 'string' || !TERRAINS.includes(terrain as Terrain)) {
      fail(`mileposts[${i}] has invalid terrain "${String(terrain)}"`);
    }
    const mp: Milepost = { coord: { q: m['q'], r: m['r'] }, terrain: terrain as Terrain };
    if (m['city'] !== undefined) {
      const c = asRecord(m['city'], `mileposts[${i}].city`);
      if (typeof c['name'] !== 'string') fail(`mileposts[${i}].city needs a name`);
      if (typeof c['size'] !== 'string' || !CITY_SIZES.includes(c['size'] as CitySize)) {
        fail(`mileposts[${i}].city has invalid size`);
      }
      const produces = Array.isArray(c['produces']) ? (c['produces'] as unknown[]).map(String) : [];
      return {
        ...mp,
        city: {
          name: c['name'],
          size: c['size'] as CitySize,
          produces,
          great: c['great'] === true,
        },
      };
    }
    return mp;
  });

  const layout = root['layout'];
  if (layout !== undefined && layout !== 'pointy' && layout !== 'flat') fail('"layout" must be "pointy" or "flat"');

  let features: MapFeature[] | undefined;
  if (root['features'] !== undefined) {
    if (!Array.isArray(root['features'])) fail('"features" must be an array');
    features = (root['features'] as unknown[]).map((raw, i) => {
      const f = asRecord(raw, `features[${i}]`);
      if (!FEATURE_KINDS.includes(f['kind'] as MapFeatureKind)) fail(`features[${i}] has invalid kind`);
      const path = f['path'];
      if (
        !Array.isArray(path) ||
        path.length < 4 ||
        path.length % 2 !== 0 ||
        !path.every((n) => typeof n === 'number' && Number.isFinite(n))
      ) {
        fail(`features[${i}].path must be an even list of at least 4 numbers`);
      }
      return { kind: f['kind'] as MapFeatureKind, path: path as number[] };
    });
  }

  const demand = root['demand'] === undefined ? undefined : parseDemand(root['demand'], mileposts);
  const trackLinks = root['trackLinks'] === undefined ? [] : parseTrackLinks(root['trackLinks'], mileposts);

  const geo = parseGeo(root['geo']);

  return {
    id: root['id'],
    name: root['name'],
    mileposts,
    ...(layout === 'flat' ? { layout } : {}),
    ...(features && features.length > 0 ? { features } : {}),
    ...(trackLinks.length > 0 ? { trackLinks } : {}),
    ...(demand ? { demand } : {}),
    ...(geo ? { geo } : {}),
  };
}

/** Serialize an engine Board back into a .lrmap document. */
export function serializeBoard(
  board: Board,
  meta?: { license?: string; attribution?: string },
): LrMapFile {
  return {
    format: LRMAP_FORMAT,
    version: LRMAP_VERSION,
    id: board.id,
    name: board.name,
    ...(meta?.license ? { license: meta.license } : {}),
    ...(meta?.attribution ? { attribution: meta.attribution } : {}),
    ...(board.layout === 'flat' ? { layout: 'flat' as const } : {}),
    mileposts: board.mileposts.map((m) => ({
      q: m.coord.q,
      r: m.coord.r,
      terrain: m.terrain,
      ...(m.city
        ? { city: { name: m.city.name, size: m.city.size, produces: m.city.produces, great: m.city.great } }
        : {}),
    })),
    ...(board.features && board.features.length > 0
      ? { features: board.features.map((f) => ({ kind: f.kind, path: f.path })) }
      : {}),
    ...(board.trackLinks?.length ? { trackLinks: board.trackLinks } : {}),
    ...(board.demand ? { demand: serializeDemand(board.demand) } : {}),
    ...(board.geo ? { geo: board.geo } : {}),
  };
}

function serializeDemand(d: BoardDemand): LrDemand {
  return {
    ...(d.cards && d.cards.length > 0
      ? {
          cards: d.cards.map((c) => ({
            id: c.id,
            offers: c.offers.map((o) => ({ commodity: o.commodity, city: o.city, payout: o.payout })),
          })),
        }
      : {}),
    ...(d.generate ? { generate: { ...d.generate } } : {}),
  };
}
