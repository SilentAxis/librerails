// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { describe, expect, it } from 'vitest';
import { forPlay } from '@librerails/mapfmt';
import {
  blankMap,
  checkMap,
  disk,
  dropBrokenOffers,
  fillGrid,
  newCityName,
  openMapFile,
  paintTerrain,
  setCity,
  slug,
  viewBoard,
} from './mapEdit';

const city = (name: string, produces: string[] = ['Coal'], size: 'small' | 'major' = 'small') => ({ name, size, produces });

describe('map edits', () => {
  it('makes a blank sea, and paints land into it', () => {
    const doc = blankMap(6, 4, 'Sea', 'sea');
    expect(doc.mileposts).toHaveLength(24);
    expect(doc.mileposts.every((m) => m.terrain === 'water')).toBe(true);
    const painted = paintTerrain(doc, disk({ q: 2, r: 1 }, 1), 'plain');
    expect(painted.mileposts.filter((m) => m.terrain === 'plain')).toHaveLength(7);
    expect(paintTerrain(painted, [{ q: 2, r: 1 }], 'plain')).toBe(painted); // nothing changed
  });

  it('counts a disk of mileposts', () => {
    expect(disk({ q: 0, r: 0 }, 0)).toHaveLength(1);
    expect(disk({ q: 0, r: 0 }, 1)).toHaveLength(7);
    expect(disk({ q: 0, r: 0 }, 2)).toHaveLength(19);
  });

  it('keeps cities on land and carries a rename into the written cards', () => {
    let doc = blankMap(8, 3, 'M', 'm');
    doc = setCity(doc, { q: 1, r: 1 }, city('Ash'));
    expect(doc.mileposts.find((m) => m.city)?.terrain).toBe('plain');
    expect(paintTerrain(doc, [{ q: 1, r: 1 }], 'water').mileposts.find((m) => m.city)?.terrain).toBe('plain');
    doc = setCity(doc, { q: 5, r: 1 }, city('Birch', ['Wool']));
    doc = { ...doc, demand: { cards: [{ id: 'c1', offers: [{ commodity: 'Coal', city: 'Birch', payout: 9 }] }] } };
    doc = setCity(doc, { q: 5, r: 1 }, city('Cedar', ['Wool']));
    expect(doc.demand?.cards?.[0]?.offers[0]?.city).toBe('Cedar');
    expect(newCityName(doc)).toBe('New city 1');
  });

  it('reports what stops a map from being played, and cleans broken cards', () => {
    let doc = blankMap(10, 3, 'M', 'm');
    expect(checkMap(doc).errors.length).toBeGreaterThan(0);
    doc = paintTerrain(doc, doc.mileposts.map((m) => ({ q: m.q, r: m.r })), 'plain');
    doc = setCity(doc, { q: 1, r: 1 }, city('Ash', ['Coal'], 'major'));
    doc = setCity(doc, { q: 7, r: 1 }, city('Birch', ['Wool']));
    expect(checkMap(doc)).toEqual({ errors: [], warnings: [], unreachable: [] });
    doc = { ...doc, demand: { cards: [{ id: 'c1', offers: [{ commodity: 'Coal', city: 'Birch', payout: 9 }] }] } };
    expect(checkMap(doc).errors).toEqual([]);
    doc = setCity(doc, { q: 7, r: 1 }, null);
    expect(checkMap(doc).errors.join()).toMatch(/no city|two cities/);
    expect(dropBrokenOffers(doc).demand).toBeUndefined();
  });

  it('warns about cities that cannot be reached over land', () => {
    let doc = blankMap(10, 3, 'M', 'm');
    doc = paintTerrain(doc, disk({ q: 1, r: 1 }, 1), 'plain');
    doc = paintTerrain(doc, disk({ q: 7, r: 1 }, 1), 'plain');
    doc = setCity(doc, { q: 1, r: 1 }, city('Ash', ['Coal'], 'major'));
    doc = setCity(doc, { q: 7, r: 1 }, city('Birch', ['Wool']));
    expect(checkMap(doc).warnings.join()).toMatch(/not joined/);
    // The generated deck sends coal to Birch, which no track from Ash can reach.
    expect(checkMap(doc).errors).toEqual([
      'the deck asks for deliveries to Birch, but no track can reach it (it is cut off from every major city)',
    ]);
    expect(checkMap(doc).unreachable.map((u) => [u.name, u.severity])).toEqual([['Birch', 'error']]);
    // A card set that never names Birch: only a warning.
    const written = { ...doc, demand: { cards: [{ id: 'c1', offers: [{ commodity: 'Wool', city: 'Ash', payout: 9 }] }] } };
    expect(checkMap(written).errors).toEqual([]);
    expect(checkMap(written).warnings.join()).toMatch(/no track can reach Birch/);
    // Two great cities a sea apart: nobody could ever win.
    doc = setCity(doc, { q: 7, r: 1 }, { ...city('Birch', ['Wool'], 'major'), great: true });
    doc = setCity(doc, { q: 1, r: 1 }, { ...city('Ash', ['Coal'], 'major'), great: true });
    expect(checkMap(doc).errors.join()).toMatch(/at most 1 share one landmass/);
  });

  it('saves without water and opens again with the water filled back in', () => {
    let doc = blankMap(10, 6, 'Round trip', 'rt');
    doc = paintTerrain(doc, disk({ q: 2, r: 1 }, 1), 'hill');
    doc = paintTerrain(doc, disk({ q: 4, r: 4 }, 1), 'plain');
    const saved = forPlay(doc);
    expect(saved.mileposts).toHaveLength(14);
    const opened = openMapFile(JSON.stringify(saved));
    expect(opened.mileposts.filter((m) => m.terrain === 'hill')).toHaveLength(7);
    expect(opened.mileposts.length).toBeGreaterThan(14);
    expect(opened.mileposts.filter((m) => m.terrain === 'water').length).toBe(opened.mileposts.length - 14);
    expect(fillGrid(opened)).toBe(opened);
    expect(() => openMapFile('{"format":"nope"}')).toThrow();
    expect(viewBoard(doc).mileposts).toHaveLength(60);
  });

  it('makes ids from names', () => {
    expect(slug('Île-de-France & Côte d’Azur')).toBe('ile-de-france-cote-d-azur');
    expect(slug('!!!')).toBe('map');
  });
});
