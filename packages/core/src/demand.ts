// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import type { Board, DemandCard, DemandOffer } from './types.js';
import { nextInt, seedRng, type RngState } from './rng.js';

export interface DemandDeckOptions {
  readonly seed?: number;
  /** Offers printed on each demand card. */
  readonly offersPerCard?: number;
  /** Number of cards in the generated deck. */
  readonly size?: number;
  /** Payout range per offer (inclusive-ish), before rounding. */
  readonly minPayout?: number;
  readonly maxPayout?: number;
}

interface CommodityInfo {
  readonly commodity: string;
  /** City names that produce it. */
  readonly sources: readonly string[];
}

/**
 * Build a deterministic deck of demand cards from a board's cities and the
 * commodities they produce. Each offer asks for a commodity to be delivered to
 * a city that does NOT already produce it (so it's a real haul). Deterministic
 * for a given board + seed, which keeps games replayable.
 */
export function generateDemandDeck(board: Board, opts: DemandDeckOptions = {}): DemandCard[] {
  const offersPerCard = opts.offersPerCard ?? 3;
  const size = opts.size ?? 24;
  const minPayout = opts.minPayout ?? 10;
  const maxPayout = opts.maxPayout ?? 48;

  const cities = board.mileposts.flatMap((m) => (m.city ? [m.city] : []));
  const cityNames = cities.map((c) => c.name);

  // commodity -> producing city names
  const byCommodity = new Map<string, string[]>();
  for (const c of cities) {
    for (const commodity of c.produces) {
      const list = byCommodity.get(commodity) ?? [];
      list.push(c.name);
      byCommodity.set(commodity, list);
    }
  }
  const commodities: CommodityInfo[] = [...byCommodity.entries()].map(([commodity, sources]) => ({
    commodity,
    sources,
  }));

  if (commodities.length === 0 || cityNames.length === 0) return [];

  let state: RngState = seedRng(opts.seed ?? 1);
  const pick = <T>(arr: readonly T[]): T => {
    const r = nextInt(state, arr.length);
    state = r.state;
    return arr[r.value]!;
  };

  const cards: DemandCard[] = [];
  for (let i = 0; i < size; i++) {
    const offers: DemandOffer[] = [];
    for (let j = 0; j < offersPerCard; j++) {
      const info = pick(commodities);
      // Prefer a destination that does not already produce the commodity.
      const candidates = cityNames.filter((n) => !info.sources.includes(n));
      const city = pick(candidates.length > 0 ? candidates : cityNames);
      const span = Math.max(1, maxPayout - minPayout);
      const r = nextInt(state, span + 1);
      state = r.state;
      const payout = minPayout + r.value;
      offers.push({ commodity: info.commodity, city, payout });
    }
    cards.push({ id: `d${i + 1}`, offers });
  }
  return cards;
}
