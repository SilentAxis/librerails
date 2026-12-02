// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listBuiltinMaps, loadBuiltinBoard } from '@librerails/mapfmt';
import { createApp } from './app.js';
import { Hub } from './hub.js';
import { FileSnapshotStore } from './store.js';

const here = fileURLToPath(new URL('.', import.meta.url));

async function main(): Promise<void> {
  const port = Number(process.env.PORT ?? 8080);
  const publicDir = process.env.PUBLIC_DIR ?? join(here, 'public');
  const dataDir = process.env.DATA_DIR ?? join(here, '..', 'data');

  // eslint-disable-next-line no-console
  const log = (msg: string, err?: unknown): void => console.error(msg, err ?? '');
  const store = new FileSnapshotStore(dataDir, (err, id) => log(`snapshot error (${id})`, err));
  const hub = new Hub({ store, loadBoard: loadBuiltinBoard, log });
  const restored = await hub.init();

  const { server } = createApp({ hub, publicDir, listMaps: listBuiltinMaps });
  server.listen(port, () => {
    // eslint-disable-next-line no-console
    console.log(
      `LibreRails server listening on http://localhost:${port} (ws: /ws), ` +
        `${restored} room(s) restored from ${dataDir}`,
    );
  });

  const shutdown = (): void => {
    server.close();
    void store.flush().then(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void main();
