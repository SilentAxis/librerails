// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { Hub } from './hub.js';
import { createMapCatalog, defaultImportsDir } from './imports.js';
import { FileSnapshotStore } from './store.js';
import { UserMapStore } from './usermaps.js';

const here = fileURLToPath(new URL('.', import.meta.url));

async function main(): Promise<void> {
  const port = Number(process.env.PORT ?? 8080);
  const publicDir = process.env.PUBLIC_DIR ?? join(here, 'public');
  const dataDir = process.env.DATA_DIR ?? join(here, '..', 'data');

  // eslint-disable-next-line no-console
  const log = (msg: string, err?: unknown): void => console.error(msg, err ?? '');
  const store = new FileSnapshotStore(dataDir, (err, id) => log(`snapshot error (${id})`, err));
  const importsDir = defaultImportsDir();
  const userMaps = UserMapStore.open(join(dataDir, 'maps'), log);
  const maps = createMapCatalog(importsDir, log, userMaps);
  const imported = maps.list().filter((m) => m.imported).length;
  const botDelayMs = process.env.BOT_DELAY_MS ? Number(process.env.BOT_DELAY_MS) : undefined;
  const hub = new Hub({ store, loadBoard: (id) => maps.load(id), log, ...(botDelayMs !== undefined ? { botDelayMs } : {}) });
  const restored = await hub.init();

  const { server } = createApp({ hub, publicDir, listMaps: () => maps.list(), mapFile: (id) => maps.file(id), userMaps });
  server.listen(port, () => {
    // eslint-disable-next-line no-console
    console.log(
      `LibreRails server listening on http://localhost:${port} (ws: /ws), ` +
        `${restored} room(s) restored from ${dataDir}, ${imported} imported map(s) from ${importsDir}, ` +
        `${userMaps.size} saved map(s)`,
    );
  });

  const shutdown = (): void => {
    hub.close();
    server.close();
    void store.flush().then(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void main();
