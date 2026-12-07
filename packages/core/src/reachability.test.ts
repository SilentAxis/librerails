// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import { unreachableCities } from './reachability.js';
import { CLASSIC_RULESET, HOUSE_RULESET } from './ruleset.js';
import type { Board, BoardDemand, City, CitySize, Milepost, Terrain, TrackLink } from './types.js';

const city = (name: string, size: CitySize, produces: string[] = []): City => ({
  name,
  size,
  produces,
  great: size === 'major',
});

/**
 * A one-row board, q = 0…n-1 on r = 0, from a string: `.` plain, `~` water,
 * `M` mountain, and letters for cities (upper case major, lower case small).
 */
function strip(row: string, extra: Partial<Board> = {}): Board {
  const mileposts: Milepost[] = [...row].map((ch, q) => {
    const terrain: Terrain = ch === '~' ? 'water' : ch === 'M' ? 'mountain' : 'plain';
    const m: Milepost = { coord: { q, r: 0 }, terrain };
    if (/[A-Z]/.test(ch)) return { ...m, city: city(ch, 'major', [`${ch}-goods`]) };
    if (/[a-z]/.test(ch)) return { ...m, city: city(ch, 'small', [`${ch}-goods`]) };
    return m;
  });
  return { id: 'strip', name: 'Strip', mileposts, ...extra };
}

const link = (q: number, water: TrackLink['water'], gradeCost?: number): TrackLink => ({
  a: { q, r: 0 },
  b: { q: q + 1, r: 0 },
  ...(water ? { water } : {}),
  ...(gradeCost ? { gradeCost } : {}),
});

const names = (b: Board, rules = CLASSIC_RULESET) => unreachableCities(b, rules).map((u) => u.name);

describe('unreachableCities', () => {
  it('finds nothing when every city joins a major city over land', () => {
    expect(unreachableCities(strip('A..b..c.M.d'), CLASSIC_RULESET)).toEqual([]);
  });

  it('finds a town cut off by water', () => {
    const board = strip('A..b.~~.c.');
    const [u, ...rest] = unreachableCities(board, CLASSIC_RULESET);
    expect(rest).toEqual([]);
    expect(u).toMatchObject({ name: 'c', size: 'small', coord: { q: 8, r: 0 }, reason: 'it is cut off from every major city' });
  });

  it('finds a town behind a link that open water blocks', () => {
    const board = strip('A..b.c..', { trackLinks: [link(4, 'blocked')] });
    expect(names(board)).toEqual(['c']);
    // A link that is only bridged still lets track through.
    expect(names(strip('A..b.c..', { trackLinks: [link(4, 'bridge')] }))).toEqual([]);
  });

  it('finds a town whose every link is blocked, and says so', () => {
    const board = strip('A.b', { trackLinks: [link(1, 'blocked')] });
    expect(unreachableCities(board, CLASSIC_RULESET)).toMatchObject([
      { name: 'b', reason: 'no track can be built to any milepost next to it' },
    ]);
  });

  it('finds a city on water', () => {
    const board: Board = {
      ...strip('A..'),
      mileposts: [...strip('A..').mileposts, { coord: { q: 3, r: 0 }, terrain: 'water', city: city('wet', 'small') }],
    };
    expect(unreachableCities(board, CLASSIC_RULESET)).toMatchObject([{ name: 'wet', reason: 'it is on water' }]);
  });

  it('treats a link that costs more than a whole turn of building as blocked', () => {
    const budget = CLASSIC_RULESET.buildBudgetPerTurn;
    expect(names(strip('A.b', { trackLinks: [link(1, undefined, budget)] }))).toEqual(['b']);
    expect(names(strip('A.b', { trackLinks: [link(1, undefined, 2)] }))).toEqual([]);
  });

  it('builds from major cities in classic rules, from any city in house rules', () => {
    const board = strip('A..~~b..c');
    expect(names(board, CLASSIC_RULESET)).toEqual(['b', 'c']);
    // House rules let a first track start at any city, so b and c are reachable from each other.
    expect(names(board, HOUSE_RULESET)).toEqual([]);
    // A lone city with no land next to it is never reachable.
    expect(names(strip('A..~d~'), HOUSE_RULESET)).toEqual(['d']);
  });

  it('says why when there is no major city to start from', () => {
    expect(unreachableCities(strip('a..b'), CLASSIC_RULESET)[0]?.reason).toBe('there is no major city to build from');
  });

  it('makes a cut-off city the deck asks for an error, and any other a warning', () => {
    const base = strip('A..b.~~.c.d');
    // Generated deck: c and d each lack goods made elsewhere, so the deck can name them.
    expect(unreachableCities(base, CLASSIC_RULESET).map((u) => [u.name, u.severity, u.inDeck])).toEqual([
      ['c', 'error', true],
      ['d', 'error', true],
    ]);
    // Written cards only: just the cities on them count.
    const written: BoardDemand = { cards: [{ id: 'k1', offers: [{ commodity: 'A-goods', city: 'c', payout: 20 }] }] };
    expect(unreachableCities({ ...base, demand: written }, CLASSIC_RULESET).map((u) => [u.name, u.severity])).toEqual([
      ['c', 'error'],
      ['d', 'warning'],
    ]);
    // Written cards plus generated ones: every city the generator could name counts too.
    const both: BoardDemand = { ...written, generate: { size: 10 } };
    expect(unreachableCities({ ...base, demand: both }, CLASSIC_RULESET).map((u) => u.severity)).toEqual([
      'error',
      'error',
    ]);
  });
});
