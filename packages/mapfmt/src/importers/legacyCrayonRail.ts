// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import type { CitySize, Terrain } from '@librerails/core';
import { IMPORTED_LICENSE, ImportError, registerImporter, type ImportResult } from '../importer.js';
import { LRMAP_FORMAT, LRMAP_VERSION, type LrCity, type LrMilepost } from '../lrmap.js';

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
  H: 'hill', // inferred, see the format notes
  C: 'plain', // a city; the city itself comes from [cities]
};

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

  const mileposts = new Map<string, LrMilepost>();
  const unknownCodes = new Map<string, number>();
  let finegrid = 0;
  let badPositions = 0;
  let duplicates = 0;
  const usedCities = new Set<string>();

  for (const line of dots) {
    const f = line.split(';');
    const pos = parsePosition(f[0]?.trim() ?? '');
    if (!pos) {
      badPositions++;
      continue;
    }
    if (!pos.milepost) {
      finegrid++;
      continue;
    }
    const ax = toAxial(pos);
    if (!ax) {
      badPositions++;
      continue;
    }
    const code = (f[1] ?? '').trim().toUpperCase();
    let terrain = MILEPOST_TERRAIN[code];
    if (!terrain) {
      unknownCodes.set(code, (unknownCodes.get(code) ?? 0) + 1);
      terrain = 'plain';
    }
    const key = `${ax.q},${ax.r}`;
    if (mileposts.has(key)) {
      duplicates++;
      continue;
    }
    let city: LrCity | undefined;
    if (code === 'C') {
      const cname = (f[3] ?? '').trim();
      city = cities.get(cname);
      if (!city) {
        warnings.push(`a city milepost names "${cname}", which is not in [cities]; imported as plain`);
      } else if (usedCities.has(cname)) {
        warnings.push(`city "${cname}" appears on more than one milepost; kept the first`);
        city = undefined;
      } else {
        usedCities.add(cname);
      }
    }
    mileposts.set(key, { q: ax.q, r: ax.r, terrain, ...(city ? { city } : {}) });
  }

  if (mileposts.size === 0) throw new ImportError('the file has no mileposts');

  for (const [code, n] of unknownCodes) {
    warnings.push(`${n} milepost(s) use terrain code "${code}", which is not understood yet; imported as plain`);
  }
  if (finegrid > 0) {
    warnings.push(`${finegrid} river/lake/coastline drawing point(s) skipped: water crossings are not supported yet`);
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
    },
    warnings,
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
