// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * Which cities track can never reach: worked out from the same rules
 * `BUILD_TRACK` uses for where track may go (adjacent mileposts on the board,
 * no water, no blocked water links, where new track may start, cities closed
 * to track), leaving out money, turns and disasters, which come and go.
 */

import type { Board, CitySize, Coord, Milepost, Ruleset } from './types.js';
import { coordKey, neighbors, segmentKey } from './grid.js';
import { buildCostInto, CLASSIC_RULESET } from './ruleset.js';
import { bridgeCrossings, trackLinkAt } from './crossings.js';
import { deckCities } from './demand.js';

export interface UnreachableCity {
  readonly name: string;
  readonly coord: Coord;
  readonly size: CitySize;
  /** The deck can ask for deliveries here: the map cannot be played fairly. */
  readonly inDeck: boolean;
  /** `error` for a city the deck names, else `warning`. */
  readonly severity: 'error' | 'warning';
  /** Why, in words, e.g. "cut off from every major city". */
  readonly reason: string;
}

/** Can track be built between these two neighbouring mileposts at all, under these rules? */
function linkOpen(board: Board, ruleset: Ruleset, a: Milepost, b: Milepost): boolean {
  if (a.terrain === 'water' || b.terrain === 'water') return false;
  const link = trackLinkAt(board, a.coord, b.coord);
  if (link?.water === 'blocked') return false;
  // A single segment dearer than a whole turn's budget can never be built.
  const fee = ruleset.riverCrossingCost ?? 0;
  const bridge = fee > 0 && bridgeCrossings(board).has(segmentKey(a.coord, b.coord)) ? fee : 0;
  const cheapest = Math.max(1, Math.min(buildCostInto(ruleset, a), buildCostInto(ruleset, b)));
  return cheapest + bridge + (link?.gradeCost ?? 0) <= ruleset.buildBudgetPerTurn;
}

/** Does this ruleset shut a city to all track (an entry limit of zero)? */
function closedToTrack(ruleset: Ruleset, m: Milepost): boolean {
  const size = m.city?.size;
  if (!size || size === 'major') return false;
  return ruleset.cityEntryLimit?.[size] === 0 || ruleset.maxOwnSegmentsIntoCity === 0;
}

/**
 * Every city on the board that no player could ever lay track into, under
 * `ruleset` (classic rules by default: new track starts from major cities).
 * Ignores money, per-turn budgets and other players' track. Cities the deck
 * can name (see `deckCities`) are errors; the rest are warnings.
 */
export function unreachableCities(board: Board, ruleset: Ruleset = CLASSIC_RULESET): UnreachableCity[] {
  const at = new Map<string, Milepost>();
  for (const m of board.mileposts) at.set(coordKey(m.coord), m);
  const open = (m: Milepost): boolean => m.terrain !== 'water' && !closedToTrack(ruleset, m);

  // Where new track may start: major cities in classic rules, any city otherwise.
  const starts =
    ruleset.buildFrom === 'major-city'
      ? board.mileposts.filter((m) => m.city?.size === 'major')
      : board.mileposts.filter((m) => m.city);

  // Flood out from every start along links that can be built. A city is
  // reached when some segment into it can be built from reached ground.
  const reached = new Set<string>();
  const stack: Milepost[] = [];
  for (const s of starts) {
    if (!open(s)) continue;
    const k = coordKey(s.coord);
    if (reached.has(k)) continue;
    // A start with no buildable link at all reaches nothing, not even itself.
    const hasLink = neighbors(s.coord).some((c) => {
      const n = at.get(coordKey(c));
      return n !== undefined && open(n) && linkOpen(board, ruleset, s, n);
    });
    if (!hasLink) continue;
    reached.add(k);
    stack.push(s);
  }
  while (stack.length > 0) {
    const m = stack.pop()!;
    for (const c of neighbors(m.coord)) {
      const k = coordKey(c);
      if (reached.has(k)) continue;
      const n = at.get(k);
      if (!n || !open(n) || !linkOpen(board, ruleset, m, n)) continue;
      reached.add(k);
      stack.push(n);
    }
  }

  // Which cities the deck can name costs a search per good: only look when needed.
  let named: Set<string> | null = null;
  const out: UnreachableCity[] = [];
  for (const m of board.mileposts) {
    const city = m.city;
    if (!city || reached.has(coordKey(m.coord))) continue;
    let reason: string;
    if (m.terrain === 'water') reason = 'it is on water';
    else if (closedToTrack(ruleset, m)) reason = `these rules let no track into a ${city.size} city`;
    else if (
      !neighbors(m.coord).some((c) => {
        const n = at.get(coordKey(c));
        return n !== undefined && open(n) && linkOpen(board, ruleset, m, n);
      })
    ) {
      reason = 'no track can be built to any milepost next to it';
    } else if (starts.length === 0) {
      reason = ruleset.buildFrom === 'major-city' ? 'there is no major city to build from' : 'there is no city to build from';
    } else {
      reason = ruleset.buildFrom === 'major-city' ? 'it is cut off from every major city' : 'it is cut off';
    }
    named ??= deckCities(board);
    const inDeck = named.has(city.name);
    out.push({ name: city.name, coord: m.coord, size: city.size, inDeck, severity: inDeck ? 'error' : 'warning', reason });
  }
  return out;
}
