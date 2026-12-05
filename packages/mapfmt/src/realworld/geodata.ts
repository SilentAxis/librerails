// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * World geography for building real-world maps: Natural Earth data (public
 * domain), packed by `scripts/pack-natural-earth.py` into one JSON file. All
 * coordinates are integers: degrees times `scale`, as flat `lon, lat, …` lists.
 */
export interface GeoData {
  readonly source?: string;
  readonly scale: number;
  /** Land polygons: each a list of rings (outer ring, then holes). */
  readonly land: readonly (readonly (readonly number[])[])[];
  readonly lakes: readonly (readonly (readonly number[])[])[];
  readonly lakeDetail?: GeoData['lakes'];
  readonly rivers: readonly (readonly number[])[];
  /**
   * More rivers, from a second file: each line with its Natural Earth scale
   * rank (0 for the biggest rivers, up to 12 for the smallest).
   */
  readonly riverDetail?: RiverDetail;
  /** Borders between countries, and between states or provinces. */
  readonly borders: readonly (readonly number[])[];
  readonly states: readonly (readonly number[])[];
  /**
   * `[name, lat, lon, population, country, state, goods?]`, most populous
   * first; goods (if any) are what the place's Wikipedia article says it
   * produces, most named first.
   */
  readonly places: readonly (readonly [string, number, number, number, string, string, (readonly string[])?])[];
}

export interface RiverDetail {
  readonly rivers: readonly (readonly number[])[];
  /** `ranks[i]` is the scale rank of `rivers[i]`. */
  readonly ranks: readonly number[];
}

/** A latitude/longitude box, in degrees. `west < east` (no crossing of the 180° line). */
export interface GeoBox {
  readonly south: number;
  readonly west: number;
  readonly north: number;
  readonly east: number;
}

export interface Place {
  readonly name: string;
  readonly lat: number;
  readonly lon: number;
  readonly population: number;
  readonly country: string;
  readonly state: string;
  /** What it produces, from its Wikipedia article; empty if unknown. */
  readonly goods: readonly string[];
}

export function placesIn(geo: GeoData, box: GeoBox): Place[] {
  const out: Place[] = [];
  for (const [name, lat, lon, population, country, state, goods] of geo.places) {
    if (lat >= box.south && lat <= box.north && lon >= box.west && lon <= box.east) {
      out.push({ name, lat, lon, population, country, state, goods: goods ?? [] });
    }
  }
  return out;
}

/**
 * The goods of the nearest place with known goods within `maxKm` (most named
 * first), for suggesting what a city there makes; empty if there is none.
 */
export function goodsNear(geo: GeoData, lat: number, lon: number, maxKm = 30): readonly string[] {
  const dLat = maxKm / 111;
  const dLon = maxKm / (111 * Math.max(0.1, Math.cos((lat * Math.PI) / 180)));
  let best: readonly string[] = [];
  let bestKm = Infinity;
  for (const [, la, lo, , , , goods] of geo.places) {
    if (!goods || goods.length === 0 || Math.abs(la - lat) > dLat || Math.abs(lo - lon) > dLon) continue;
    const km = Math.hypot((la - lat) * 111, (lo - lon) * 111 * Math.cos((lat * Math.PI) / 180));
    if (km <= maxKm && km < bestKm) {
      best = goods;
      bestKm = km;
    }
  }
  return best;
}

/** A ring with its bounding box, in packed units, for quick rejection. */
interface Ring {
  readonly pts: readonly number[];
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

function toRing(pts: readonly number[]): Ring {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i + 1 < pts.length; i += 2) {
    minX = Math.min(minX, pts[i]!);
    maxX = Math.max(maxX, pts[i]!);
    minY = Math.min(minY, pts[i + 1]!);
    maxY = Math.max(maxY, pts[i + 1]!);
  }
  return { pts, minX, minY, maxX, maxY };
}

function insideRing(r: Ring, x: number, y: number): boolean {
  if (x < r.minX || x > r.maxX || y < r.minY || y > r.maxY) return false;
  const p = r.pts;
  let inside = false;
  const n = p.length;
  for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
    const xi = p[i]!;
    const yi = p[i + 1]!;
    const xj = p[j]!;
    const yj = p[j + 1]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Point-in-polygon tests against a set of polygons (even-odd, so holes work). */
export class PolygonSet {
  private readonly polys: { box: Ring; rings: Ring[] }[];
  constructor(
    polys: readonly (readonly (readonly number[])[])[],
    private readonly scale: number,
    within?: GeoBox,
  ) {
    const all = polys.map((rings) => {
      const rs = rings.map(toRing);
      return { box: rs[0]!, rings: rs };
    });
    if (!within) {
      this.polys = all;
      return;
    }
    const s = scale;
    this.polys = all.filter(
      (p) =>
        p.box.maxX >= within.west * s &&
        p.box.minX <= within.east * s &&
        p.box.maxY >= within.south * s &&
        p.box.minY <= within.north * s,
    );
  }
  contains(lat: number, lon: number): boolean {
    const x = lon * this.scale;
    const y = lat * this.scale;
    for (const p of this.polys) {
      const b = p.box;
      if (x < b.minX || x > b.maxX || y < b.minY || y > b.maxY) continue;
      let inside = false;
      for (const r of p.rings) if (insideRing(r, x, y)) inside = !inside;
      if (inside) return true;
    }
    return false;
  }
}
