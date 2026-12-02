// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import { asGameId, createGame, reduce } from '@librerails/core';
import type { Action, Board, GameState } from '@librerails/core';

const PORT = Number(process.env.PORT ?? 8080);
const PUBLIC_DIR =
  process.env.PUBLIC_DIR ?? join(fileURLToPath(new URL('.', import.meta.url)), 'public');

/* ---- A single demo game so the server does something out of the box. ---- */

const demoBoard: Board = {
  id: 'demo',
  name: 'Demo',
  mileposts: [
    { coord: { q: 0, r: 0 }, terrain: 'plain', city: { name: 'Northport', size: 'major', produces: ['steel'], great: true } },
    { coord: { q: 1, r: 0 }, terrain: 'hill' },
    { coord: { q: 2, r: 0 }, terrain: 'plain', city: { name: 'Eastburg', size: 'medium', produces: ['grain'], great: false } },
  ],
};

let game: GameState = createGame({
  id: asGameId('demo'),
  board: demoBoard,
  players: [
    { id: 'p1', name: 'Player 1', color: '#e4572e' },
    { id: 'p2', name: 'Player 2', color: '#2e86e4' },
  ],
  seed: 1,
});

/* ---- Static file serving (SPA with index.html fallback). ---- */

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

async function serveStatic(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const urlPath = decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/');
  if (urlPath === '/healthz') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, game: game.id }));
    return;
  }

  const rel = normalize(urlPath).replace(/^(\.\.[/\\])+/, '');
  let filePath = join(PUBLIC_DIR, rel);
  if (!filePath.startsWith(PUBLIC_DIR + sep) && filePath !== PUBLIC_DIR) {
    filePath = PUBLIC_DIR; // path traversal guard
  }

  try {
    const target = urlPath === '/' ? join(PUBLIC_DIR, 'index.html') : filePath;
    const body = await readFile(target);
    res.writeHead(200, { 'content-type': MIME[extname(target)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    // SPA fallback.
    try {
      const body = await readFile(join(PUBLIC_DIR, 'index.html'));
      res.writeHead(200, { 'content-type': MIME['.html']! });
      res.end(body);
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('LibreRails server running. Build the web client to serve it here.');
    }
  }
}

/* ---- Server + WebSocket transport. ---- */

const httpServer = createServer((req, res) => {
  void serveStatic(req, res);
});

const wss = new WebSocketServer({ server: httpServer, path: '/ws' });

function send(ws: WebSocket, msg: unknown): void {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function broadcast(msg: unknown): void {
  for (const client of wss.clients) send(client, msg);
}

wss.on('connection', (ws) => {
  send(ws, { type: 'StateSync', state: game });

  ws.on('message', (data) => {
    let msg: unknown;
    try {
      msg = JSON.parse(String(data));
    } catch {
      send(ws, { type: 'Error', error: 'invalid JSON' });
      return;
    }
    const m = msg as { type?: string; action?: Action };
    if (m.type === 'Intent' && m.action) {
      const result = reduce(game, m.action);
      if (result.ok) {
        game = result.state;
        broadcast({ type: 'StateSync', state: game });
      } else {
        send(ws, { type: 'Error', error: result.error });
      }
    } else if (m.type === 'JoinRoom') {
      send(ws, { type: 'StateSync', state: game });
    } else {
      send(ws, { type: 'Error', error: `unknown message type: ${String(m.type)}` });
    }
  });
});

httpServer.listen(PORT, () => {
  // eslint-disable-next-line no-console
  console.log(`LibreRails server listening on http://localhost:${PORT} (ws: /ws)`);
});
