// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import { CLASSIC_RULESET, unreachableCities } from '@librerails/core';
import { parseLrMap } from '../lrmap.js';
import { decodeTerrarium, loadElevation, tilesFor, tileXY, zoomFor } from './elevation.js';
import type { GeoData } from './geodata.js';
import { goodsNear, PolygonSet } from './geodata.js';
import {
  checkBox,
  classifyTerrain,
  defaultRiverRank,
  forPlay,
  generateRealMap,
  GeoGrid,
  gridSize,
  localLimits,
  REAL_LIMITS,
  riversFor,
  spacingFor,
} from './generate.js';
import { azimuthalEqualArea } from './projection.js';

/** A square ring, packed (degrees × 100). */
const square = (w: number, s: number, e: number, n: number): number[] =>
  [w, s, e, s, e, n, w, n, w, s].map((v) => v * 100);

/** An island from 10°W to 10°E, 0° to 10°N, with a lake in it, and a far-off speck. */
const geo: GeoData = {
  scale: 100,
  land: [[square(-10, 0, 10, 10)], [square(14, 14, 14.2, 14.2)]],
  lakes: [[square(-2, 4, 2, 6)]],
  rivers: [[-8, 2, 8, 2].map((v) => v * 100)],
  borders: [[0, 0, 0, 10].map((v) => v * 100)],
  states: [],
  places: [
    ['Big', 5, -6, 5_000_000, 'Islandia', 'West'],
    ['Next to Big', 5.2, -6.1, 3_000_000, 'Islandia', 'West'],
    ['Lakeside', 3, 0, 900_000, 'Islandia', 'East'],
    ['Inland', 8, 6, 400_000, 'Islandia', 'East'],
    ['Big', 2, 7, 100_000, 'Islandia', 'East'],
    ['At sea', 12, -12, 1_000_000, 'Nowhere', ''],
  ],
};

const box = { south: -2, west: -12, north: 12, east: 12 };

describe('projection and grid', () => {
  it('projects and back', () => {
    const p = azimuthalEqualArea(45, -100);
    expect(p.forward(45, -100)).toEqual({ x: 0, y: 0 });
    const k = p.forward(40, -90);
    const back = p.inverse(k.x, k.y);
    expect(back.lat).toBeCloseTo(40, 6);
    expect(back.lon).toBeCloseTo(-90, 6);
    expect(p.forward(46, -100).y).toBeGreaterThan(100); // north is up, ~111 km per degree
  });

  it('turns axial coordinates into places and back', () => {
    const g = new GeoGrid({ lat0: 50, lon0: 10, spacingKm: 30, originQ: 12, originR: 7 });
    expect(g.toLatLon(12, 7).lat).toBeCloseTo(50, 6);
    const a = g.fromLatLon(52, 13);
    const ll = g.toLatLon(a.q, a.r);
    expect(ll.lat).toBeCloseTo(52, 6);
    expect(ll.lon).toBeCloseTo(13, 6);
    // Neighbours are one spacing apart.
    const p0 = g.toKm(3, 3);
    const p1 = g.toKm(4, 2);
    expect(Math.hypot(p0.x - p1.x, p0.y - p1.y)).toBeCloseTo(30, 6);
  });

  it('picks a spacing for a target size', () => {
    const s = spacingFor(box, 1000);
    expect(gridSize(box, s)).toBeGreaterThan(800);
    expect(gridSize(box, s)).toBeLessThan(1250);
  });

  it('refuses regions it cannot draw', () => {
    expect(checkBox(box)).toBeNull();
    expect(checkBox({ south: 10, west: 170, north: 20, east: -170 })).toMatch(/180/);
    expect(checkBox({ south: -80, west: -100, north: 80, east: 0 })).toMatch(/smaller/);
  });

  it('tests points against polygons with holes', () => {
    const set = new PolygonSet([[square(0, 0, 10, 10), square(4, 4, 6, 6)]], 100);
    expect(set.contains(2, 2)).toBe(true);
    expect(set.contains(5, 5)).toBe(false);
    expect(set.contains(20, 20)).toBe(false);
  });
});

describe('terrain from elevation', () => {
  it('reads ruggedness, not just height', () => {
    expect(classifyTerrain([])).toBe('plain');
    expect(classifyTerrain([1600, 1650, 1620])).toBe('plain'); // a high, flat plain
    expect(classifyTerrain([200, 600])).toBe('hill');
    expect(classifyTerrain([2100, 2150])).toBe('hill'); // a high plateau
    expect(classifyTerrain([500, 1500])).toBe('mountain');
    expect(classifyTerrain([1500, 3900])).toBe('alpine');
    expect(classifyTerrain([-20, 0, 50])).toBe('plain'); // below sea level next to the shore
    // Mileposts far apart span more ground: the same spread is gentler there.
    expect(classifyTerrain([0, 600], 50)).toBe('hill');
    expect(classifyTerrain([0, 600], 200)).toBe('plain');
  });

  it('judges local relief against the region, between a floor and the real limits', () => {
    // Gentle country: spreads of 0 to 290 m. The roughest 30% become hills.
    const gentle = Array.from({ length: 30 }, (_, i) => i * 10);
    const l = localLimits(gentle);
    expect(l.hill).toBe(210);
    expect(l.hill).toBeLessThan(REAL_LIMITS.hill);
    expect(classifyTerrain([200, 420], 50, l)).toBe('hill');
    expect(classifyTerrain([200, 420], 50)).toBe('plain');
    // Flat country stays flat: the floor.
    expect(localLimits(gentle.map((x) => x / 10)).hill).toBe(120);
    // Rugged country comes out as it would anyway.
    expect(localLimits(gentle.map((x) => x * 10))).toEqual(REAL_LIMITS);
    expect(localLimits([])).toEqual(REAL_LIMITS);
  });

  it('decodes terrarium pixels and finds tiles', () => {
    expect(decodeTerrarium(128, 0, 0)).toBe(0);
    expect(decodeTerrarium(131, 232, 0)).toBe(1000);
    const t = tileXY(0, 0, 1);
    expect(t).toEqual({ x: 1, y: 1 });
    expect(tilesFor({ south: -1, west: -1, north: 1, east: 1 }, 1)).toHaveLength(4);
    expect(tilesFor(box, zoomFor(box, 20, 12)).length).toBeLessThanOrEqual(12);
  });

  it('samples fetched tiles, and survives missing ones', async () => {
    const tile = new Uint8ClampedArray(256 * 256 * 4);
    for (let i = 0; i < tile.length; i += 4) tile.set([131, 232, 0, 255], i);
    let calls = 0;
    const { sample, missing } = await loadElevation(box, 50, async (_z, x) => {
      calls++;
      return x % 2 === 0 ? tile : null;
    });
    expect(calls).toBeGreaterThan(0);
    expect(missing).toBeGreaterThanOrEqual(0);
    const values = [-10, -5, 0, 5, 10].map((lon) => sample(5, lon));
    expect(values.some((v) => v === 1000)).toBe(true);
    expect(values.every((v) => v === 1000 || v === undefined)).toBe(true);
  });
});

describe('generateRealMap', () => {
  const opts = { id: 'isle', name: 'Isle', box, spacingKm: 60 };

  it('lays land and water from the coastline and lakes', () => {
    const { map, stats } = generateRealMap(geo, { ...opts, cities: { major: 1, medium: 1, small: 2 } });
    expect(stats.land).toBeGreaterThan(100);
    expect(stats.water).toBeGreaterThan(50);
    const grid = new GeoGrid(map.geo!);
    for (const m of map.mileposts) {
      const { lat, lon } = grid.toLatLon(m.q, m.r);
      const onIsland = lat > 0.3 && lat < 9.7 && lon > -9.7 && lon < 9.7;
      const nearLake = lat > 3.7 && lat < 6.3 && lon > -2.3 && lon < 2.3;
      const inLake = lat > 4.3 && lat < 5.7 && lon > -1.7 && lon < 1.7;
      const offIsland = lat < -0.3 || lat > 10.3 || lon < -10.3 || lon > 10.3;
      if (onIsland && !nearLake) expect(m.terrain, `${lat},${lon}`).not.toBe('water');
      if (offIsland || inLake) expect(m.terrain, `${lat},${lon}`).toBe('water');
    }
  });

  it('places the biggest places first, apart, on land, with goods', () => {
    const { map, stats } = generateRealMap(geo, { ...opts, cities: { major: 1, medium: 1, small: 2 } });
    const cities = map.mileposts.filter((m) => m.city);
    const byName = new Map(cities.map((m) => [m.city!.name, m]));
    expect(byName.get('Big')?.city).toMatchObject({ size: 'major', great: true });
    expect(byName.has('Next to Big')).toBe(false); // too close to Big
    expect(byName.get('Lakeside')?.city?.size).toBe('medium');
    expect(byName.has('Big (East)')).toBe(true); // a second "Big", told apart by its state
    expect(byName.has('At sea')).toBe(false);
    for (const c of cities) expect(c.terrain).not.toBe('water');
    // 5°N 6°W lies in the Gold Coast area of the regional table.
    expect(byName.get('Big')!.city!.produces).toEqual(['Cocoa', 'Gold']);
    expect(stats.cities).toEqual({ major: 1, medium: 1, small: 2 });
  });

  it('gives a city the goods its own article names first, then its area’s', () => {
    const own: GeoData = {
      ...geo,
      places: geo.places.map((p) => (p[0] === 'Big' && p[5] === 'West' ? [...p.slice(0, 6), ['Steel']] : p)) as GeoData['places'],
    };
    const { map } = generateRealMap(own, { ...opts, cities: { major: 1, medium: 1, small: 2 } });
    const big = map.mileposts.find((m) => m.city?.name === 'Big')!;
    expect(big.city!.produces).toEqual(['Steel', 'Cocoa']);
    expect(goodsNear(own, 5.1, -6, 30)).toEqual(['Steel']);
    expect(goodsNear(own, 5, 0, 30)).toEqual([]);
  });

  it('puts major cities only on the biggest landmass', () => {
    const twoIslands: GeoData = {
      ...geo,
      land: [[square(-10, 0, 10, 10)], [square(-11, -1.9, -7, -0.6)]],
      places: [['Offshore', -1.2, -9, 9_000_000, 'Islandia', 'South'], ...geo.places],
    };
    const { map, warnings } = generateRealMap(twoIslands, { ...opts, box: { ...box, south: -2.5 }, cities: { major: 2, medium: 1, small: 1 } });
    // Track starts from major cities, so a town on the other island could never be reached: it is left off.
    expect(map.mileposts.some((m) => m.city?.name === 'Offshore')).toBe(false);
    expect(warnings.some((w) => w.includes('left off the map'))).toBe(true);
    expect(map.mileposts.filter((m) => m.city?.size === 'major').map((m) => m.city!.name)).toContain('Big');
    const board = parseLrMap(forPlay(map));
    expect(unreachableCities(board, CLASSIC_RULESET)).toEqual([]);
  });

  it('puts a shore town on the mainland side of water that blocks track', () => {
    // An island across a channel too wide to bridge; the town is a little nearer the island.
    const strait: GeoData = {
      ...geo,
      land: [[square(-10, 0, 10, 10)], [square(-10, -1, 10, -0.1)]],
      places: [['Big', 5, -6, 5_000_000, 'Islandia', 'West'], ['Shore', -0.1, -2, 900_000, 'Islandia', 'South']],
    };
    const { map } = generateRealMap(strait, { ...opts, box: { ...box, south: -3 }, cities: { major: 1, medium: 1, small: 0 } });
    const board = parseLrMap(forPlay(map));
    const shore = board.mileposts.find((m) => m.city?.name === 'Shore')!;
    expect(new GeoGrid(map.geo!).toLatLon(shore.coord.q, shore.coord.r).lat).toBeGreaterThan(0);
    expect(unreachableCities(board, CLASSIC_RULESET)).toEqual([]);
  });

  it('draws coast, lake, river and border lines inside the board', () => {
    const { map } = generateRealMap(geo, opts);
    const kinds = new Set(map.features!.map((f) => f.kind));
    expect([...kinds].sort()).toEqual(['border', 'coast', 'lake', 'river']);
    const qs = map.mileposts.map((m) => m.q);
    const rs = map.mileposts.map((m) => m.r);
    for (const f of map.features!) {
      for (let i = 0; i < f.path.length; i += 2) {
        expect(f.path[i]!).toBeGreaterThan(Math.min(...qs) - 2);
        expect(f.path[i]!).toBeLessThan(Math.max(...qs) + 2);
        expect(f.path[i + 1]!).toBeGreaterThan(Math.min(...rs) - 2);
        expect(f.path[i + 1]!).toBeLessThan(Math.max(...rs) + 2);
      }
    }
  });

  it('draws more rivers by rank from the detailed set, and fewer when spread out', () => {
    const small = [-8, 6, 8, 6].map((v) => v * 100);
    const detailed: GeoData = {
      ...geo,
      riverDetail: { rivers: [geo.rivers[0]!, [-8, 8, 8, 8].map((v) => v * 100), small], ranks: [2, 8, 11] },
    };
    expect(riversFor(detailed, undefined)).toBe(geo.rivers);
    expect(riversFor(geo, 12)).toBe(geo.rivers);
    expect(riversFor(detailed, 6)).toHaveLength(1);
    expect(riversFor(detailed, 9)).toHaveLength(2);
    expect(riversFor(detailed, 12)).toHaveLength(3);
    const rivers = (rank: number) =>
      generateRealMap(detailed, { ...opts, riverRank: rank }).map.features!.filter((f) => f.kind === 'river').length;
    expect(rivers(12)).toBeGreaterThan(rivers(6));
    expect(defaultRiverRank(15)).toBe(12);
    expect(defaultRiverRank(60)).toBe(9);
    expect(defaultRiverRank(120)).toBe(6);
  });

  it('shows gentle hills with local relief', () => {
    // Rolling ground everywhere, a little rougher in the east.
    const rolling = (lat: number, lon: number) => 200 + (lon > 3 ? 150 : 60) * Math.sin(lat * 40) * Math.sin(lon * 40);
    const hills = (relief: 'real' | 'local') =>
      generateRealMap(geo, { ...opts, spacingKm: 60, elevation: rolling, relief }).map.mileposts.filter(
        (m) => m.terrain === 'hill',
      ).length;
    expect(hills('real')).toBe(0);
    expect(hills('local')).toBeGreaterThan(0);
  });

  it('turns tiny islands into water and uses elevation for terrain', () => {
    const peak = (lat: number, lon: number) => (Math.hypot(lat - 7, lon + 5) < 1.5 ? 3000 * Math.random() : 100);
    const { map, warnings } = generateRealMap(geo, { ...opts, spacingKm: 60, elevation: peak });
    const grid = new GeoGrid(map.geo!);
    const speck = map.mileposts.filter((m) => {
      const { lat, lon } = grid.toLatLon(m.q, m.r);
      return lat > 13.9 && lon > 13.9;
    });
    expect(speck.every((m) => m.terrain === 'water')).toBe(true);
    expect(map.mileposts.some((m) => m.terrain === 'mountain' || m.terrain === 'alpine')).toBe(true);
    expect(warnings.some((w) => /elevation/.test(w))).toBe(false);
  });

  it('gives a valid playable map without water mileposts', () => {
    const { map } = generateRealMap(geo, opts);
    const board = parseLrMap(forPlay(map));
    expect(board.mileposts.every((m) => m.terrain !== 'water')).toBe(true);
    expect(board.mileposts.length).toBeGreaterThan(100);
  });

  it('refuses a grid that is too big', () => {
    expect(() => generateRealMap(geo, { ...opts, spacingKm: 5 })).toThrow(/farther apart/);
  });
});
