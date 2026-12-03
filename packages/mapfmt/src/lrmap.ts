// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import type { Board, BoardLayout, CitySize, MapFeature, MapFeatureKind, Milepost, Terrain } from '@librerails/core';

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
  /** Coastlines, lake shores, rivers and borders to draw (no rules yet). */
  readonly features?: readonly LrFeature[];
}

export interface LrFeature {
  readonly kind: MapFeatureKind;
  /** Flat `q0, r0, q1, r1, …`, axial units, at least two points. */
  readonly path: readonly number[];
}

const FEATURE_KINDS: readonly MapFeatureKind[] = ['coast', 'lake', 'river', 'border'];

const TERRAINS: readonly Terrain[] = ['plain', 'forest', 'hill', 'mountain', 'alpine', 'water'];
const CITY_SIZES: readonly CitySize[] = ['small', 'medium', 'major'];

function fail(msg: string): never {
  throw new Error(`invalid .lrmap: ${msg}`);
}

function asRecord(v: unknown, what: string): Record<string, unknown> {
  if (typeof v !== 'object' || v === null) fail(`${what} must be an object`);
  return v as Record<string, unknown>;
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

  return {
    id: root['id'],
    name: root['name'],
    mileposts,
    ...(layout === 'flat' ? { layout } : {}),
    ...(features && features.length > 0 ? { features } : {}),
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
  };
}
