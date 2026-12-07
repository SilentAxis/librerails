// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * Build a board of a real region: a hex grid laid over an equal-area
 * projection, land and water from coastlines and lakes, terrain from
 * elevation, cities from populated places (with goods from their Wikipedia
 * articles and the regional table), and coastlines, lake shores, rivers and borders as map lines.
 */

import { coordKey, neighbors, segmentKey, type CitySize, type Coord, type Terrain, type TrackLink } from '@librerails/core';
import { LRMAP_FORMAT, LRMAP_VERSION, type LrFeature, type LrGeo, type LrMapFile, type LrMilepost } from '../lrmap.js';
import { mergeGoods, suggestGoods } from '../goods/suggest.js';
import { PolygonSet, placesIn, type GeoBox, type GeoData, type Place } from './geodata.js';
import { climateAt, type ClimateTerrain } from './climate.js';
import type { ElevationSampler } from './elevation.js';
import { azimuthalEqualArea, type Projection } from './projection.js';
import { geographicLink, HUDSON_LOWLANDS, LOWLANDS_SCALE, LOWLANDS_SOURCE } from './trackGeography.js';

const SQRT3 = Math.sqrt(3);
const ROW = SQRT3 / 2;

export const MAX_GRID_POINTS = 12000;

export interface CityCounts {
  readonly major: number;
  readonly medium: number;
  readonly small: number;
}

export interface RealMapOptions {
  readonly id: string;
  readonly name: string;
  readonly box: GeoBox;
  /** Kilometres between neighbouring mileposts. */
  readonly spacingKm: number;
  /** How many cities of each size; default from the amount of land. */
  readonly cities?: CityCounts;
  /** Metres above sea level; without it all land is plain. */
  readonly elevation?: ElevationSampler;
  /** Draw state and province borders too (default true). */
  readonly stateBorders?: boolean;
  /** Turn flat land in deserts and past the tree line into desert and tundra (default true). */
  readonly climate?: boolean;
  /**
   * How hills and mountains are judged: `'real'` (the default) by world
   * standards, so gentle country is plain; `'local'` against the rest of the
   * region too, so its own hilliest ground shows (never fewer hills than real).
   */
  readonly relief?: Relief;
  /**
   * Draw rivers up to this Natural Earth scale rank from `geo.riverDetail`
   * (0 the biggest rivers, 12 the smallest); without it, or without detailed
   * rivers, the plain `geo.rivers` are drawn.
   */
  readonly riverRank?: number;
  /**
   * Cut the map to these outlines (picked countries or states): land outside
   * them gets no mileposts and no cities. Water is kept, so the sea and lakes
   * around stay paintable in the editor.
   */
  readonly within?: Outlines;
  /**
   * The neighbouring outlines that were not picked: a coastal milepost just
   * off a picked outline is kept unless it is in one of these.
   */
  readonly without?: Outlines;
}

/** Packed polygons at a scale, as in `GeoData`. */
export interface Outlines {
  readonly scale: number;
  readonly polys: readonly (readonly (readonly number[])[])[];
}

export type Relief = 'real' | 'local';

export interface RealMapResult {
  /** The map, with water mileposts kept so the editor can paint them; `forPlay` strips them. */
  readonly map: LrMapFile;
  readonly stats: { readonly land: number; readonly water: number; readonly cities: CityCounts };
  readonly warnings: readonly string[];
}

/* ---------------- the grid ---------------- */

/** Grid geometry for a map: axial coordinates ↔ kilometres ↔ the globe. */
export class GeoGrid {
  readonly proj: Projection;
  constructor(readonly geo: LrGeo) {
    this.proj = azimuthalEqualArea(geo.lat0, geo.lon0);
  }
  /** Kilometres east and north of the centre. */
  toKm(q: number, r: number): { x: number; y: number } {
    const s = this.geo.spacingKm;
    const rr = r - this.geo.originR;
    return { x: s * (q - this.geo.originQ + rr / 2), y: -s * ROW * rr };
  }
  /** Fractional axial coordinate of a point in kilometres. */
  fromKm(x: number, y: number): { q: number; r: number } {
    const s = this.geo.spacingKm;
    const rr = -y / (s * ROW);
    return { q: x / s - rr / 2 + this.geo.originQ, r: rr + this.geo.originR };
  }
  toLatLon(q: number, r: number): { lat: number; lon: number } {
    const k = this.toKm(q, r);
    return this.proj.inverse(k.x, k.y);
  }
  fromLatLon(lat: number, lon: number): { q: number; r: number } {
    const k = this.proj.forward(lat, lon);
    return this.fromKm(k.x, k.y);
  }
}

/** The projected rectangle (km) that holds a box, found by walking its edges. */
function projectedBounds(proj: Projection, box: GeoBox) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const steps = 32;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const lat = box.south + (box.north - box.south) * t;
    const lon = box.west + (box.east - box.west) * t;
    for (const [la, lo] of [
      [lat, box.west],
      [lat, box.east],
      [box.south, lon],
      [box.north, lon],
    ] as const) {
      const p = proj.forward(la, lo);
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y);
    }
  }
  return { minX, minY, maxX, maxY };
}

export function checkBox(box: GeoBox): string | null {
  if (!(box.south < box.north) || box.south < -85 || box.north > 85) return 'pick a region between 85°S and 85°N';
  if (!(box.west < box.east) || box.west < -180 || box.east > 180) return 'the region cannot cross the 180° meridian';
  if (box.north - box.south > 70 || box.east - box.west > 120) return 'pick a smaller region: at most a continent';
  return null;
}

/** How many mileposts a region would get at a spacing, roughly (before water is taken out). */
export function gridSize(box: GeoBox, spacingKm: number): number {
  const proj = azimuthalEqualArea((box.south + box.north) / 2, (box.west + box.east) / 2);
  const b = projectedBounds(proj, box);
  return Math.round(((b.maxX - b.minX) / spacingKm) * ((b.maxY - b.minY) / (spacingKm * ROW)));
}

/** A spacing that gives about `target` mileposts over the whole region. */
export function spacingFor(box: GeoBox, target: number): number {
  const at100 = gridSize(box, 100);
  return Math.max(2, Math.round(100 * Math.sqrt(at100 / Math.max(1, target))));
}

/* ---------------- terrain ---------------- */

/**
 * Terrain from elevations sampled across one milepost (metres): what matters
 * is how rugged it is (the spread), with very high ground at least hilly.
 * The wider apart mileposts are, the more ground each spans and the bigger
 * its spread anyway, so the thresholds grow with `spacingKm` (set for 50 km).
 */
export function classifyTerrain(
  samples: readonly number[],
  spacingKm = 50,
  limits: ReliefLimits = REAL_LIMITS,
): Terrain {
  const g = groundOf(samples, spacingKm);
  return g ? terrainOf(g, limits) : 'plain';
}

/** One milepost's ground: highest point, mean height, and spread (scaled to 50 km mileposts). */
export interface Ground {
  readonly hi: number;
  readonly mean: number;
  readonly relief: number;
}

/** How much spread (metres, at 50 km spacing) makes a hill and a mountain. */
export interface ReliefLimits {
  readonly hill: number;
  readonly mountain: number;
}

export const REAL_LIMITS: ReliefLimits = { hill: 350, mountain: 800 };

/**
 * The least spread that can count as a hill or mountain however flat the
 * region is: smaller wrinkles are not worth a higher building cost.
 */
const LOCAL_FLOOR: ReliefLimits = { hill: 120, mountain: 300 };
/** The share of a region's land, roughest first, that local relief makes hill or rougher, and mountain. */
const LOCAL_SHARE = { hill: 0.3, mountain: 0.06 };

export function groundOf(samples: readonly number[], spacingKm = 50): Ground | null {
  if (samples.length === 0) return null;
  let lo = Infinity;
  let hi = -Infinity;
  let sum = 0;
  for (const e of samples) {
    lo = Math.min(lo, e);
    hi = Math.max(hi, e);
    sum += e;
  }
  const f = Math.min(2.5, Math.max(0.6, Math.sqrt(spacingKm / 50)));
  return { hi, mean: sum / samples.length, relief: (hi - Math.max(0, lo)) / f };
}

export function terrainOf(g: Ground, limits: ReliefLimits = REAL_LIMITS): Terrain {
  const { hi, mean, relief } = g;
  if (hi > 3800 || (relief > 1500 && mean > 1500)) return 'alpine';
  if (relief > limits.mountain || (mean > 2500 && relief > 400)) return 'mountain';
  if (relief > limits.hill || mean > 2000) return 'hill';
  return 'plain';
}

/**
 * Limits for local relief: set so the roughest part of the region's land is
 * hill and the roughest few mileposts mountain, but never above the real
 * limits (rugged regions come out as they would anyway) nor below a floor
 * (truly flat regions stay flat).
 */
export function localLimits(reliefs: readonly number[]): ReliefLimits {
  if (reliefs.length === 0) return REAL_LIMITS;
  const sorted = [...reliefs].sort((a, b) => a - b);
  const at = (share: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * (1 - share)))]!;
  const pick = (share: number, floor: number, real: number) => Math.min(real, Math.max(floor, at(share)));
  return {
    hill: pick(LOCAL_SHARE.hill, LOCAL_FLOOR.hill, REAL_LIMITS.hill),
    mountain: pick(LOCAL_SHARE.mountain, LOCAL_FLOOR.mountain, REAL_LIMITS.mountain),
  };
}

/**
 * Desert and tundra over the terrain from elevation: they cover plains and
 * hills (much of the world's desert is broken, hilly ground); mountains and
 * alpine peaks stay as they are.
 */
export function withClimate(terrain: Terrain, climate: ClimateTerrain | null): Terrain {
  return climate && (terrain === 'plain' || terrain === 'hill') ? climate : terrain;
}

/** Offsets (in mileposts) at which to sample elevation inside one hex. */
const SAMPLE_OFFSETS: readonly (readonly [number, number])[] = (() => {
  const out: [number, number][] = [[0, 0]];
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 3) * i;
    out.push([0.45 * Math.cos(a), 0.45 * Math.sin(a)]);
    const b = a + Math.PI / 6;
    out.push([0.25 * Math.cos(b), 0.25 * Math.sin(b)]);
  }
  return out;
})();

/* ---------------- cities ---------------- */

export function defaultCityCounts(landPosts: number): CityCounts {
  const total = Math.max(6, Math.round(landPosts / 32));
  const major = Math.max(3, Math.min(10, Math.round(total * 0.12)));
  const medium = Math.max(2, Math.round(total * 0.25));
  return { major, medium, small: Math.max(1, total - major - medium) };
}

const GOODS_PER_CITY: Record<CitySize, number> = { major: 2, medium: 2, small: 1 };
/** Fewest mileposts between a new city and one already placed. */
const MIN_GAP: Record<CitySize, number> = { major: 4, medium: 3, small: 2 };

const hexDist = (a: { q: number; r: number }, b: { q: number; r: number }): number =>
  (Math.abs(a.q - b.q) + Math.abs(a.r - b.r) + Math.abs(a.q - b.q + a.r - b.r)) / 2;

/* ---------------- map lines ---------------- */

/** Project packed lon/lat lines into axial paths, cut to the board and thinned. */
function projectLines(
  lines: readonly (readonly number[])[],
  scale: number,
  grid: GeoGrid,
  inBoard: (x: number, y: number) => boolean,
  kind: LrFeature['kind'],
  out: LrFeature[],
  minStepKm: number,
): void {
  for (const pts of lines) {
    let run: number[] = [];
    let lastX = NaN;
    let lastY = NaN;
    const flush = () => {
      if (run.length >= 4) out.push({ kind, path: run });
      run = [];
      lastX = NaN;
    };
    for (let i = 0; i + 1 < pts.length; i += 2) {
      const lon = pts[i]! / scale;
      const lat = pts[i + 1]! / scale;
      const k = grid.proj.forward(lat, lon);
      if (!inBoard(k.x, k.y)) {
        flush();
        continue;
      }
      const last = i + 2 >= pts.length;
      if (!Number.isNaN(lastX) && !last && Math.hypot(k.x - lastX, k.y - lastY) < minStepKm) continue;
      const a = grid.fromKm(k.x, k.y);
      run.push(Math.round(a.q * 1000) / 1000, Math.round(a.r * 1000) / 1000);
      lastX = k.x;
      lastY = k.y;
    }
    flush();
  }
}

/**
 * How many rivers suit a board, as the most scale rank to keep: every river
 * when mileposts are close, fewer as they spread out, so that small rivers do
 * not cross most links (each crossing is a bridge to pay for).
 */
export function defaultRiverRank(spacingKm: number): number {
  if (spacingKm <= 35) return 12;
  if (spacingKm <= 80) return 9;
  return 6;
}

/** The river lines to draw: detailed ones up to `rank` if there are any, else the plain set. */
export function riversFor(geo: GeoData, rank: number | undefined): readonly (readonly number[])[] {
  const d = geo.riverDetail;
  if (rank === undefined || !d) return geo.rivers;
  return d.rivers.filter((_, i) => (d.ranks[i] ?? 0) <= rank);
}

const mapLakes = (geo: GeoData): GeoData['lakes'] => geo.lakeDetail ? [...geo.lakes, ...geo.lakeDetail] : geo.lakes;

/**
 * Roughly what share of a box's grid stays on a map cut to `within`: water,
 * and land inside the outlines (sampled on a coarse grid). 1 when not cut.
 */
export function keptShare(geo: GeoData, box: GeoBox, within?: Outlines): number {
  if (!within) return 1;
  const land = new PolygonSet(geo.land, geo.scale, box);
  const lakes = new PolygonSet(mapLakes(geo), geo.scale, box);
  const inside = new PolygonSet(within.polys, within.scale, box);
  const N = 40;
  let kept = 0;
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      const lat = box.south + ((i + 0.5) / N) * (box.north - box.south);
      const lon = box.west + ((j + 0.5) / N) * (box.east - box.west);
      if (!land.contains(lat, lon) || lakes.contains(lat, lon) || inside.contains(lat, lon)) kept++;
    }
  }
  return Math.max(0.05, kept / (N * N));
}

/* ---------------- the generator ---------------- */

export function generateRealMap(geo: GeoData, opts: RealMapOptions): RealMapResult {
  const bad = checkBox(opts.box);
  if (bad) throw new Error(bad);
  const s = opts.spacingKm;
  if (!(s > 0)) throw new Error('spacing must be positive');
  const warnings: string[] = [];
  const box = opts.box;
  const proj = azimuthalEqualArea((box.south + box.north) / 2, (box.west + box.east) / 2);
  const b = projectedBounds(proj, box);
  const h = s * ROW;

  // Rows from north (top) to south; r grows downward.
  const r0 = Math.ceil(-b.maxY / h);
  const r1 = Math.floor(-b.minY / h);
  const rows: { r: number; q0: number; q1: number }[] = [];
  let count = 0;
  for (let r = r0; r <= r1; r++) {
    const q0 = Math.ceil(b.minX / s - r / 2);
    const q1 = Math.floor(b.maxX / s - r / 2);
    rows.push({ r, q0, q1 });
    count += Math.max(0, q1 - q0 + 1);
  }
  if (count > MAX_GRID_POINTS) {
    throw new Error(`that would be ${count} mileposts; space them farther apart (at most ${MAX_GRID_POINTS})`);
  }
  // Shift so the top-left milepost is near 0,0; the projection centre moves with it.
  const shiftR = -r0;
  const shiftQ = -Math.min(...rows.map((row) => row.q0));
  const geoInfo: LrGeo = {
    lat0: proj.lat0,
    lon0: proj.lon0,
    spacingKm: s,
    originQ: shiftQ,
    originR: shiftR,
  };
  const grid = new GeoGrid(geoInfo);

  const pad: GeoBox = {
    south: Math.max(-90, box.south - 3),
    north: Math.min(90, box.north + 3),
    west: Math.max(-180, box.west - 3),
    east: Math.min(180, box.east + 3),
  };
  const land = new PolygonSet(geo.land, geo.scale, pad);
  const lakePolygons = mapLakes(geo);
  const lakes = new PolygonSet(lakePolygons, geo.scale, pad);
  const lowlands = new PolygonSet(HUDSON_LOWLANDS, LOWLANDS_SCALE, pad);
  const isLand = (lat: number, lon: number): boolean => land.contains(lat, lon) && !lakes.contains(lat, lon);
  const elevation = opts.elevation;
  const landElevation: ElevationSampler | undefined = elevation
    ? (lat, lon) => (isLand(lat, lon) ? elevation(lat, lon) : undefined)
    : undefined;

  interface Cell {
    q: number;
    r: number;
    terrain: Terrain;
    ground?: Ground;
    city?: LrMilepost['city'];
  }
  const cells = new Map<string, Cell>();
  const key = (q: number, r: number) => `${q},${r}`;
  const inside = opts.within ? new PolygonSet(opts.within.polys, opts.within.scale, pad) : null;
  const outside = opts.without ? new PolygonSet(opts.without.polys, opts.without.scale, pad) : null;
  /** Is a milepost's land in the picked outlines? Outlines and coastline differ a little, so look around it too. */
  const picked = (q: number, r: number): boolean => {
    if (!inside) return true;
    const { lat, lon } = grid.toLatLon(q, r);
    if (inside.contains(lat, lon)) return true;
    if (outside?.contains(lat, lon)) return false;
    const c = grid.toKm(q, r);
    for (let i = 0; i < 6; i++) {
      const a = (Math.PI / 3) * i;
      const p = proj.inverse(c.x + 0.5 * s * Math.cos(a), c.y + 0.5 * s * Math.sin(a));
      if (inside.contains(p.lat, p.lon)) return true;
    }
    return false;
  };
  let cut = 0;
  for (const row of rows) {
    for (let q = row.q0; q <= row.q1; q++) {
      const aq = q + shiftQ;
      const ar = row.r + shiftR;
      const { lat, lon } = grid.toLatLon(aq, ar);
      const onLand = isLand(lat, lon);
      if (onLand && !picked(aq, ar)) {
        cut++;
        continue;
      }
      let ground: Ground | undefined;
      if (onLand && landElevation) {
        const samples: number[] = [];
        const c = grid.toKm(aq, ar);
        for (const [dx, dy] of SAMPLE_OFFSETS) {
          const p = proj.inverse(c.x + dx * s, c.y + dy * s);
          const e = landElevation(p.lat, p.lon);
          if (e !== undefined) samples.push(e);
        }
        ground = groundOf(samples, s) ?? undefined;
      }
      cells.set(key(aq, ar), { q: aq, r: ar, terrain: onLand ? 'plain' : 'water', ground });
    }
  }
  if (inside && ![...cells.values()].some((c) => c.terrain !== 'water')) {
    throw new Error('none of the picked regions is inside the box');
  }
  // Terrain, once all the land's ground is known (local relief needs all of it).
  const grounds = [...cells.values()].flatMap((c) => (c.ground ? [c.ground.relief] : []));
  const limits = opts.relief === 'local' ? localLimits(grounds) : REAL_LIMITS;
  let wetlandCount = 0;
  for (const c of cells.values()) {
    if (c.terrain === 'water') continue;
    if (c.ground) c.terrain = terrainOf(c.ground, limits);
    const { lat, lon } = grid.toLatLon(c.q, c.r);
    if (lowlands.contains(lat, lon) && c.terrain === 'plain') {
      c.terrain = 'wetland';
      wetlandCount++;
    } else if (opts.climate !== false) {
      c.terrain = withClimate(c.terrain, climateAt(lat, lon));
    }
  }

  const links = new Map<string, TrackLink>();
  const directions = [[1, 0], [0, 1], [1, -1]] as const;
  for (const c of cells.values()) {
    if (c.terrain === 'water') continue;
    const a: Coord = { q: c.q, r: c.r };
    for (const [dq, dr] of directions) {
      const b = { q: a.q + dq, r: a.r + dr };
      const next = cells.get(coordKey(b));
      if (!next || next.terrain === 'water') continue;
      const link = geographicLink(a, b, grid, isLand, landElevation);
      if (link) links.set(segmentKey(a, b), link);
    }
  }
  const landNeighbor = (from: Coord, to: Coord): Cell | undefined => {
    const c = cells.get(coordKey(to));
    return c && c.terrain !== 'water' && links.get(segmentKey(from, to))?.water !== 'blocked' ? c : undefined;
  };

  // Land joined together, so major cities (which a win must link by track)
  // all go on the biggest landmass: there are no ferries.
  const landmass = new Map<string, number>();
  const massSize: number[] = [];
  for (const c of cells.values()) {
    if (c.terrain === 'water' || landmass.has(key(c.q, c.r))) continue;
    const id = massSize.length;
    let n = 0;
    const stack = [c];
    landmass.set(key(c.q, c.r), id);
    while (stack.length > 0) {
      const x = stack.pop()!;
      n++;
      for (const next of neighbors(x)) {
        const nb = landNeighbor(x, next);
        if (nb && !landmass.has(key(nb.q, nb.r))) {
          landmass.set(key(nb.q, nb.r), id);
          stack.push(nb);
        }
      }
    }
    massSize.push(n);
  }
  const mainland = massSize.indexOf(Math.max(...massSize));

  // Cities: the most populous places first, each on the nearest milepost of
  // the mainland. Track starts from major cities, which are all there, so a
  // town anywhere else (an island, or a shore cut off by open water) could
  // never be reached; a place nearer such land goes to the mainland milepost
  // next to it if there is one, and is left off the map if not.
  const landCount = [...cells.values()].filter((c) => c.terrain !== 'water').length;
  const want = opts.cities ?? defaultCityCounts(landCount);
  const placed: { q: number; r: number; size: CitySize }[] = [];
  const names = new Set<string>();
  const got: Record<CitySize, number> = { major: 0, medium: 0, small: 0 };
  /** The size a place gets: the biggest still wanted. */
  const sizeFor = (): CitySize | null =>
    got.major < want.major
      ? 'major'
      : got.medium < want.medium
        ? 'medium'
        : got.small < want.small
          ? 'small'
          : null;
  const full = () => got.major >= want.major && got.medium >= want.medium && got.small >= want.small;
  let offMainland = 0;
  /** The nearest free land milepost to a place (within about a milepost), on the mainland only if asked. */
  const nearestLand = (pl: Place, mainlandOnly: boolean): Cell | undefined => {
    const f = grid.fromLatLon(pl.lat, pl.lon);
    let best: Cell | undefined;
    let bestD = 1.01;
    for (let dq = -2; dq <= 2; dq++) {
      for (let dr = -2; dr <= 2; dr++) {
        const c = cells.get(key(Math.round(f.q) + dq, Math.round(f.r) + dr));
        if (!c || c.terrain === 'water' || c.city) continue;
        if (mainlandOnly && landmass.get(key(c.q, c.r)) !== mainland) continue;
        const d = hexDist(c, f);
        if (d < bestD) {
          best = c;
          bestD = d;
        }
      }
    }
    return best;
  };
  for (const pl of placesIn(geo, box)) {
    if (full()) break;
    // Places in a neighbour that was not picked stay off the map.
    if (inside && !inside.contains(pl.lat, pl.lon) && (outside?.contains(pl.lat, pl.lon) ?? true)) continue;
    const cell = nearestLand(pl, true);
    if (!cell) {
      if (nearestLand(pl, false)) offMainland++;
      continue;
    }
    const size = sizeFor();
    if (!size) continue;
    if (placed.some((p) => hexDist(p, cell) < Math.max(MIN_GAP[size], MIN_GAP[p.size]))) continue;
    const base = pl.name.replace(/\s+/g, ' ').trim();
    let name = base;
    if (names.has(name)) name = pl.state ? `${base} (${pl.state})` : `${base} (${pl.country})`;
    if (names.has(name)) continue;
    names.add(name);
    // What its Wikipedia article says it makes first, then what its area is known for.
    const n = GOODS_PER_CITY[size];
    const produces = mergeGoods(pl.goods, suggestGoods(pl.lat, pl.lon, n), n);
    cell.city = { name, size, produces, ...(size === 'major' ? { great: true } : {}) };
    placed.push({ q: cell.q, r: cell.r, size });
    got[size]++;
  }
  if (offMainland > 0) {
    warnings.push(`${offMainland} place(s) on land track cannot reach from the major cities left off the map`);
  }
  if (got.major + got.medium + got.small < want.major + want.medium + want.small) {
    warnings.push(
      `found room for ${got.major + got.medium + got.small} of ${want.major + want.medium + want.small} cities`,
    );
  }

  // Specks of land too small to play (one or two mileposts, no city) become water.
  const seen = new Set<string>();
  let specks = 0;
  for (const c of cells.values()) {
    if (c.terrain === 'water' || seen.has(key(c.q, c.r))) continue;
    const comp: Cell[] = [];
    const stack = [c];
    seen.add(key(c.q, c.r));
    while (stack.length > 0) {
      const x = stack.pop()!;
      comp.push(x);
      for (const next of neighbors(x)) {
        const n = landNeighbor(x, next);
        if (n && !seen.has(key(n.q, n.r))) {
          seen.add(key(n.q, n.r));
          stack.push(n);
        }
      }
    }
    if (comp.length < 3 && !comp.some((x) => x.city)) {
      for (const x of comp) x.terrain = 'water';
      specks += comp.length;
    }
  }
  if (specks > 0) warnings.push(`${specks} milepost(s) of tiny islands left as water`);
  if (!opts.elevation) warnings.push('no elevation data: all land is plain');
  if (cut > 0) warnings.push(`${cut} milepost(s) of land outside the picked regions left off`);

  // Map lines, cut to the board (plus half a milepost).
  const inBoard = (x: number, y: number) =>
    x >= b.minX - s / 2 && x <= b.maxX + s / 2 && y >= b.minY - s / 2 && y <= b.maxY + s / 2;
  const features: LrFeature[] = [];
  const step = s / 5;
  for (const poly of geo.land) projectLines(poly, geo.scale, grid, inBoard, 'coast', features, step);
  for (const poly of lakePolygons) projectLines(poly, geo.scale, grid, inBoard, 'lake', features, step);
  projectLines(riversFor(geo, opts.riverRank), geo.scale, grid, inBoard, 'river', features, step);
  projectLines(geo.borders, geo.scale, grid, inBoard, 'border', features, step);
  if (opts.stateBorders !== false) projectLines(geo.states, geo.scale, grid, inBoard, 'border', features, step);

  const mileposts: LrMilepost[] = [...cells.values()]
    .sort((x, y) => x.r - y.r || x.q - y.q)
    .map((c) => ({ q: c.q, r: c.r, terrain: c.terrain, ...(c.city ? { city: c.city } : {}) }));
  const map: LrMapFile = {
    format: LRMAP_FORMAT,
    version: LRMAP_VERSION,
    id: opts.id,
    name: opts.name,
    license: 'CC-BY-SA-4.0',
    attribution: wetlandCount ? `${REAL_MAP_ATTRIBUTION} ${LOWLANDS_SOURCE}` : REAL_MAP_ATTRIBUTION,
    mileposts,
    features,
    ...(links.size ? { trackLinks: [...links.values()] } : {}),
    geo: geoInfo,
  };
  return { map, stats: { land: landCount - specks, water: cells.size - landCount + specks, cities: got }, warnings };
}

export const REAL_MAP_ATTRIBUTION =
  'Geography from Natural Earth (public domain). Elevation from Terrain Tiles on AWS, ' +
  'from sources including SRTM, GMTED2010 and ETOPO1. What cities produce draws on ' +
  'Wikipedia articles (CC BY-SA 4.0).';

/** The map as games use it: water mileposts left out. */
export function forPlay(map: LrMapFile): LrMapFile {
  const mileposts = map.mileposts.filter((m) => m.terrain !== 'water');
  if (!Array.isArray(map.trackLinks) || map.trackLinks.length === 0) return { ...map, mileposts };
  const water = new Set(map.mileposts.filter((m) => m.terrain === 'water').map(coordKey));
  const isWater = (c: Coord | undefined): boolean =>
    typeof c?.q === 'number' && typeof c.r === 'number' && water.has(coordKey(c));
  const trackLinks = map.trackLinks.filter((link) => !isWater(link?.a) && !isWater(link?.b));
  return { ...map, mileposts, trackLinks };
}
