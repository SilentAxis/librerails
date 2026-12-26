// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import { latitudeAt } from '@librerails/core';
import { LRMAP_FORMAT, parseLrMap, serializeBoard } from './lrmap.js';
import { GeoGrid } from './realworld/generate.js';

const doc = {
  format: LRMAP_FORMAT,
  version: 1,
  id: 'demo',
  name: 'Demo',
  mileposts: [
    { q: 0, r: 0, terrain: 'plain', city: { name: 'A', size: 'major', produces: ['steel'], great: true } },
    { q: 1, r: 0, terrain: 'mountain' },
  ],
};

describe('lrmap', () => {
  it('parses a valid document into a Board', () => {
    const board = parseLrMap(doc);
    expect(board.id).toBe('demo');
    expect(board.mileposts).toHaveLength(2);
    expect(board.mileposts[0]!.city?.name).toBe('A');
    expect(board.mileposts[1]!.terrain).toBe('mountain');
  });

  it('round-trips through serializeBoard', () => {
    const board = parseLrMap(doc);
    const again = parseLrMap(serializeBoard(board));
    expect(again).toEqual(board);
  });

  it("keeps a real map's place on the globe, and drops a broken one", () => {
    const geo = { lat0: -6.4, lon0: 21.2, spacingKm: 29, originQ: 66, originR: 52 };
    const board = parseLrMap({ ...doc, geo });
    expect(board.geo).toEqual(geo);
    expect(parseLrMap(serializeBoard(board))).toEqual(board);
    expect(parseLrMap({ ...doc, geo: { ...geo, lat0: 'north' } }).geo).toBeUndefined();
    expect(parseLrMap(doc).geo).toBeUndefined();
  });

  it('agrees with the engine on latitude', () => {
    for (const lat0 of [-41, -6.4, 0, 52, 78]) {
      const geo = { lat0, lon0: 21.2, spacingKm: 29, originQ: 66, originR: 52 };
      const board = parseLrMap({ ...doc, geo });
      for (const [q, r] of [[66, 52], [0, 0], [10, 90], [120, 5]] as const) {
        expect(latitudeAt(board, { q, r })).toBeCloseTo(new GeoGrid(geo).toLatLon(q, r).lat, 6);
      }
    }
    expect(latitudeAt(parseLrMap(doc), { q: 0, r: 0 })).toBeNull();
  });

  it('rejects malformed input', () => {
    expect(() => parseLrMap({ format: 'nope' })).toThrow();
    expect(() => parseLrMap({ format: LRMAP_FORMAT, version: 1, id: 'x', name: 'y', mileposts: [{ q: 0 }] })).toThrow();
  });

  describe('card sets', () => {
    const withCity = {
      ...doc,
      mileposts: [...doc.mileposts, { q: 2, r: 0, terrain: 'plain', city: { name: 'B', size: 'small', produces: ['wool'] } }],
    };
    const card = { id: 'c1', offers: [{ commodity: 'steel', city: 'B', payout: 22 }] };

    it('reads written cards and generator settings, and writes them back', () => {
      const board = parseLrMap({ ...withCity, demand: { cards: [card], generate: { size: 30, perMilepost: 1.5 } } });
      expect(board.demand).toEqual({ cards: [card], generate: { size: 30, perMilepost: 1.5 } });
      expect(parseLrMap(serializeBoard(board))).toEqual(board);
    });

    it('leaves the card set out when the map has none', () => {
      expect(parseLrMap(doc).demand).toBeUndefined();
      expect(serializeBoard(parseLrMap(doc))).not.toHaveProperty('demand');
    });

    it('rejects cards that could never be met', () => {
      const bad = (offer: object) => ({ ...withCity, demand: { cards: [{ id: 'c1', offers: [offer] }] } });
      expect(() => parseLrMap(bad({ commodity: 'steel', city: 'Nowhere', payout: 9 }))).toThrow(/no city/);
      expect(() => parseLrMap(bad({ commodity: 'gold', city: 'B', payout: 9 }))).toThrow(/no city on this map produces/);
      expect(() => parseLrMap(bad({ commodity: 'steel', city: 'B', payout: 0 }))).toThrow(/payout/);
      expect(() => parseLrMap({ ...withCity, demand: { cards: [card, card] } })).toThrow(/two cards/);
      expect(() => parseLrMap({ ...withCity, demand: {} })).toThrow(/cards or generate/);
    });

    it('rejects bad generator settings', () => {
      const gen = (g: object) => ({ ...withCity, demand: { generate: g } });
      expect(() => parseLrMap(gen({ size: 0 }))).toThrow(/size/);
      expect(() => parseLrMap(gen({ offersPerCard: 9 }))).toThrow(/offersPerCard/);
      expect(() => parseLrMap(gen({ minPayout: 50, maxPayout: 20 }))).toThrow(/above/);
      expect(() => parseLrMap(gen({ perMilepost: -1 }))).toThrow(/positive/);
    });
  });
});
