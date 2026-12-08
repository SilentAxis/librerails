// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { blankMap, paintTerrain, setCity } from './mapEdit';
import { ownedMaps, replaceMap } from './savedMaps';

/** A tiny map the server would take. */
function doc() {
  let d = blankMap(6, 2, 'Ontario', 'ontario-new');
  d = paintTerrain(d, d.mileposts.map((m) => ({ q: m.q, r: m.r })), 'plain');
  d = setCity(d, { q: 0, r: 0 }, { name: 'Toronto', size: 'major', produces: ['Cars'], great: true });
  return setCity(d, { q: 4, r: 0 }, { name: 'Belleville', size: 'medium', produces: ['Dairy'] });
}

describe('replacing a saved map', () => {
  let store: Map<string, string>;
  let calls: { url: string; init?: RequestInit }[];

  beforeEach(() => {
    store = new Map([['librerails:map-keys', JSON.stringify({ 'custom-ontario-c0963b': 'the-key' })]]);
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    });
    calls = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url === '/api/maps') {
        return new Response(
          JSON.stringify([
            { id: 'demo-loop', name: 'Demo Loop' },
            { id: 'custom-ontario-c0963b', name: 'Ontario', custom: true },
            { id: 'custom-other-aaaaaa', name: 'Other', custom: true },
          ]),
        );
      }
      if (url === '/api/maps/custom-ontario-c0963b') return new Response(JSON.stringify({ id: 'custom-ontario-c0963b', name: 'Ontario' }));
      return new Response(JSON.stringify({ error: 'no such map' }), { status: 404 });
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('lists only the maps this browser saved', async () => {
    expect((await ownedMaps()).map((m) => m.id)).toEqual(['custom-ontario-c0963b']);
  });

  it('puts the new map under the old id, with its key', async () => {
    expect(await replaceMap(doc(), 'custom-ontario-c0963b')).toEqual({ id: 'custom-ontario-c0963b', name: 'Ontario' });
    const put = calls.at(-1)!;
    expect(put.url).toBe('/api/maps/custom-ontario-c0963b');
    expect(put.init?.method).toBe('PUT');
    expect((put.init?.headers as Record<string, string>).authorization).toBe('Bearer the-key');
    const sent = JSON.parse(String(put.init?.body)) as { map: { mileposts: { terrain: string }[] } };
    expect(sent.map.mileposts.every((m) => m.terrain !== 'water')).toBe(true);
  });

  it('never saves it as a new map instead', async () => {
    store.set('librerails:map-keys', JSON.stringify({ 'custom-gone-bbbbbb': 'k' }));
    await expect(replaceMap(doc(), 'custom-gone-bbbbbb')).rejects.toThrow(/no such map/i);
    await expect(replaceMap(doc(), 'custom-other-aaaaaa')).rejects.toThrow(/did not save/);
    expect(calls.some((c) => c.init?.method === 'POST')).toBe(false);
  });
});
