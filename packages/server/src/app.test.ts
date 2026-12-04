// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { listBuiltinMaps, loadBuiltinBoard } from '@librerails/mapfmt';
import { createApp } from './app.js';
import { Hub } from './hub.js';
import type { ServerMessage } from './protocol.js';
import { MemorySnapshotStore } from './store.js';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function start(publicDir = '/nonexistent') {
  const hub = new Hub({ store: new MemorySnapshotStore(), loadBoard: loadBuiltinBoard });
  const { server, wss } = createApp({
    hub,
    publicDir,
    listMaps: listBuiltinMaps,
    heartbeatMs: 0,
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  cleanups.push(async () => {
    for (const c of wss.clients) c.terminate();
    await new Promise<void>((r) => wss.close(() => r()));
    await new Promise<void>((r) => server.close(() => r()));
  });
  return { base: `http://127.0.0.1:${port}`, ws: `ws://127.0.0.1:${port}/ws` };
}

/** A client that queues messages and lets tests await the next one of a type. */
async function client(url: string) {
  const ws = new WebSocket(url);
  const queue: ServerMessage[] = [];
  const waiters: (() => void)[] = [];
  ws.on('message', (d) => {
    queue.push(JSON.parse(String(d)) as ServerMessage);
    waiters.splice(0).forEach((w) => w());
  });
  await new Promise((r, j) => ws.once('open', r).once('error', j));
  cleanups.push(async () => ws.terminate());
  return {
    ws,
    send: (m: unknown) => ws.send(JSON.stringify(m)),
    async next<T extends ServerMessage['type']>(type: T): Promise<Extract<ServerMessage, { type: T }>> {
      for (;;) {
        const i = queue.findIndex((m) => m.type === type);
        if (i >= 0) return queue.splice(i, 1)[0] as Extract<ServerMessage, { type: T }>;
        await new Promise<void>((r) => waiters.push(r));
      }
    },
  };
}

describe('HTTP + WebSocket transport', () => {
  it('serves static files, gzipped when the client accepts it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lr-public-'));
    mkdirSync(join(dir, 'geo'));
    const data = JSON.stringify({ land: Array.from({ length: 2000 }, (_, i) => i) });
    writeFileSync(join(dir, 'geo', 'world.json'), data);
    writeFileSync(join(dir, 'index.html'), '<!doctype html>');
    const { base } = await start(dir);
    const res = await fetch(`${base}/geo/world.json`, { headers: { 'accept-encoding': 'gzip' } });
    expect(res.headers.get('content-encoding')).toBe('gzip');
    expect(res.headers.get('content-type')).toMatch(/json/);
    expect(await res.text()).toBe(data); // fetch undoes the gzip
    const again = await fetch(`${base}/geo/world.json`, { headers: { 'accept-encoding': 'gzip' } });
    expect(await again.text()).toBe(data);
    const plain = await fetch(`${base}/geo/world.json`, { headers: { 'accept-encoding': 'identity' } });
    expect(plain.headers.get('content-encoding')).toBeNull();
    expect(await plain.text()).toBe(data);
  });

  it('serves health, maps and room info', async () => {
    const { base } = await start();
    expect(await (await fetch(`${base}/healthz`)).json()).toEqual({ ok: true, rooms: 0 });
    expect(await (await fetch(`${base}/api/maps`)).json()).toContainEqual({ id: 'demo-loop', name: 'Demo Loop' });
    expect((await fetch(`${base}/api/rooms/AAAAAA`)).status).toBe(404);
    expect((await fetch(`${base}/api/nope`)).status).toBe(404);
  });

  it('plays a two-client game and reconnects with a token', async () => {
    const { base, ws } = await start();
    const a = await client(ws);
    expect(await a.next('Hello')).toEqual({ type: 'Hello', protocol: 1 });
    a.send({ type: 'CreateRoom', mapId: 'demo-loop', rulesetId: 'house' });
    const { roomId } = await a.next('RoomCreated');
    a.send({ type: 'JoinRoom', roomId, name: 'Ada' });
    await a.next('Joined');

    const b = await client(ws);
    b.send({ type: 'JoinRoom', roomId, name: 'Bob' });
    const jb = await b.next('Joined');

    a.send({ type: 'StartGame', roomId, seed: 3 });
    expect((await b.next('StateSync')).state.players).toHaveLength(2);

    a.send({ type: 'Intent', roomId, action: { type: 'END_PHASE', player: 'p1' } });
    expect((await b.next('StateSync')).state.turn.phase).toBe('move');

    b.ws.close();
    const c = await client(ws);
    c.send({ type: 'JoinRoom', roomId, token: jb.token });
    expect((await c.next('Joined')).seat).toBe('p2');
    expect((await c.next('StateSync')).state.turn.phase).toBe('move');

    const info = (await (await fetch(`${base}/api/rooms/${roomId}`)).json()) as { status: string };
    expect(info.status).toBe('playing');
    expect(JSON.stringify(info)).not.toContain(jb.token);
  });
});
