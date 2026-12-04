// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * Elevation from "terrarium" tiles: web-mercator PNG tiles where each pixel's
 * colour encodes metres above sea level, `(R * 256 + G + B / 256) - 32768`.
 * The open Terrain Tiles on AWS serve them. Fetching is left to the caller
 * (a browser decodes the PNGs); this module picks the tiles and reads them.
 */

import type { GeoBox } from './geodata.js';

export const TERRARIUM_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
export const TILE = 256;

/** Metres at a place, or undefined where there is no data. */
export type ElevationSampler = (lat: number, lon: number) => number | undefined;

/** RGBA pixels of one 256×256 tile, or null when it could not be had. */
export type TileFetcher = (z: number, x: number, y: number) => Promise<Uint8ClampedArray | null>;

const MAX_LAT = 85.05;

/** Fractional tile coordinates of a place at zoom `z`. */
export function tileXY(lat: number, lon: number, z: number): { x: number; y: number } {
  const n = 2 ** z;
  const phi = (Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) * Math.PI) / 180;
  return {
    x: ((lon + 180) / 360) * n,
    y: ((1 - Math.log(Math.tan(phi) + 1 / Math.cos(phi)) / Math.PI) / 2) * n,
  };
}

/** The tiles at zoom `z` covering a box. */
export function tilesFor(box: GeoBox, z: number): { x: number; y: number }[] {
  const a = tileXY(box.north, box.west, z);
  const b = tileXY(box.south, box.east, z);
  const n = 2 ** z;
  const out: { x: number; y: number }[] = [];
  for (let y = Math.max(0, Math.floor(a.y)); y <= Math.min(n - 1, Math.floor(b.y)); y++) {
    for (let x = Math.max(0, Math.floor(a.x)); x <= Math.min(n - 1, Math.floor(b.x)); x++) out.push({ x, y });
  }
  return out;
}

/**
 * A zoom whose pixels are about an eighth of a milepost apart, fine enough to
 * see the relief inside one, lowered until at most `maxTiles` tiles are needed.
 */
export function zoomFor(box: GeoBox, spacingKm: number, maxTiles = 48): number {
  const lat = Math.min(80, Math.abs((box.north + box.south) / 2));
  const wantKm = spacingKm / 8;
  let z = Math.ceil(Math.log2((40075 * Math.cos((lat * Math.PI) / 180)) / (TILE * wantKm)));
  z = Math.max(1, Math.min(11, z));
  while (z > 1 && tilesFor(box, z).length > maxTiles) z--;
  return z;
}

export const decodeTerrarium = (r: number, g: number, b: number): number => r * 256 + g + b / 256 - 32768;

/** Fetch the tiles covering `box` and return a sampler over them. */
export async function loadElevation(
  box: GeoBox,
  spacingKm: number,
  fetchTile: TileFetcher,
  maxTiles = 48,
): Promise<{ sample: ElevationSampler; zoom: number; tiles: number; missing: number }> {
  const z = zoomFor(box, spacingKm, maxTiles);
  const wanted = tilesFor(box, z);
  const tiles = new Map<string, Uint8ClampedArray>();
  const got = await Promise.all(wanted.map(async (t) => ({ t, px: await fetchTile(z, t.x, t.y).catch(() => null) })));
  let missing = 0;
  for (const { t, px } of got) {
    if (px && px.length >= TILE * TILE * 4) tiles.set(`${t.x},${t.y}`, px);
    else missing++;
  }
  const sample: ElevationSampler = (lat, lon) => {
    const p = tileXY(lat, lon, z);
    const tx = Math.floor(p.x);
    const ty = Math.floor(p.y);
    const px = tiles.get(`${tx},${ty}`);
    if (!px) return undefined;
    const ix = Math.min(TILE - 1, Math.floor((p.x - tx) * TILE));
    const iy = Math.min(TILE - 1, Math.floor((p.y - ty) * TILE));
    const o = (iy * TILE + ix) * 4;
    return decodeTerrarium(px[o]!, px[o + 1]!, px[o + 2]!);
  };
  return { sample, zoom: z, tiles: tiles.size, missing };
}
