// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import type { CitySize, MapFeatureKind, Terrain } from '@librerails/core';
import { IMPORTED_LICENSE, ImportError, registerImporter, type ImportResult } from '../importer.js';
import { LRMAP_FORMAT, LRMAP_VERSION, type LrCity, type LrFeature, type LrMilepost } from '../lrmap.js';

/**
 * Clean-room importer for legacy crayon-rail `.ebm` map files that a user
 * already owns. The format notes are in docs/formats/legacy-crayon-rail.md;
 * they were derived for interoperability only. LibreRails ships no such files,
 * and imported maps must never be committed or redistributed
 * (docs/IP-POLICY.md).
 */

/* ------------------------------------------------------------------ */
/* INI container                                                       */
/* ------------------------------------------------------------------ */

export interface IniDoc {
  /** key=value sections, keys lower-cased. */
  readonly values: ReadonlyMap<string, ReadonlyMap<string, string>>;
  /** Every non-empty line of each section, in order (for record sections). */
  readonly lines: ReadonlyMap<string, readonly string[]>;
}

export function parseIni(text: string): IniDoc {
  const values = new Map<string, Map<string, string>>();
  const lines = new Map<string, string[]>();
  let section: string | null = null;
  for (const raw of text.split(/\r\n|\n|\r/)) {
    const line = raw.trim();
    if (!line) continue;
    const head = /^\[([^\]]+)\]$/.exec(line);
    if (head) {
      section = head[1]!.toLowerCase();
      if (!values.has(section)) values.set(section, new Map());
      if (!lines.has(section)) lines.set(section, []);
      continue;
    }
    if (section === null) continue;
    lines.get(section)!.push(line);
    const eq = line.indexOf('=');
    // Record lines contain ';' before any '='; treat only plain keys as values.
    if (eq > 0 && !line.slice(0, eq).includes(';')) {
      values.get(section)!.set(line.slice(0, eq).trim().toLowerCase(), line.slice(eq + 1).trim());
    }
  }
  return { values, lines };
}

function decode(bytes: Uint8Array): string {
  // Single-byte Windows text. 'windows-1252' is available in browsers and Node.
  return new TextDecoder('windows-1252').decode(bytes);
}

/* ------------------------------------------------------------------ */
/* Codes                                                               */
/* ------------------------------------------------------------------ */

/** Milepost codes seen so far; anything else is reported, not guessed. */
const MILEPOST_TERRAIN: Readonly<Record<string, Terrain>> = {
  N: 'plain',
  M: 'mountain',
  C: 'plain', // a city; the city itself comes from [cities]
};

/** Grid points marked as water (coasts, sounds, lake shores): no milepost. */
const WATER_CODES: ReadonlySet<string> = new Set(['H']);

/**
 * Drawing-point codes that separate land from water: coastline (O), lake
 * shore (L) and border (Y). Rivers (R) and barriers (B) run through land.
 */
const DIVIDER_CODES = /[OLY]/;

/** Drawing-point letters → the line they belong to. A point may carry several. */
const FEATURE_OF: Readonly<Record<string, MapFeatureKind>> = { O: 'coast', L: 'lake', R: 'river', Y: 'border' };

const CITY_SIZE: Readonly<Record<string, CitySize>> = { '0': 'small', '1': 'medium', '2': 'major' };

const POS_RE = /^([A-Za-z])([A-Za-z])(\d+)$/;

export interface GridPoint {
  readonly x: number;
  readonly y: number;
  /** Uppercase position letters: a milepost, not a fine-grid drawing point. */
  readonly milepost: boolean;
}

export function parsePosition(token: string): GridPoint | null {
  const m = POS_RE.exec(token);
  if (!m) return null;
  const a = m[1]!;
  const b = m[2]!;
  const upper = a === a.toUpperCase() && b === b.toUpperCase();
  const lower = a === a.toLowerCase() && b === b.toLowerCase();
  if (!upper && !lower) return null;
  const x = (a.toUpperCase().charCodeAt(0) - 65) * 26 + (b.toUpperCase().charCodeAt(0) - 65);
  return { x, y: Number(m[3]), milepost: upper };
}

/** Column-staggered (flat-top) grid in quarter units → axial coordinates. */
export function toAxial(p: { x: number; y: number }): { q: number; r: number } | null {
  if ((p.x - 2) % 4 !== 0) return null;
  const q = (p.x - 2) / 4;
  const rr = p.y - 2 * q - 2;
  if (rr % 4 !== 0) return null;
  return { q, r: rr / 4 };
}

const slug = (s: string): string =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'map';

/* ------------------------------------------------------------------ */
/* Conversion                                                          */
/* ------------------------------------------------------------------ */

export function convertLegacyMap(bytes: Uint8Array): ImportResult {
  const doc = parseIni(decode(bytes));
  const meta = doc.values.get('map');
  const dots = doc.lines.get('dots');
  if (!meta || !dots) throw new ImportError('not a legacy crayon-rail map: missing [map] or [dots]');

  const warnings: string[] = [];
  const name = meta.get('name') || 'Imported map';

  // Cities by name.
  const cities = new Map<string, LrCity>();
  for (const line of doc.lines.get('cities') ?? []) {
    const f = line.split(';');
    const cname = f[0]?.trim();
    if (!cname) continue;
    const size = CITY_SIZE[f[1]?.trim() ?? ''];
    if (!size) {
      warnings.push(`city "${cname}": unknown size code "${f[1] ?? ''}", treated as small`);
    }
    const produces = (f[4] ?? '')
      .split('|')
      .map((g) => g.trim().toLowerCase())
      .filter(Boolean);
    const s = size ?? 'small';
    cities.set(cname, { name: cname, size: s, produces, great: s === 'major' });
  }

  const unknownCodes = new Map<string, number>();
  let finegrid = 0;
  let badPositions = 0;
  let duplicates = 0;
  const usedCities = new Set<string>();

  // Pass 1: the listed grid points, and the drawing points that divide land
  // from water.
  const listed = new Map<string, { x: number; y: number; code: string; cityName: string }>();
  const dividers: GridPoint[] = [];
  const drawn = new Map<MapFeatureKind, GridPoint[]>();
  let maxX = 0;
  let maxY = 0;
  for (const line of dots) {
    const f = line.split(';');
    const pos = parsePosition(f[0]?.trim() ?? '');
    if (!pos) {
      badPositions++;
      continue;
    }
    maxX = Math.max(maxX, pos.x);
    maxY = Math.max(maxY, pos.y);
    const code = (f[1] ?? '').trim().toUpperCase();
    if (!pos.milepost) {
      finegrid++;
      if (DIVIDER_CODES.test(code)) dividers.push(pos);
      for (const ch of new Set(code)) {
        const kind = FEATURE_OF[ch];
        if (kind) drawn.set(kind, [...(drawn.get(kind) ?? []), pos]);
      }
      continue;
    }
    if (!toAxial(pos)) {
      badPositions++;
      continue;
    }
    const key = `${pos.x},${pos.y}`;
    if (listed.has(key)) {
      duplicates++;
      continue;
    }
    listed.set(key, { x: pos.x, y: pos.y, code, cityName: (f[3] ?? '').trim() });
  }
  if (listed.size === 0) throw new ImportError('the file has no mileposts');

  // The grid covers milepostsx × milepostsy mileposts, 4 quarter-units apart.
  const mx = Number(meta.get('milepostsx'));
  const my = Number(meta.get('milepostsy'));
  const width = Number.isInteger(mx) && mx > 0 ? 4 * mx + 1 : maxX + 3;
  const height = Number.isInteger(my) && my > 0 ? 4 * my : maxY + 3;
  const land = landMask(width, height, dividers, [...listed.values()]);

  // Pass 2: every grid point on land is a milepost. Listed points carry
  // their terrain or city; unlisted ones are plain.
  const mileposts = new Map<string, LrMilepost>();
  let added = 0;
  let water = 0;
  const points = new Map(listed);
  for (let x = 2; x < width; x += 4) {
    for (let y = (x - 2) % 8 === 0 ? 2 : 0; y < height; y += 4) {
      const key = `${x},${y}`;
      if (!points.has(key) && land(x, y)) points.set(key, { x, y, code: '', cityName: '' });
    }
  }
  for (const p of points.values()) {
    const ax = toAxial(p)!;
    if (WATER_CODES.has(p.code)) {
      water++;
      continue;
    }
    let terrain: Terrain;
    if (!p.code) {
      added++;
      terrain = 'plain';
    } else {
      const t = MILEPOST_TERRAIN[p.code];
      if (!t) unknownCodes.set(p.code, (unknownCodes.get(p.code) ?? 0) + 1);
      terrain = t ?? 'plain';
    }
    let city: LrCity | undefined;
    if (p.code === 'C') {
      city = cities.get(p.cityName);
      if (!city) {
        warnings.push(`a city milepost names "${p.cityName}", which is not in [cities]; imported as plain`);
      } else if (usedCities.has(p.cityName)) {
        warnings.push(`city "${p.cityName}" appears on more than one milepost; kept the first`);
        city = undefined;
      } else {
        usedCities.add(p.cityName);
      }
    }
    mileposts.set(`${ax.q},${ax.r}`, { q: ax.q, r: ax.r, terrain, ...(city ? { city } : {}) });
  }

  if (mileposts.size === 0) throw new ImportError('the file has no mileposts');

  for (const [code, n] of unknownCodes) {
    warnings.push(`${n} milepost(s) use terrain code "${code}", which is not understood yet; imported as plain`);
  }
  if (added > 0) warnings.push(`${added} unlisted grid point(s) on land added as plain mileposts`);
  if (water > 0) warnings.push(`${water} grid point(s) marked as water left out`);
  const features: LrFeature[] = [];
  for (const kind of ['coast', 'lake', 'river', 'border'] as const) {
    for (const line of traceLines(drawn.get(kind) ?? [])) {
      features.push({ kind, path: line.flatMap((p) => toAxialFraction(p)) });
    }
  }
  if (finegrid > 0) {
    warnings.push(
      `${finegrid} river/lake/coastline/border drawing point(s) drawn as ${features.length} line(s); ` +
        'they do not affect the rules yet (no water crossings)',
    );
  }
  if (badPositions > 0) warnings.push(`${badPositions} grid point(s) with unreadable positions skipped`);
  if (duplicates > 0) warnings.push(`${duplicates} duplicate milepost(s) skipped`);
  const unplaced = [...cities.keys()].filter((c) => !usedCities.has(c));
  if (unplaced.length > 0) warnings.push(`${unplaced.length} city record(s) have no milepost and were skipped`);
  if ((doc.lines.get('demands') ?? []).length > 0) {
    warnings.push('demand cards are not imported; LibreRails generates a deck from the map');
  }

  return {
    map: {
      format: LRMAP_FORMAT,
      version: LRMAP_VERSION,
      id: `imported-${slug(name)}`,
      name,
      license: IMPORTED_LICENSE,
      attribution: 'Imported from a user-supplied file. Not for redistribution.',
      layout: 'flat',
      mileposts: [...mileposts.values()],
      ...(features.length > 0 ? { features } : {}),
    },
    warnings,
  };
}

/** A fine-grid point in fractional axial units (same transform as mileposts). */
function toAxialFraction(p: { x: number; y: number }): [number, number] {
  const q = (p.x - 2) / 4;
  const r = (p.y - 2 * q - 2) / 4;
  const round = (n: number): number => Math.round(n * 1000) / 1000;
  return [round(q), round(r)];
}

/**
 * Join drawing points into lines. The file stores them unordered, a unit or
 * two apart, so connect each set with a minimum spanning tree over nearby
 * pairs (no stray triangles or zigzags), then split the tree into simple
 * lines at its ends and forks. Distances use the drawn proportions: a file x
 * unit is 1.5/√3 as wide as a y unit is tall.
 */
function traceLines(points: readonly GridPoint[]): GridPoint[][] {
  const pts = [...new Map(points.map((p) => [`${p.x},${p.y}`, p])).values()];
  if (pts.length < 2) return [];
  const MAX_GAP = 3; // file units: the drawn lines leave gaps of up to two
  const cells = new Map<string, number[]>();
  pts.forEach((p, i) => {
    const k = `${Math.floor(p.x / MAX_GAP)},${Math.floor(p.y / MAX_GAP)}`;
    cells.set(k, [...(cells.get(k) ?? []), i]);
  });
  const sx = 1.5;
  const sy = Math.sqrt(3);
  const edges: [number, number, number][] = [];
  pts.forEach((p, i) => {
    const cx = Math.floor(p.x / MAX_GAP);
    const cy = Math.floor(p.y / MAX_GAP);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) {
        for (const j of cells.get(`${cx + dx},${cy + dy}`) ?? []) {
          if (j <= i) continue;
          const o = pts[j]!;
          if (Math.abs(o.x - p.x) > MAX_GAP || Math.abs(o.y - p.y) > MAX_GAP) continue;
          edges.push([Math.hypot((o.x - p.x) * sx, (o.y - p.y) * sy), i, j]);
        }
      }
  });
  edges.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);

  // Kruskal.
  const parent = pts.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  };
  const adj: number[][] = pts.map(() => []);
  for (const [, i, j] of edges) {
    const a = find(i);
    const b = find(j);
    if (a === b) continue;
    parent[a] = b;
    adj[i]!.push(j);
    adj[j]!.push(i);
  }

  // Walk the tree: each line runs between two points that are not plain links.
  const used = new Set<string>();
  const key = (i: number, j: number): string => (i < j ? `${i}-${j}` : `${j}-${i}`);
  const lines: GridPoint[][] = [];
  const walk = (from: number, next: number): void => {
    const line = [from];
    let prev = from;
    let cur = next;
    used.add(key(prev, cur));
    for (;;) {
      line.push(cur);
      if (adj[cur]!.length !== 2) break;
      const n = adj[cur]![0] === prev ? adj[cur]![1]! : adj[cur]![0]!;
      if (used.has(key(cur, n))) break;
      used.add(key(cur, n));
      prev = cur;
      cur = n;
    }
    lines.push(line.map((i) => pts[i]!));
  };
  pts.forEach((_, i) => {
    if (adj[i]!.length === 2) return;
    for (const n of adj[i]!) if (!used.has(key(i, n))) walk(i, n);
  });
  return lines;
}

/**
 * Which grid points are land. Coastline, lake-shore and border drawing points
 * are walls (thickened by one unit to close the gaps between them) that cut
 * the grid into regions; a region is land when most of the listed mileposts
 * in it are not water. A point on a wall takes the majority of the regions
 * around it. Without any walls, everything is land.
 */
function landMask(
  width: number,
  height: number,
  walls: readonly GridPoint[],
  listed: readonly { x: number; y: number; code: string }[],
): (x: number, y: number) => boolean {
  const idx = (x: number, y: number): number => y * width + x;
  const inside = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < width && y < height;
  const wall = new Uint8Array(width * height);
  for (const p of walls) {
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) if (inside(p.x + dx, p.y + dy)) wall[idx(p.x + dx, p.y + dy)] = 1;
  }

  // Regions: 4-connected flood fill over the cells that are not walls.
  const region = new Int32Array(width * height).fill(-1);
  let regions = 0;
  const queue: number[] = [];
  for (let start = 0; start < region.length; start++) {
    if (wall[start] || region[start]! >= 0) continue;
    region[start] = regions;
    queue.length = 0;
    queue.push(start);
    for (let k = 0; k < queue.length; k++) {
      const j = queue[k]!;
      const x = j % width;
      const y = (j - x) / width;
      for (const [nx, ny] of [
        [x + 1, y],
        [x - 1, y],
        [x, y + 1],
        [x, y - 1],
      ] as const) {
        if (!inside(nx, ny)) continue;
        const n = idx(nx, ny);
        if (!wall[n] && region[n]! < 0) {
          region[n] = regions;
          queue.push(n);
        }
      }
    }
    regions++;
  }

  const votes = new Int32Array(regions);
  for (const p of listed) {
    if (!inside(p.x, p.y)) continue;
    const r = region[idx(p.x, p.y)]!;
    if (r >= 0) votes[r]! += WATER_CODES.has(p.code) ? -1 : 1;
  }
  const isLandRegion = (r: number): boolean => r >= 0 && votes[r]! > 0;

  return (x, y) => {
    if (!inside(x, y)) return false;
    const r = region[idx(x, y)]!;
    if (r >= 0) return isLandRegion(r);
    let score = 0;
    for (let dx = -2; dx <= 2; dx++)
      for (let dy = -2; dy <= 2; dy++) {
        if (!inside(x + dx, y + dy)) continue;
        const n = region[idx(x + dx, y + dy)]!;
        if (n >= 0) score += isLandRegion(n) ? 1 : -1;
      }
    return score > 0;
  };
}

function sniff(bytes: Uint8Array): boolean {
  const head = decode(bytes.subarray(0, 4096)).replace(/^﻿/, '').trimStart().toLowerCase();
  return head.startsWith('[map]') && /\r?\n\s*name\s*=/.test(head);
}

registerImporter({
  id: 'legacy-crayon-rail',
  label: 'Legacy crayon-rail map (.ebm, import your own file)',
  extensions: ['.ebm'],
  sniff,
  convert: convertLegacyMap,
});
