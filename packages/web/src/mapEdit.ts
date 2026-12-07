// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * The map editor's model: a `.lrmap` document that keeps its water mileposts
 * (so they can be painted into land), and pure edits on it. `forPlay` strips
 * the water when the map is saved for games.
 */

import type { Board, Coord, Terrain, UnreachableCity } from '@librerails/core';
import { coordKey, neighbors, RULESETS, trackLinkBlocked, unreachableCities } from '@librerails/core';
import {
  forPlay,
  GeoGrid,
  LRMAP_FORMAT,
  LRMAP_VERSION,
  parseLrMap,
  type LrCity,
  type LrDemand,
  type LrMapFile,
  type LrMilepost,
} from '@librerails/mapfmt';

export type EditDoc = LrMapFile;

const keyOf = (m: { q: number; r: number }): string => `${m.q},${m.r}`;

/** The mileposts within `radius` steps of a centre (radius 0: just the centre). */
export function disk(c: Coord, radius: number): Coord[] {
  const out: Coord[] = [];
  for (let dq = -radius; dq <= radius; dq++) {
    for (let dr = Math.max(-radius, -dq - radius); dr <= Math.min(radius, -dq + radius); dr++) {
      out.push({ q: c.q + dq, r: c.r + dr });
    }
  }
  return out;
}

/** Paint terrain over mileposts that exist. Cities stay on land: water never covers one. */
export function paintTerrain(doc: EditDoc, at: readonly Coord[], terrain: Terrain): EditDoc {
  const want = new Set(at.map(coordKey));
  let changed = false;
  const mileposts = doc.mileposts.map((m) => {
    if (!want.has(keyOf(m)) || m.terrain === terrain) return m;
    if (terrain === 'water' && m.city) return m;
    changed = true;
    return { ...m, terrain };
  });
  return changed ? { ...doc, mileposts } : doc;
}

export function milepostOf(doc: EditDoc, c: Coord): LrMilepost | undefined {
  return doc.mileposts.find((m) => m.q === c.q && m.r === c.r);
}

/** Rename a city in the written cards too. */
function renameInCards(demand: LrDemand | undefined, from: string, to: string): LrDemand | undefined {
  if (!demand?.cards || from === to) return demand;
  return {
    ...demand,
    cards: demand.cards.map((card) => ({
      ...card,
      offers: card.offers.map((o) => (o.city === from ? { ...o, city: to } : o)),
    })),
  };
}

/**
 * Put a city on a milepost, change it, or (with `null`) take it away. A city
 * on water turns the milepost into plain land. Renaming carries over to the
 * written cards; a removed city's offers are left for `checkMap` to report.
 */
export function setCity(doc: EditDoc, at: Coord, city: LrCity | null): EditDoc {
  let before: LrCity | undefined;
  const mileposts = doc.mileposts.map((m) => {
    if (m.q !== at.q || m.r !== at.r) return m;
    before = m.city;
    if (!city) {
      const { city: _gone, ...rest } = m;
      return rest;
    }
    return { ...m, terrain: m.terrain === 'water' ? ('plain' as const) : m.terrain, city };
  });
  const demand = before && city ? renameInCards(doc.demand, before.name, city.name) : doc.demand;
  return { ...doc, mileposts, ...(demand ? { demand } : {}) };
}

/** A name no city on the map has yet. */
export function newCityName(doc: EditDoc): string {
  const names = new Set(doc.mileposts.flatMap((m) => (m.city ? [m.city.name] : [])));
  for (let i = 1; ; i++) if (!names.has(`New city ${i}`)) return `New city ${i}`;
}

/** Where a milepost lies on the globe, for maps made from a real region. */
export function placeOf(doc: EditDoc, c: Coord): { lat: number; lon: number } | null {
  return doc.geo ? new GeoGrid(doc.geo).toLatLon(c.q, c.r) : null;
}

/** An empty sea of `cols` × `rows` mileposts (pointy hexes), to paint a map from scratch. */
export function blankMap(cols: number, rows: number, name: string, id: string): EditDoc {
  const mileposts: LrMilepost[] = [];
  for (let r = 0; r < rows; r++) {
    const shift = Math.floor(r / 2);
    for (let i = 0; i < cols; i++) mileposts.push({ q: i - shift, r, terrain: 'water' });
  }
  return { format: LRMAP_FORMAT, version: LRMAP_VERSION, id, name, license: 'CC-BY-SA-4.0', mileposts };
}

/**
 * Fill a map's bounding rectangle with water mileposts where it has none, so
 * a saved map (which leaves water out) can be painted again. Pointy hexes.
 */
export function fillGrid(doc: EditDoc): EditDoc {
  if (doc.layout === 'flat' || doc.mileposts.length === 0) return doc;
  const have = new Set(doc.mileposts.map(keyOf));
  let minR = Infinity;
  let maxR = -Infinity;
  let minX = Infinity;
  let maxX = -Infinity;
  for (const m of doc.mileposts) {
    minR = Math.min(minR, m.r);
    maxR = Math.max(maxR, m.r);
    // Twice the horizontal position, to stay in whole numbers: 2q + r.
    minX = Math.min(minX, 2 * m.q + m.r);
    maxX = Math.max(maxX, 2 * m.q + m.r);
  }
  const added: LrMilepost[] = [];
  for (let r = minR; r <= maxR; r++) {
    for (let q = Math.ceil((minX - r) / 2); 2 * q + r <= maxX; q++) {
      if (!have.has(`${q},${r}`)) added.push({ q, r, terrain: 'water' });
    }
  }
  if (added.length === 0) return doc;
  return { ...doc, mileposts: [...doc.mileposts, ...added].sort((a, b) => a.r - b.r || a.q - b.q) };
}

/** The board to draw while editing: water kept, card set left out (it may be mid-edit). */
export function viewBoard(doc: EditDoc): Board {
  const { demand: _cards, ...rest } = doc;
  return parseLrMap(rest);
}

/** The goods made somewhere on the map, sorted. */
export function goodsOnMap(doc: EditDoc): string[] {
  return [...new Set(doc.mileposts.flatMap((m) => m.city?.produces ?? []))].sort();
}

export function citiesOnMap(doc: EditDoc): string[] {
  return [...new Set(doc.mileposts.flatMap((m) => (m.city ? [m.city.name] : [])))].sort();
}

/** Drop written offers that name a city or good no longer on the map, and cards left empty. */
export function dropBrokenOffers(doc: EditDoc): EditDoc {
  if (!doc.demand?.cards) return doc;
  const cities = new Set(citiesOnMap(doc));
  const goods = new Set(goodsOnMap(doc));
  const cards = doc.demand.cards
    .map((c) => ({ ...c, offers: c.offers.filter((o) => cities.has(o.city) && goods.has(o.commodity)) }))
    .filter((c) => c.offers.length > 0);
  const { cards: _old, ...rest } = doc.demand;
  const demand: LrDemand | undefined =
    cards.length > 0 ? { ...rest, cards } : rest.generate ? { generate: rest.generate } : undefined;
  const { demand: _d, ...base } = doc;
  return demand ? { ...base, demand } : base;
}

/** The most great cities any of the rules asks a winner to connect. */
const WIN_GREAT_CITIES = Math.max(...RULESETS.map((r) => r.greatCitiesToWin));

export interface MapCheck {
  /** Problems that stop the map from being played. */
  readonly errors: string[];
  readonly warnings: string[];
  /** Cities no track can reach under some rules; `severity: 'error'` ones the deck asks for. */
  readonly unreachable: UnreachableCity[];
}

/**
 * Cities track can never reach under any of the published rules, each once
 * (the first rules that find it give the reason).
 */
export function unreachableOnMap(board: Board): UnreachableCity[] {
  const seen = new Map<string, UnreachableCity>();
  for (const rules of RULESETS) {
    for (const u of unreachableCities(board, rules)) {
      const k = coordKey(u.coord);
      if (!seen.has(k)) seen.set(k, u);
    }
  }
  return [...seen.values()];
}

/** "A", "A and B", "A, B and C". */
function listNames(names: readonly string[]): string {
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** The error that stops a map from being saved or downloaded: deck cities track cannot reach. */
export function unreachableError(unreachable: readonly UnreachableCity[]): string | null {
  const bad = unreachable.filter((u) => u.severity === 'error');
  if (bad.length === 0) return null;
  const why = [...new Set(bad.map((u) => u.reason))];
  return (
    `the deck asks for deliveries to ${listNames(bad.map((u) => u.name))}, but no track can reach ` +
    `${bad.length === 1 ? 'it' : 'them'} (${why.join('; ')})`
  );
}

/** Can this map be played, and is anything odd about it? */
export function checkMap(doc: EditDoc): MapCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  const play = forPlay(doc);
  let board: Board | null = null;
  try {
    board = parseLrMap(play);
  } catch (e) {
    errors.push(String((e as Error).message).replace(/^invalid \.lrmap: /, ''));
  }
  const cityPosts = doc.mileposts.filter((m) => m.city);
  if (cityPosts.length < 2) errors.push('a map needs at least two cities');
  if (goodsOnMap(doc).length === 0) errors.push('no city produces anything yet');
  if (!cityPosts.some((m) => m.city!.size === 'major')) warnings.push('there is no major city to build from');
  const bare = cityPosts.filter((m) => (m.city!.produces ?? []).length === 0).length;
  if (bare > 0) warnings.push(`${bare} cit${bare === 1 ? 'y produces' : 'ies produce'} nothing`);
  const names = cityPosts.map((m) => m.city!.name);
  const twice = [...new Set(names.filter((n, i) => names.indexOf(n) !== i))];
  if (twice.length > 0) warnings.push(`more than one milepost is called ${twice.join(', ')}`);

  // Every city the deck can name must be one track can reach.
  const unreachable = board ? unreachableOnMap(board) : [];
  const cut = unreachableError(unreachable);
  if (cut) errors.push(cut);
  const quiet = unreachable.filter((u) => u.severity === 'warning');
  if (quiet.length > 0) {
    warnings.push(`no track can reach ${listNames(quiet.map((u) => u.name))} (no deliveries are asked for there)`);
  }

  // Cities cut off over land: there are no ferries.
  if (board && cityPosts.length > 1) {
    const land = new Set(board.mileposts.map((m) => coordKey(m.coord)));
    const comp = new Map<string, number>();
    let id = 0;
    for (const m of board.mileposts) {
      const k = coordKey(m.coord);
      if (comp.has(k)) continue;
      const stack = [m.coord];
      comp.set(k, id);
      while (stack.length > 0) {
        const from = stack.pop()!;
        for (const n of neighbors(from)) {
          const nk = coordKey(n);
          if (land.has(nk) && !comp.has(nk) && !trackLinkBlocked(board, from, n)) {
            comp.set(nk, id);
            stack.push(n);
          }
        }
      }
      id++;
    }
    const sizes = new Map<number, number>();
    const great = new Map<number, number>();
    for (const m of cityPosts) {
      const c = comp.get(`${m.q},${m.r}`)!;
      sizes.set(c, (sizes.get(c) ?? 0) + 1);
      if (m.city!.great) great.set(c, (great.get(c) ?? 0) + 1);
    }
    // A win links great cities by track (all of them, when there are few).
    const greatTotal = [...great.values()].reduce((a, b) => a + b, 0);
    const joinable = Math.max(0, ...great.values());
    const needed = Math.min(WIN_GREAT_CITIES, greatTotal);
    if (joinable < needed) {
      errors.push(
        `a win needs ${needed} great cities joined by track, but at most ${joinable} share one landmass`,
      );
    }
    if (sizes.size > 1) {
      const most = Math.max(...sizes.values());
      const cut = cityPosts.length - most;
      warnings.push(`${cut} cit${cut === 1 ? 'y is' : 'ies are'} on land not joined to the rest (no ferries yet)`);
    }
  }
  return { errors, warnings, unreachable };
}

/** A file name and id from a map's name. */
export function slug(name: string): string {
  return (
    name
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48) || 'map'
  );
}

/** Read a `.lrmap` file for editing: check it, and fill the water back in. */
export function openMapFile(text: string): EditDoc {
  const json: unknown = JSON.parse(text);
  parseLrMap(json); // throws with a reason when it is not a map
  return fillGrid(json as EditDoc);
}
