// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import { climateAt, treeLineAt } from './climate.js';
import { withClimate } from './generate.js';

describe('climate', () => {
  it.each([
    ['Timbuktu', 16.8, -3.0, 'hot-desert'],
    ['Cairo', 30.0, 31.2, 'hot-desert'],
    ['Riyadh', 24.7, 46.7, 'hot-desert'],
    ['Phoenix', 33.4, -112.1, 'hot-desert'],
    ['Las Vegas', 36.2, -115.1, 'hot-desert'],
    ['Alice Springs', -23.7, 133.9, 'hot-desert'],
    ['Dalanzadgad (Gobi)', 43.6, 104.4, 'cold-desert'],
    ['Reno', 39.5, -119.8, 'cold-desert'],
    ['Bukhara', 39.8, 64.4, 'cold-desert'],
    ['Utqiagvik', 71.3, -156.8, 'tundra'],
    ['Iqaluit', 63.7, -68.5, 'tundra'],
    ['Murmansk', 69.0, 33.1, 'tundra'],
    ['Nuuk', 64.2, -51.7, 'tundra'],
    ['Paris', 48.9, 2.35, null],
    ['Los Angeles', 34.05, -118.25, null],
    ['Beijing', 39.9, 116.4, null],
    ['Dakar', 14.7, -17.4, null],
    ['Algiers', 36.75, 3.06, null],
    ['Tehran', 35.7, 51.4, null],
    ['Salt Lake City', 40.76, -111.9, null],
    ['Ulaanbaatar', 47.9, 106.9, null],
    ['Anchorage', 61.2, -149.9, null],
    ['Oslo', 59.9, 10.75, null],
    ['Tromsø', 69.65, 18.96, null],
    ['Yakutsk', 62.0, 129.7, null],
    ['Perth', -31.95, 115.9, null],
    ['Ushuaia', -54.8, -68.3, null],
  ] as const)('%s', (_name, lat, lon, want) => {
    expect(climateAt(lat, lon)).toBe(want);
  });

  it('follows the tree line between its points', () => {
    expect(treeLineAt(-180)).toBe(64);
    expect(treeLineAt(0)).toBe(70);
    expect(treeLineAt(-89.5)).toBeCloseTo(56.75, 6);
  });

  it('lays climate over the terrain from elevation', () => {
    expect(withClimate('plain', 'hot-desert')).toBe('hot-desert');
    expect(withClimate('hill', 'hot-desert')).toBe('hot-desert');
    expect(withClimate('hill', 'tundra')).toBe('tundra');
    expect(withClimate('mountain', 'tundra')).toBe('mountain');
    expect(withClimate('water', 'tundra')).toBe('water');
    expect(withClimate('plain', null)).toBe('plain');
  });
});
