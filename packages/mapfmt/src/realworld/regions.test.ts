// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import type { GeoData } from './geodata.js';
import { generateRealMap, GeoGrid, keptShare } from './generate.js';
import { boxAround, picksToPolys, readRegions, regionAt, regionParts, regionsNear, type RegionData } from './regions.js';

/** A square ring, packed (degrees × 100). */
const square = (w: number, s: number, e: number, n: number): number[] =>
  [w, s, e, s, e, n, w, n, w, s].map((v) => v * 100);

/** An island from 10°W to 10°E, 0° to 10°N. */
const geo: GeoData = {
  scale: 100,
  land: [[square(-10, 0, 10, 10)]],
  lakes: [],
  rivers: [],
  borders: [],
  states: [],
  places: [
    ['Westport', 5, -6, 5_000_000, 'Islandia', 'West'],
    ['Eastport', 5, 6, 5_000_000, 'Islandia', 'East'],
    ['Westvale', 2, -3, 900_000, 'Islandia', 'West'],
    ['Eastvale', 8, 4, 900_000, 'Islandia', 'East'],
  ],
};

/** West and East split the island at 0°; West also has an islet near it and one far away. */
const data: RegionData = {
  scale: 100,
  countries: [['Islandia', 'ISL', [[square(-10, 0, 10, 10)]]]],
  states: [
    ['West', 'ISL', 'State', [[square(-10, 0, 0, 10)], [square(-12, 4, -11, 5)], [square(40, 40, 41, 41)]]],
    ['East', 'ISL', 'State', [[square(0, 0, 10, 10)]]],
    ['East', 'ISL', 'State', [[square(60, 60, 61, 61)]]],
  ],
};

describe('regions', () => {
  const regions = readRegions(data);

  it('reads countries and states with unique ids', () => {
    expect(regions.countries.map((c) => c.id)).toEqual(['ISL']);
    expect(regions.states.map((s) => s.id)).toEqual(['ISL/West', 'ISL/East', 'ISL/East 2']);
    expect(regions.countryName.get('ISL')).toBe('Islandia');
  });

  it('finds the region at a place', () => {
    expect(regionAt(regions.states, 5, -5)?.name).toBe('West');
    expect(regionAt(regions.states, 5, 5)?.id).toBe('ISL/East');
    expect(regionAt(regions.states, 20, 20)).toBeNull();
    expect(regionAt(regions.countries, 5, 5)?.name).toBe('Islandia');
  });

  it('takes the parts that belong together, not far-off ones', () => {
    const west = regions.states[0]!;
    expect(regionParts(west, { lat: 5, lon: -5 })).toEqual([0, 1]);
    expect(regionParts(west, { lat: 40.5, lon: 40.5 })).toEqual([2]);
    expect(regionParts(west)).toEqual([0, 1]); // around the biggest part
    const box = boxAround([{ region: west, parts: [0, 1] }], 0)!;
    expect(box).toEqual({ west: -12, east: 0, south: 0, north: 10 });
    expect(regionsNear(regions.states, box, new Set(['ISL/West'])).map((r) => r.id)).toEqual(['ISL/East']);
  });

  it('cuts a map to the picked regions', () => {
    const west = regions.states[0]!;
    const east = regions.states[1]!;
    const within = picksToPolys([{ region: west, parts: [0, 1] }])!;
    const without = picksToPolys([{ region: east, parts: [0] }])!;
    const box = { south: -1, west: -11, north: 11, east: 11 };
    const opts = { id: 'w', name: 'West', box, spacingKm: 60, within, without };
    const { map, warnings } = generateRealMap(geo, opts);
    const grid = new GeoGrid(map.geo!);
    const land = map.mileposts.filter((m) => m.terrain !== 'water');
    expect(land.length).toBeGreaterThan(50);
    // Land reaches the cut (within half a milepost) but not past it.
    for (const m of land) expect(grid.toLatLon(m.q, m.r).lon).toBeLessThan(0.6);
    // The sea around is kept.
    expect(map.mileposts.some((m) => m.terrain === 'water')).toBe(true);
    const cities = land.flatMap((m) => (m.city ? [m.city.name] : []));
    expect(cities).toContain('Westport');
    expect(cities.some((c) => c.startsWith('East'))).toBe(false);
    expect(warnings.some((w) => /outside the picked regions/.test(w))).toBe(true);
    // About half the box's land is cut; all the sea is kept.
    const share = keptShare(geo, box, within);
    expect(share).toBeGreaterThan(0.45);
    expect(share).toBeLessThan(0.65);
    expect(keptShare(geo, box)).toBe(1);
  });

  it('refuses a cut that leaves no land in the box', () => {
    const far = picksToPolys([{ region: regions.states[0]!, parts: [2] }])!;
    const box = { south: -1, west: -11, north: 11, east: 11 };
    expect(() => generateRealMap(geo, { id: 'x', name: 'X', box, spacingKm: 60, within: far })).toThrow(/picked regions/);
  });
});
