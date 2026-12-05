// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import { parseLrMap, serializeBoard } from '../lrmap.js';
import { forPlay, generateRealMap, GeoGrid } from './generate.js';
import { geographicLink } from './trackGeography.js';

const a = { q: 0, r: 0 };
const b = { q: 1, r: 0 };
const grid = new GeoGrid({ lat0: 0, lon0: 0, spacingKm: 24, originQ: 0, originR: 0 });

describe('generated track geography', () => {
  it('allows a narrow bridge and blocks open water between adjacent land mileposts', () => {
    const outsideWater = (width: number) => (lat: number, lon: number) =>
      Math.abs(grid.fromLatLon(lat, lon).q - 0.5) > width / 2;
    expect(geographicLink(a, b, grid, outsideWater(0.1), undefined)?.water).toBe('bridge');
    expect(geographicLink(a, b, grid, outsideWater(0.5), undefined)?.water).toBe('blocked');
  });

  it('charges for a steep slope between two level endpoints', () => {
    const ridge = (lat: number, lon: number) => 400 * (1 - Math.abs(2 * grid.fromLatLon(lat, lon).q - 1));
    expect(geographicLink(a, b, grid, () => true, ridge)?.gradeCost).toBe(2);
    expect(geographicLink(a, b, grid, () => true, () => 300)).toBeUndefined();
  });

  it('makes documented James Bay lowland costly even with flat elevation and preserves it on export', () => {
    const geo = {
      scale: 100,
      land: [[[-8400, 5050, -8100, 5050, -8100, 5250, -8400, 5250, -8400, 5050]]],
      lakes: [], rivers: [], borders: [], states: [], places: [],
    };
    const { map } = generateRealMap(geo, {
      id: 'lowland', name: 'Lowland', spacingKm: 25,
      box: { south: 50.6, west: -83.8, north: 52.4, east: -81.2 }, elevation: () => 20,
    });
    const board = parseLrMap(forPlay(map));
    expect(board.mileposts.some((m) => m.terrain === 'wetland')).toBe(true);
    expect(map.attribution).toContain('Geospatial Ontario');
    expect(parseLrMap(serializeBoard(board))).toEqual(board);
  });
});
