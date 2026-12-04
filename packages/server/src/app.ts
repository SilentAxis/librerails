// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { extname, join, resolve, sep } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Hub } from './hub.js';
import type { ServerMessage } from './protocol.js';

export interface AppOptions {
  readonly hub: Hub;
  readonly publicDir: string;
  readonly listMaps: () => readonly { id: string; name: string; imported?: boolean }[];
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

  async function onRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let urlPath: string;
    try {
      urlPath = decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/');
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (urlPath === '/healthz') return json(res, 200, { ok: true, rooms: hub.roomCount });
    if (urlPath === '/api/maps') return json(res, 200, opts.listMaps());
    const roomMatch = /^\/api\/rooms\/([A-Z0-9]{6})$/.exec(urlPath);
    if (roomMatch) {
      const room = hub.getRoom(roomMatch[1]!);
      if (!room) return json(res, 404, { error: 'no such room' });
      // Seats shown as not connected: live presence is a WebSocket concern.
      return json(res, 200, room.view(new Set()));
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
