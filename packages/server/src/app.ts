// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { extname, join, resolve, sep } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import type { LrMapFile } from '@librerails/mapfmt';
import type { Hub } from './hub.js';
import { UserMapError, type UserMapStore } from './usermaps.js';
import type { ServerMessage } from './protocol.js';

export interface AppOptions {
  readonly hub: Hub;
  readonly publicDir: string;
  readonly listMaps: () => readonly { id: string; name: string; imported?: boolean; custom?: boolean }[];
  /** A map file for the editor, or `private` for maps that must not leave the server. */
  readonly mapFile?: (id: string) => LrMapFile | 'private' | undefined;
  /** Where maps players save are kept; without it, saving is turned off. */
  readonly userMaps?: UserMapStore;
  /** Saves (and changes, and deletes) one address may make per hour. */
  readonly mapWritesPerHour?: number;
  readonly now?: () => Date;
  /** Max bytes per WebSocket message. */
  readonly maxPayload?: number;
  /** Ping interval for dropping dead connections, in ms. 0 disables. */
  readonly heartbeatMs?: number;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

/** Text files worth compressing. */
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.json', '.svg']);

/** Largest map upload accepted, in bytes. */
export const MAX_MAP_BYTES = 8 * 1024 * 1024;

class BodyTooLarge extends Error {}

function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolveBody, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new BodyTooLarge());
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/**
 * The caller's address. Behind the proxy, the last forwarded address is the
 * one the proxy saw (earlier ones are whatever the caller chose to send).
 */
function clientAddress(req: IncomingMessage): string {
  const fwd = req.headers['x-forwarded-for'];
  const last = (Array.isArray(fwd) ? fwd.join(',') : fwd)?.split(',').pop()?.trim();
  return last || req.socket.remoteAddress || 'unknown';
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': MIME['.json']! });
  res.end(JSON.stringify(body));
}

export function createApp(opts: AppOptions): { server: Server; wss: WebSocketServer } {
  const { hub } = opts;
  const publicDir = resolve(opts.publicDir);

  /** Gzipped text files, kept while the file is unchanged. */
  const gzipped = new Map<string, { mtime: number; body: Buffer }>();

  async function serveStatic(urlPath: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const target = resolve(publicDir, '.' + (urlPath === '/' ? '/index.html' : urlPath));
    const inside = target.startsWith(publicDir + sep);
    try {
      if (!inside) throw new Error('outside public dir');
      const ext = extname(target);
      const type = MIME[ext] ?? 'application/octet-stream';
      const wantsGzip = String(req.headers['accept-encoding'] ?? '').split(',').some((e) => e.trim().startsWith('gzip'));
      if (wantsGzip && COMPRESSIBLE.has(ext)) {
        const { mtimeMs } = await stat(target);
        let hit = gzipped.get(target);
        if (!hit || hit.mtime !== mtimeMs) {
          hit = { mtime: mtimeMs, body: gzipSync(await readFile(target)) };
          gzipped.set(target, hit);
        }
        res.writeHead(200, { 'content-type': type, 'content-encoding': 'gzip', vary: 'accept-encoding' });
        res.end(hit.body);
        return;
      }
      const body = await readFile(target);
      res.writeHead(200, { 'content-type': type });
      res.end(body);
    } catch {
      // SPA fallback.
      try {
        const body = await readFile(join(publicDir, 'index.html'));
        res.writeHead(200, { 'content-type': MIME['.html']! });
        res.end(body);
      } catch {
        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end('LibreRails server running. Build the web client to serve it here.');
      }
    }
  }

  /* ---- saved maps ---- */

  const writes = new Map<string, number[]>();
  /** False when this address has saved too much in the last hour. */
  function allowWrite(req: IncomingMessage): boolean {
    const now = Date.now();
    const who = clientAddress(req);
    const recent = (writes.get(who) ?? []).filter((t) => now - t < 3600_000);
    if (recent.length >= (opts.mapWritesPerHour ?? 30)) {
      writes.set(who, recent);
      return false;
    }
    recent.push(now);
    writes.set(who, recent);
    return true;
  }

  const bearer = (req: IncomingMessage): string => {
    const h = req.headers.authorization ?? '';
    return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  };

  async function saveMap(req: IncomingMessage, res: ServerResponse, id: string | null): Promise<void> {
    const store = opts.userMaps;
    if (!store) return json(res, 404, { error: 'this server does not keep maps' });
    if (!allowWrite(req)) return json(res, 429, { error: 'too many saves from here; try again in a while' });
    try {
      const body = JSON.parse((await readBody(req, MAX_MAP_BYTES)).toString('utf8')) as { map?: unknown; author?: unknown };
      const author = typeof body.author === 'string' ? body.author : '';
      const now = (opts.now ?? (() => new Date()))();
      if (id === null) return json(res, 201, await store.create(body.map, author, now));
      return json(res, 200, await store.update(id, bearer(req), body.map, author, now));
    } catch (e) {
      if (e instanceof BodyTooLarge) return json(res, 413, { error: 'that map is too big to save here' });
      if (e instanceof UserMapError) return json(res, e.status, { error: e.message });
      if (e instanceof SyntaxError) return json(res, 400, { error: 'that is not a map' });
      throw e;
    }
  }

  async function deleteMap(req: IncomingMessage, res: ServerResponse, id: string): Promise<void> {
    const store = opts.userMaps;
    if (!store) return json(res, 404, { error: 'this server does not keep maps' });
    if (!allowWrite(req)) return json(res, 429, { error: 'too many changes from here; try again in a while' });
    try {
      await store.remove(id, bearer(req));
      res.writeHead(204).end();
    } catch (e) {
      if (e instanceof UserMapError) return json(res, e.status, { error: e.message });
      throw e;
    }
  }

  async function onRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let urlPath: string;
    try {
      urlPath = decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/');
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (urlPath === '/healthz') return json(res, 200, { ok: true, rooms: hub.roomCount });
    if (urlPath === '/api/maps' && req.method === 'POST') return saveMap(req, res, null);
    if (urlPath === '/api/maps') return json(res, 200, opts.listMaps());
    const mapMatch = /^\/api\/maps\/([a-z0-9-]{1,80})$/.exec(urlPath);
    if (mapMatch) {
      const id = mapMatch[1]!;
      if (req.method === 'PUT') return saveMap(req, res, id);
      if (req.method === 'DELETE') return deleteMap(req, res, id);
      const file = opts.mapFile?.(id);
      if (file === 'private') return json(res, 403, { error: 'maps imported from your own files stay on this server' });
      if (!file) return json(res, 404, { error: 'no such map' });
      return json(res, 200, file);
    }
    const roomMatch = /^\/api\/rooms\/([A-Z0-9]{6})$/.exec(urlPath);
    if (roomMatch) {
      const room = hub.getRoom(roomMatch[1]!);
      if (!room) return json(res, 404, { error: 'no such room' });
      // Seats shown as not connected: live presence is a WebSocket concern.
      return json(res, 200, room.view(new Set(), hub.watcherCount(room.id)));
    }
    if (urlPath.startsWith('/api/')) return json(res, 404, { error: 'not found' });
    return serveStatic(urlPath, req, res);
  }

  const server = createServer((req, res) => {
    void onRequest(req, res);
  });

  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: opts.maxPayload ?? 64 * 1024,
  });

  const alive = new WeakMap<WebSocket, boolean>();

  wss.on('connection', (ws) => {
    alive.set(ws, true);
    ws.on('pong', () => alive.set(ws, true));

    const conn = {
      send(msg: ServerMessage): void {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
      },
    };
    hub.connect(conn);
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        conn.send({ type: 'Error', error: 'binary messages are not supported' });
        return;
      }
      hub.handle(conn, String(data));
    });
    ws.on('close', () => hub.disconnect(conn));
    ws.on('error', () => ws.terminate());
  });

  const heartbeatMs = opts.heartbeatMs ?? 30_000;
  if (heartbeatMs > 0) {
    const timer = setInterval(() => {
      for (const ws of wss.clients) {
        if (!alive.get(ws)) {
          ws.terminate();
          continue;
        }
        alive.set(ws, false);
        ws.ping();
      }
    }, heartbeatMs);
    timer.unref();
    wss.on('close', () => clearInterval(timer));
  }

  return { server, wss };
}
