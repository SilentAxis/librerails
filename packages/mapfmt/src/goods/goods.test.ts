// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import { GOODS, goodsInfo } from './catalog.js';
import { PRODUCING_AREAS } from './regions.js';
import { areasAround, distanceKm, mergeGoods, suggestGoods } from './suggest.js';

describe('merging suggestions', () => {
  it('keeps the first list first, without repeats, up to the limit', () => {
    expect(mergeGoods(['Nickel', 'Copper'], ['Copper', 'Timber', 'Gold'], 3)).toEqual(['Nickel', 'Copper', 'Timber']);
    expect(mergeGoods([], ['Wheat'], 2)).toEqual(['Wheat']);
  });
});

describe('the regional goods table', () => {
  it('only uses goods from the catalogue, with sane places', () => {
    for (const a of PRODUCING_AREAS) {
      expect(a.goods.length, a.name).toBeGreaterThan(0);
      for (const g of a.goods) expect(goodsInfo(g), `${a.name}: ${g}`).toBeDefined();
      expect(Math.abs(a.lat), a.name).toBeLessThanOrEqual(90);
      expect(Math.abs(a.lon), a.name).toBeLessThanOrEqual(180);
      expect(a.radiusKm, a.name).toBeGreaterThan(0);
    }
  });

  it('has unique names, in the table and in the catalogue', () => {
    expect(new Set(PRODUCING_AREAS.map((a) => a.name)).size).toBe(PRODUCING_AREAS.length);
    expect(new Set(GOODS.map((g) => g.name)).size).toBe(GOODS.length);
  });

  it('uses every good in the catalogue somewhere', () => {
    const used = new Set(PRODUCING_AREAS.flatMap((a) => a.goods));
    expect(GOODS.filter((g) => !used.has(g.name)).map((g) => g.name)).toEqual([]);
  });
});

describe('suggestGoods', () => {
  it('measures distance on the globe', () => {
    // Paris to London is about 344 km.
    expect(distanceKm(48.857, 2.352, 51.507, -0.128)).toBeGreaterThan(330);
    expect(distanceKm(48.857, 2.352, 51.507, -0.128)).toBeLessThan(360);
  });

  it('suggests what a region is known for', () => {
    expect(suggestGoods(41.59, -93.62)).toContain('Corn'); // Des Moines
    expect(suggestGoods(37.35, -81.6)).toContain('Coal'); // southern West Virginia
    expect(suggestGoods(53.55, -113.49)).toContain('Oil'); // Edmonton
    expect(suggestGoods(44.84, -0.58)).toContain('Wine'); // Bordeaux
    expect(suggestGoods(-23.7, 133.88)).toContain('Cattle'); // Alice Springs
  });

  it('puts the most specific area first', () => {
    // Pittsburgh lies in its own small area and on the edge of bigger ones.
    expect(suggestGoods(40.44, -79.99)[0]).toBe('Steel');
  });

  it('stops at the limit and never repeats a good', () => {
    const goods = suggestGoods(41.85, -87.65, 5);
    expect(goods.length).toBeLessThanOrEqual(5);
    expect(new Set(goods).size).toBe(goods.length);
    expect(suggestGoods(41.85, -87.65, 1)).toHaveLength(1);
  });

  it('falls back to a nearby area, and gives nothing in the open sea', () => {
    const areas = [{ name: 'Test', lat: 0, lon: 0, radiusKm: 100, goods: ['Fish'] }];
    expect(suggestGoods(0, 1.1, 3, areas)).toEqual(['Fish']); // ~122 km: just outside
    expect(areasAround(0, 1.1, areas)).toHaveLength(1);
    expect(suggestGoods(0, 3, 3, areas)).toEqual([]);
    expect(suggestGoods(-40, -30)).toEqual([]); // South Atlantic
  });
});
