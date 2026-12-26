// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BUILTIN_MAPS, IMPORTED_LICENSE, listBuiltinMaps, loadBuiltinBoard, type LrMapFile } from '@librerails/mapfmt';
import { createApp } from './app.js';
import { Hub } from './hub.js';
import { createMapCatalog } from './imports.js';
import { MemorySnapshotStore } from './store.js';
import { cleanUserMap, UserMapError, UserMapStore } from './usermaps.js';

const demo = BUILTIN_MAPS['demo-loop']!;
const myMap = (name = 'My Island'): LrMapFile => ({
  ...demo,
  id: 'draft',
  name,
  mileposts: [...demo.mileposts, { q: 99, r: 99, terrain: 'water' }],
});
const now = new Date('2026-12-04T10:00:00Z');
const tempDir = () => mkdtempSync(join(tmpdir(), 'lr-maps-'));

describe('UserMapStore', () => {
  it('saves a map without its water, and reads it back after a restart', async () => {
    const dir = tempDir();
    const store = UserMapStore.open(dir);
    const { id, key, name } = await store.create(myMap(), 'Ada', now);
    expect(id).toMatch(/^custom-my-island-[0-9a-f]{6}$/);
    expect(key.length).toBeGreaterThan(20);
    expect(name).toBe('My Island');
    expect(store.file(id)!.mileposts.some((m) => m.terrain === 'water')).toBe(false);
    expect(store.file(id)!.id).toBe(id);
    // The key itself is never written down, only its hash.
    for (const f of readdirSync(dir)) expect(readFileSync(join(dir, f), 'utf8')).not.toContain(key);

    const again = UserMapStore.open(dir);
    expect(again.list()).toEqual([{ id, name: 'My Island', author: 'Ada', updated: now.toISOString() }]);
    expect(again.load(id)!.mileposts.length).toBe(demo.mileposts.length);
  });

  it('lets only the key holder change or delete a map', async () => {
    const store = UserMapStore.open(tempDir());
    const { id, key } = await store.create(myMap(), 'Ada', now);
    await expect(store.update(id, 'wrong', myMap('Other'), '', now)).rejects.toMatchObject({ status: 403 });
    await expect(store.remove(id, '')).rejects.toMatchObject({ status: 403 });
    await expect(store.update('custom-nope', key, myMap(), '', now)).rejects.toMatchObject({ status: 404 });
    const later = new Date('2026-12-05T10:00:00Z');
    expect(await store.update(id, key, myMap('Renamed'), '', later)).toEqual({ id, name: 'Renamed' });
    expect(store.list()[0]).toMatchObject({ name: 'Renamed', author: 'Ada', updated: later.toISOString() });
    await store.remove(id, key);
    expect(store.has(id)).toBe(false);
  });

  it('refuses imported maps, broken maps and a full shelf', async () => {
    expect(() => cleanUserMap({ ...myMap(), license: IMPORTED_LICENSE }, 'x')).toThrow(UserMapError);
    expect(() => cleanUserMap({ ...myMap(), id: 'imported-abc' }, 'x')).toThrow(/private/);
    expect(() => cleanUserMap('nope', 'x')).toThrow(/not a map/);
    expect(() => cleanUserMap({ ...myMap(), mileposts: [{ q: 0, r: 0, terrain: 'plain' }] }, 'x')).toThrow(/two cities/);
    const store = UserMapStore.open(tempDir(), () => {}, 1);
    await store.create(myMap(), '', now);
    await expect(store.create(myMap(), '', now)).rejects.toMatchObject({ status: 507 });
  });

  it('joins the map list, and only hands out files that may be shared', async () => {
    const store = UserMapStore.open(tempDir());
    const { id } = await store.create(myMap(), 'Ada', now);
    const catalog = createMapCatalog(null, () => {}, store);
    expect(catalog.list()).toContainEqual({ id, name: 'My Island', imported: false, custom: true, author: 'Ada', greatCities: expect.objectContaining({ big: false }) });
    expect(catalog.load(id).mileposts.length).toBe(demo.mileposts.length);
    expect((catalog.file(id) as LrMapFile).name).toBe('My Island');
    expect((catalog.file('demo-loop') as LrMapFile).id).toBe('demo-loop');
    expect(catalog.file('nothing')).toBeUndefined();
  });
});

describe('/api/maps', () => {
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!();
  });

  async function start(writesPerHour = 30) {
    const userMaps = UserMapStore.open(tempDir());
    const catalog = createMapCatalog(null, () => {}, userMaps);
    const hub = new Hub({ store: new MemorySnapshotStore(), loadBoard: (id) => catalog.load(id) });
    const { server, wss } = createApp({
      hub,
      publicDir: '/nonexistent',
      listMaps: () => catalog.list(),
      mapFile: (id) => catalog.file(id),
      userMaps,
      mapWritesPerHour: writesPerHour,
      heartbeatMs: 0,
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    cleanups.push(async () => {
      await new Promise<void>((r) => wss.close(() => r()));
      await new Promise<void>((r) => server.close(() => r()));
    });
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/maps`;
  }

  const send = (url: string, method: string, body: unknown, key?: string) =>
    fetch(url, {
      method,
      headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });

  it('saves, lists, serves, changes and deletes a map', async () => {
    const api = await start();
    const made = await send(api, 'POST', { map: myMap(), author: 'Ada' });
    expect(made.status).toBe(201);
    const { id, key } = (await made.json()) as { id: string; key: string };
    const list = (await (await fetch(api)).json()) as { id: string; custom?: boolean }[];
    expect(list.find((m) => m.id === id)?.custom).toBe(true);
    const file = (await (await fetch(`${api}/${id}`)).json()) as LrMapFile;
    expect(file.name).toBe('My Island');
    expect((await send(`${api}/${id}`, 'PUT', { map: myMap('New name') })).status).toBe(403);
    expect((await send(`${api}/${id}`, 'PUT', { map: myMap('New name') }, key)).status).toBe(200);
    expect(((await (await fetch(`${api}/${id}`)).json()) as LrMapFile).name).toBe('New name');
    expect((await send(`${api}/${id}`, 'DELETE', '', 'wrong')).status).toBe(403);
    expect((await send(`${api}/${id}`, 'DELETE', '', key)).status).toBe(204);
    expect((await fetch(`${api}/${id}`)).status).toBe(404);
  });

  it('refuses junk, imported maps, and too many saves', async () => {
    const api = await start(3);
    expect((await send(api, 'POST', '{not json')).status).toBe(400);
    expect((await send(api, 'POST', { map: { ...myMap(), license: IMPORTED_LICENSE } })).status).toBe(403);
    expect((await send(api, 'POST', { map: myMap() })).status).toBe(201);
    expect((await send(api, 'POST', { map: myMap() })).status).toBe(429);
  });

  it('serves built-in maps to the editor', async () => {
    const api = await start();
    expect(((await (await fetch(`${api}/demo-loop`)).json()) as LrMapFile).id).toBe('demo-loop');
    expect(listBuiltinMaps().length).toBeGreaterThan(0);
    expect(loadBuiltinBoard('demo-loop')).toBeTruthy();
  });
});
