// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * Countries and states or provinces (Natural Earth outlines, packed by
 * `scripts/pack-natural-earth.py` into `regions.json`), to cut a real-region
 * map to: pick Michigan and only Michigan's land gets mileposts.
 */

import { PolygonSet, type GeoBox } from './geodata.js';

type Polys = readonly (readonly (readonly number[])[])[];

/** The packed file: `[name, country code, polygons]` and `[name, country code, kind, polygons]`. */
export interface RegionData {
  readonly source?: string;
  readonly scale: number;
  readonly countries: readonly (readonly [string, string, Polys])[];
  readonly states: readonly (readonly [string, string, string, Polys])[];
}

export type RegionLevel = 'country' | 'state';

export interface Region {
  /** Unique within its level, e.g. `USA` or `USA/Michigan`. */
  readonly id: string;
  readonly level: RegionLevel;
  readonly name: string;
  /** The country's three-letter code. */
  readonly country: string;
  /** What a state is called there ("State", "Province", "Region"…); empty for countries. */
  readonly kind: string;
  /** Packed polygons: degrees times `scale`, flat `lon, lat, …` rings. */
  readonly polys: Polys;
  readonly scale: number;
}

export interface Regions {
  readonly countries: readonly Region[];
  readonly states: readonly Region[];
  /** Country names by code, to label states. */
  readonly countryName: ReadonlyMap<string, string>;
}

export function readRegions(data: RegionData): Regions {
  const scale = data.scale;
  const countries = data.countries.map(
    ([name, code, polys]): Region => ({ id: code, level: 'country', name, country: code, kind: '', polys, scale }),
  );
  const seen = new Set<string>();
  const states = data.states.map(([name, code, kind, polys]): Region => {
    let id = `${code}/${name}`;
    for (let n = 2; seen.has(id); n++) id = `${code}/${name} ${n}`;
    seen.add(id);
    return { id, level: 'state', name, country: code, kind, polys, scale };
  });
  return { countries, states, countryName: new Map(countries.map((c) => [c.country, c.name])) };
}

/** A polygon's bounding box, in degrees. */
function boxOf(rings: readonly (readonly number[])[], scale: number): GeoBox {
  let west = Infinity;
  let east = -Infinity;
  let south = Infinity;
  let north = -Infinity;
  for (const r of rings.slice(0, 1)) {
    for (let i = 0; i + 1 < r.length; i += 2) {
      west = Math.min(west, r[i]! / scale);
      east = Math.max(east, r[i]! / scale);
      south = Math.min(south, r[i + 1]! / scale);
      north = Math.max(north, r[i + 1]! / scale);
    }
  }
  return { west, east, south, north };
}

const boxCache = new WeakMap<Region, GeoBox[]>();
function partBoxes(r: Region): GeoBox[] {
  let b = boxCache.get(r);
  if (!b) {
    b = r.polys.map((p) => boxOf(p, r.scale));
    boxCache.set(r, b);
  }
  return b;
}

const setCache = new WeakMap<Region, PolygonSet>();
function setOf(r: Region): PolygonSet {
  let s = setCache.get(r);
  if (!s) {
    s = new PolygonSet(r.polys, r.scale);
    setCache.set(r, s);
  }
  return s;
}

const inBox = (b: GeoBox, lat: number, lon: number) =>
  lat >= b.south && lat <= b.north && lon >= b.west && lon <= b.east;

/** The region of a list that a place is in, if any. */
export function regionAt(list: readonly Region[], lat: number, lon: number): Region | null {
  for (const r of list) {
    if (!partBoxes(r).some((b) => inBox(b, lat, lon))) continue;
    if (setOf(r).contains(lat, lon)) return r;
  }
  return null;
}

const near = (a: GeoBox, b: GeoBox, gap: number) =>
  a.west - gap <= b.east && b.west - gap <= a.east && a.south - gap <= b.north && b.south - gap <= a.north;

/**
 * The parts of a region that belong together around a place: the part there,
 * and every part within `gapDeg` of those already taken (Michigan's two
 * peninsulas, Japan's islands), but not far-off ones (Alaska, French Guiana).
 * Without a place, around its biggest part.
 */
export function regionParts(r: Region, at?: { lat: number; lon: number }, gapDeg = 4): number[] {
  const boxes = partBoxes(r);
  if (boxes.length === 0) return [];
  const area = (b: GeoBox) => (b.east - b.west) * (b.north - b.south);
  let start = boxes.reduce((best, b, i) => (area(b) > area(boxes[best]!) ? i : best), 0);
  if (at) {
    const set = (i: number) => new PolygonSet([r.polys[i]!], r.scale);
    const hit = boxes.findIndex((b, i) => inBox(b, at.lat, at.lon) && set(i).contains(at.lat, at.lon));
    if (hit >= 0) start = hit;
  }
  const taken = new Set([start]);
  for (let grew = true; grew; ) {
    grew = false;
    boxes.forEach((b, i) => {
      if (!taken.has(i) && [...taken].some((t) => near(boxes[t]!, b, gapDeg))) {
        taken.add(i);
        grew = true;
      }
    });
  }
  return [...taken].sort((a, b) => a - b);
}

/** A part of a picked region: which region, and which of its polygons. */
export interface RegionPick {
  readonly region: Region;
  readonly parts: readonly number[];
}

/** The box around picked regions, a little bigger so their edges are not cut. */
export function boxAround(picks: readonly RegionPick[], padDeg = 0.3): GeoBox | null {
  let west = Infinity;
  let east = -Infinity;
  let south = Infinity;
  let north = -Infinity;
  for (const p of picks) {
    const boxes = partBoxes(p.region);
    for (const i of p.parts) {
      const b = boxes[i];
      if (!b) continue;
      west = Math.min(west, b.west);
      east = Math.max(east, b.east);
      south = Math.min(south, b.south);
      north = Math.max(north, b.north);
    }
  }
  if (!Number.isFinite(west)) return null;
  const r = (v: number) => Math.round(v * 100) / 100;
  return {
    west: r(Math.max(-180, west - padDeg)),
    east: r(Math.min(180, east + padDeg)),
    south: r(Math.max(-85, south - padDeg)),
    north: r(Math.min(85, north + padDeg)),
  };
}

/** The picked polygons, all at one scale, for the map generator's `within`. */
export function picksToPolys(picks: readonly RegionPick[]): { scale: number; polys: Polys } | null {
  if (picks.length === 0) return null;
  const scale = picks[0]!.region.scale;
  const polys = picks.flatMap((p) => p.parts.flatMap((i) => (p.region.polys[i] ? [p.region.polys[i]!] : [])));
  return { scale, polys };
}

/** Regions of a list with a part in a box, except some. */
export function regionsNear(list: readonly Region[], box: GeoBox, except: ReadonlySet<string>): Region[] {
  return list.filter((r) => !except.has(r.id) && partBoxes(r).some((b) => near(b, box, 0)));
}
