// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import type { Board } from './types.js';
import { buildDemandDeck, generateDemandDeck, landDistances, payoutFor } from './demand.js';

const board: Board = {
  id: 'b',
  name: 'B',
  mileposts: [
    { coord: { q: 0, r: 0 }, terrain: 'plain', city: { name: 'A', size: 'major', produces: ['steel'], great: true } },
    { coord: { q: 1, r: 0 }, terrain: 'plain', city: { name: 'B', size: 'medium', produces: ['grain'], great: false } },
    { coord: { q: 2, r: 0 }, terrain: 'plain', city: { name: 'C', size: 'small', produces: ['cattle'], great: false } },
  ],
};

const PRODUCER: Record<string, string> = { steel: 'A', grain: 'B', cattle: 'C' };

describe('generateDemandDeck', () => {
  it('generates the requested number of cards, each with offers', () => {
    const deck = generateDemandDeck(board, { seed: 1, size: 10, offersPerCard: 3 });
    expect(deck).toHaveLength(10);
    for (const card of deck) {
      expect(card.offers).toHaveLength(3);
      for (const o of card.offers) {
        expect(['steel', 'grain', 'cattle']).toContain(o.commodity);
        expect(['A', 'B', 'C']).toContain(o.city);
        expect(o.payout).toBeGreaterThan(0);
      }
    }
  });

  it('is deterministic for a given seed', () => {
    expect(generateDemandDeck(board, { seed: 5 })).toEqual(generateDemandDeck(board, { seed: 5 }));
  });

  it('differs for different seeds', () => {
    const a = JSON.stringify(generateDemandDeck(board, { seed: 1 }));
    const b = JSON.stringify(generateDemandDeck(board, { seed: 2 }));
    expect(a).not.toEqual(b);
  });

  it('never routes a commodity to its own sole producer', () => {
    const deck = generateDemandDeck(board, { seed: 3, size: 40 });
    for (const card of deck) {
      for (const o of card.offers) {
        expect(o.city).not.toEqual(PRODUCER[o.commodity]);
      }
    }
  });

  it('returns an empty deck when the board has no commodities', () => {
    const empty: Board = { id: 'e', name: 'E', mileposts: [{ coord: { q: 0, r: 0 }, terrain: 'plain' }] };
    expect(generateDemandDeck(empty)).toEqual([]);
  });
});

/** A row of land q=0..length-1; cities at the given q's. */
function row(length: number, cities: Record<number, { name: string; produces: string[] }>, gaps: number[] = []): Board {
  return {
    id: 'row',
    name: 'Row',
    mileposts: Array.from({ length }, (_, q) => q)
      .filter((q) => !gaps.includes(q))
      .map((q) => ({
        coord: { q, r: 0 },
        terrain: 'plain' as const,
        ...(cities[q] ? { city: { name: cities[q]!.name, size: 'small' as const, produces: cities[q]!.produces, great: false } } : {}),
      })),
  };
}

describe('payouts by distance', () => {
  const line = row(31, {
    0: { name: 'Mine', produces: ['coal'] },
    5: { name: 'Near', produces: [] },
    30: { name: 'Far', produces: [] },
  });

  it('pays more for a long haul than a short one', () => {
    const deck = generateDemandDeck(line, { seed: 7, size: 60, offersPerCard: 1 });
    const near = deck.flatMap((c) => c.offers).filter((o) => o.city === 'Near');
    const far = deck.flatMap((c) => c.offers).filter((o) => o.city === 'Far');
    expect(near.length).toBeGreaterThan(0);
    expect(far.length).toBeGreaterThan(0);
    expect(Math.max(...near.map((o) => o.payout))).toBeLessThan(Math.min(...far.map((o) => o.payout)));
    for (const o of [...near, ...far]) {
      expect(o.payout).toBeGreaterThanOrEqual(10);
      expect(o.payout).toBeLessThanOrEqual(48);
    }
  });

  it('suggests a payout for a written card', () => {
    const near = payoutFor(line, 'coal', 'Near')!;
    const far = payoutFor(line, 'coal', 'Far')!;
    expect(near).toBeLessThan(far);
    expect(far).toBeLessThanOrEqual(48);
    expect(payoutFor(line, 'coal', 'Far', { perMilepost: 2, minPayout: 1 })).toBe(60);
    expect(payoutFor(line, 'coal', 'Mine')).toBeUndefined();
    expect(payoutFor(line, 'gold', 'Far')).toBeUndefined();
  });

  it('can pay a fixed rate per milepost', () => {
    const deck = generateDemandDeck(line, { seed: 2, size: 30, offersPerCard: 1, perMilepost: 2, minPayout: 1 });
    for (const o of deck.flatMap((c) => c.offers)) {
      const d = o.city === 'Near' ? 5 : 30;
      expect(o.payout).toBeGreaterThanOrEqual(Math.round(2 * d * 0.9));
      expect(o.payout).toBeLessThanOrEqual(Math.round(2 * d * 1.1));
    }
  });

  it('measures over land, not across water', () => {
    // A gap in the row: no land route, so the straight line is used, stretched.
    const split = row(12, { 0: { name: 'Mine', produces: ['coal'] }, 11: { name: 'Port', produces: [] } }, [5]);
    expect(landDistances(split, [{ q: 0, r: 0 }]).has('11,0')).toBe(false);
    expect(landDistances(line, [{ q: 0, r: 0 }]).get('30,0')).toBe(30);
    expect(generateDemandDeck(split, { seed: 1, size: 3 }).length).toBe(3);
  });

  it('prefers hauls of three or more mileposts', () => {
    const b = row(10, {
      0: { name: 'Farm', produces: ['corn'] },
      1: { name: 'Next', produces: [] },
      9: { name: 'Town', produces: [] },
    });
    const offers = generateDemandDeck(b, { seed: 4, size: 20 }).flatMap((c) => c.offers);
    expect(offers.every((o) => o.city === 'Town')).toBe(true);
  });

  it('asks for different goods on one card when it can', () => {
    for (const card of generateDemandDeck(board, { seed: 9, size: 20, offersPerCard: 3 })) {
      expect(new Set(card.offers.map((o) => o.commodity)).size).toBe(3);
    }
  });
});

describe('buildDemandDeck', () => {
  const written = [
    { id: 'g1', offers: [{ commodity: 'steel', city: 'C', payout: 30 }] },
    { id: 'x', offers: [{ commodity: 'grain', city: 'A', payout: 20 }] },
  ];

  it('generates a deck of the default size for a map without a card set', () => {
    expect(buildDemandDeck(board, 1, 30)).toHaveLength(30);
  });

  it('uses only the written cards when the map gives no generator settings', () => {
    expect(buildDemandDeck({ ...board, demand: { cards: written } }, 1, 30)).toEqual(written);
  });

  it('tops written cards up to the generated size, with unique ids', () => {
    const deck = buildDemandDeck({ ...board, demand: { cards: written, generate: { size: 10 } } }, 1, 30);
    expect(deck).toHaveLength(10);
    expect(deck.slice(0, 2)).toEqual(written);
    expect(new Set(deck.map((c) => c.id)).size).toBe(10);
  });

  it('follows the map generator settings', () => {
    const deck = buildDemandDeck({ ...board, demand: { generate: { size: 5, offersPerCard: 2 } } }, 1, 30);
    expect(deck).toHaveLength(5);
    expect(deck.every((c) => c.offers.length === 2)).toBe(true);
  });
});
