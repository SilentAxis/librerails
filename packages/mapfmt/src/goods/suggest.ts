// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { PRODUCING_AREAS, type ProducingArea } from './regions.js';

const EARTH_KM = 6371;
const rad = (deg: number): number => (deg * Math.PI) / 180;

/** Great-circle distance in kilometres. */
export function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export interface AreaMatch {
  readonly area: ProducingArea;
  readonly km: number;
  /** Distance as a share of the area's radius: 0 at its centre, 1 at its edge. */
  readonly depth: number;
}

/**
 * Producing areas around a place, nearest to their own centre first. A place
 * just outside every area (up to half a radius beyond the edge) still gets the
 * nearest one, so a coastal city is not left with nothing.
 */
export function areasAround(
  lat: number,
  lon: number,
  areas: readonly ProducingArea[] = PRODUCING_AREAS,
): AreaMatch[] {
  const all = areas.map((area) => {
    const km = distanceKm(lat, lon, area.lat, area.lon);
    return { area, km, depth: km / area.radiusKm };
  });
  const inside = all.filter((m) => m.depth <= 1).sort((x, y) => x.depth - y.depth);
  if (inside.length > 0) return inside;
  const near = all.filter((m) => m.depth <= 1.5).sort((x, y) => x.depth - y.depth);
  return near.slice(0, 1);
}

/** `first`, then `rest`, without repeats, at most `limit`. */
export function mergeGoods(first: readonly string[], rest: readonly string[], limit: number): string[] {
  const out: string[] = [];
  for (const g of [...first, ...rest]) {
    if (out.length >= limit) break;
    if (!out.includes(g)) out.push(g);
  }
  return out;
}

/**
 * Goods a city at this place could produce, most fitting first: the goods of
 * the areas it lies deepest in come first. At most `limit`, without repeats.
 */
export function suggestGoods(
  lat: number,
  lon: number,
  limit = 3,
  areas: readonly ProducingArea[] = PRODUCING_AREAS,
): string[] {
  const out: string[] = [];
  for (const { area } of areasAround(lat, lon, areas)) {
    for (const g of area.goods) {
      if (out.length >= limit) return out;
      if (!out.includes(g)) out.push(g);
    }
  }
  return out;
}
