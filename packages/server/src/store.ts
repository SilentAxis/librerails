// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * Room persistence. Pluggable: in-memory for tests, one JSON file per room for
 * the default deployment. A database store can implement the same interface.
 */

import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ROOM_ID_RE, type RoomSnapshot } from './room.js';

export interface SnapshotStore {
  save(snap: RoomSnapshot): Promise<void>;
  loadAll(): Promise<RoomSnapshot[]>;
  delete(id: string): Promise<void>;
}

export class MemorySnapshotStore implements SnapshotStore {
  readonly data = new Map<string, RoomSnapshot>();

  async save(snap: RoomSnapshot): Promise<void> {
    this.data.set(snap.id, structuredClone(snap));
  }
  async loadAll(): Promise<RoomSnapshot[]> {
    return [...this.data.values()].map((s) => structuredClone(s));
  }
  async delete(id: string): Promise<void> {
    this.data.delete(id);
  }
}

export class FileSnapshotStore implements SnapshotStore {
  /** Per-room write chain, so saves for one room land in order. */
  private readonly chains = new Map<string, Promise<void>>();

  constructor(
    private readonly dir: string,
    private readonly onError: (err: unknown, id: string) => void = () => {},
  ) {}

  private path(id: string): string {
    if (!ROOM_ID_RE.test(id)) throw new Error(`invalid room id ${id}`);
    return join(this.dir, `${id}.json`);
  }

  save(snap: RoomSnapshot): Promise<void> {
    const target = this.path(snap.id);
    const body = JSON.stringify(snap);
    const prev = this.chains.get(snap.id) ?? Promise.resolve();
    const next = prev.then(async () => {
      await mkdir(this.dir, { recursive: true });
      // Write-then-rename so a crash never leaves a half-written snapshot.
      const tmp = `${target}.tmp`;
      await writeFile(tmp, body, 'utf8');
      await rename(tmp, target);
    });
    const settled = next.catch((err) => this.onError(err, snap.id));
    this.chains.set(snap.id, settled);
    void settled.then(() => {
      if (this.chains.get(snap.id) === settled) this.chains.delete(snap.id);
    });
    return next;
  }

  async loadAll(): Promise<RoomSnapshot[]> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
    const out: RoomSnapshot[] = [];
    for (const name of names) {
      const m = /^([A-Z0-9]{6})\.json$/.exec(name);
      if (!m) continue;
      try {
        out.push(JSON.parse(await readFile(join(this.dir, name), 'utf8')) as RoomSnapshot);
      } catch (err) {
        this.onError(err, m[1]!);
      }
    }
    return out;
  }

  async delete(id: string): Promise<void> {
    await (this.chains.get(id) ?? Promise.resolve());
    await rm(this.path(id), { force: true });
  }

  /** Resolves once every pending write has finished. */
  async flush(): Promise<void> {
    await Promise.all(this.chains.values());
  }
}
