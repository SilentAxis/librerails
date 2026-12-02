// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import type { Board } from './types.js';
import { generateDemandDeck } from './demand.js';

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
