// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * Where the world's deserts and tundra lie, roughly: our own table, drawn
 * from general geography. Deserts are a handful of circles each; tundra is
 * the land poleward of the Arctic tree line, given as a latitude every few
 * degrees of longitude. Coarse on purpose: the editor is there to refine it.
 */

import type { Terrain } from '@librerails/core';
import { distanceKm } from '../goods/suggest.js';

export type ClimateTerrain = Extract<Terrain, 'hot-desert' | 'cold-desert' | 'tundra'>;

export interface DesertArea {
  readonly name: string;
  readonly lat: number;
  readonly lon: number;
  readonly radiusKm: number;
  readonly kind: 'hot-desert' | 'cold-desert';
}

const hot = (name: string, lat: number, lon: number, radiusKm: number): DesertArea => ({
  name,
  lat,
  lon,
  radiusKm,
  kind: 'hot-desert',
});
const cold = (name: string, lat: number, lon: number, radiusKm: number): DesertArea => ({
  name,
  lat,
  lon,
  radiusKm,
  kind: 'cold-desert',
});

export const DESERT_AREAS: readonly DesertArea[] = [
  // Sahara: a northern and a southern row, from the Atlantic to the Red Sea.
  ...[-10, -3, 4, 11, 18, 25, 31].map((lon) => hot('Sahara', 26, lon, 550)),
  ...[-12, -4, 4, 12, 20, 27].map((lon) => hot('Sahara', 19.5, lon, 500)),
  hot('Sahara', 21, 32, 450),
  hot('Western Sahara', 24, -15, 350),
  hot('Sirte Desert', 30, 16, 300),
  hot('Danakil', 12.5, 41.5, 200),
  // Arabia, the Levant, Iran and the Thar.
  hot('Arabian Desert', 24, 45, 600),
  hot('Rub al Khali', 20, 50, 500),
  hot('Arabian Desert', 29, 46, 250),
  hot('Arabian Desert', 23.5, 54, 250),
  hot('Arabian Desert', 22, 41, 250),
  hot('Syrian Desert', 32, 39.5, 250),
  hot('Dasht-e Lut', 30.5, 58.5, 250),
  cold('Dasht-e Kavir', 34.5, 54, 250),
  hot('Thar', 27, 71.5, 280),
  // Southern Africa.
  hot('Kalahari', -23.5, 21.5, 380),
  hot('Namib', -24, 15, 200),
  hot('Namib', -19, 13, 180),
  // Australia.
  hot('Great Sandy Desert', -20, 123, 450),
  hot('Gibson Desert', -24, 125, 400),
  hot('Great Victoria Desert', -29, 129, 450),
  hot('Tanami', -20, 130, 350),
  hot('Simpson Desert', -25, 137, 350),
  hot('Sturt Stony Desert', -28, 140, 250),
  hot('Nullarbor', -31, 128, 300),
  // The Americas.
  hot('Sonoran Desert', 32, -113, 300),
  hot('Sonoran Desert', 28.8, -111.3, 250),
  hot('Vizcaíno Desert', 27.8, -113.5, 220),
  hot('Mojave', 35, -116, 200),
  hot('Chihuahuan Desert', 29, -105, 350),
  hot('Atacama', -24, -69.5, 350),
  cold('Great Basin', 40, -117, 400),
  cold('Patagonian Desert', -44, -68, 350),
  cold('Patagonian Desert', -48.5, -69.5, 250),
  // Central and East Asia.
  cold('Karakum', 39, 59.5, 330),
  cold('Kyzylkum', 42, 64, 300),
  cold('Betpak-Dala', 45, 70, 250),
  cold('Taklamakan', 39, 83, 450),
  cold('Dzungarian Basin', 45.8, 85.5, 220),
  cold('Gobi', 43, 105, 500),
  cold('Gobi', 42, 97, 350),
  cold('Alxa', 40, 103, 300),
];

/**
 * The Arctic tree line: [longitude, latitude] pairs, west to east. North of
 * it, land is tundra. It dips far south around Hudson Bay and Labrador and
 * reaches far north in Scandinavia, warmed by the Atlantic.
 */
export const TREE_LINE: readonly (readonly [number, number])[] = [
  [-180, 64],
  [-165, 61],
  [-155, 68],
  [-140, 69],
  [-125, 68.5],
  [-110, 64],
  [-100, 61],
  [-94, 58.5],
  [-85, 55],
  [-78, 58],
  [-70, 58],
  [-62, 57.5],
  [-50, 59],
  [-30, 59],
  [-20, 64.5],
  [-10, 70],
  [5, 70],
  [20, 70.3],
  [25, 70.5],
  [30, 69],
  [40, 67],
  [50, 67],
  [60, 66.5],
  [70, 67],
  [85, 69.5],
  [100, 71],
  [115, 71.5],
  [130, 71],
  [145, 70],
  [160, 68.5],
  [170, 65],
  [180, 64],
];

/** South of this, land is tundra (sub-Antarctic islands and Antarctica). */
const SOUTHERN_TUNDRA = -56;

/** The tree line's latitude at a longitude. */
export function treeLineAt(lon: number): number {
  const pts = TREE_LINE;
  for (let i = 1; i < pts.length; i++) {
    const [x1, y1] = pts[i]!;
    if (lon <= x1) {
      const [x0, y0] = pts[i - 1]!;
      return y0 + ((y1 - y0) * (lon - x0)) / (x1 - x0);
    }
  }
  return pts[pts.length - 1]![1];
}

/** Desert or tundra at a place, or null for anywhere else. */
export function climateAt(lat: number, lon: number, areas: readonly DesertArea[] = DESERT_AREAS): ClimateTerrain | null {
  if (lat >= treeLineAt(lon) || lat <= SOUTHERN_TUNDRA) return 'tundra';
  if (Math.abs(lat) > 55) return null;
  let best: DesertArea | null = null;
  let bestDepth = 1;
  for (const a of areas) {
    // A cheap box test first: a degree of latitude is about 111 km.
    if (Math.abs(lat - a.lat) * 111 > a.radiusKm) continue;
    const depth = distanceKm(lat, lon, a.lat, a.lon) / a.radiusKm;
    if (depth <= bestDepth) {
      best = a;
      bestDepth = depth;
    }
  }
  return best?.kind ?? null;
}
