// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadBuiltinBoard } from '@librerails/mapfmt';
import { Room } from './room.js';
import { FileSnapshotStore } from './store.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'librerails-store-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function room(id = 'ABC234'): Room {
  const r = Room.create(id, 'demo-loop', new Date('2026-01-01T00:00:00Z'));
  r.addSeat('Ada');
  r.start(loadBuiltinBoard('demo-loop'), 5);
  return r;
}

describe('FileSnapshotStore', () => {
  it('round-trips snapshots and leaves no temp files', async () => {
    const store = new FileSnapshotStore(join(dir, 'nested'));
    const r = room();
    await store.save(r.snapshot());
    const [loaded] = await store.loadAll();
    expect(loaded).toEqual(r.snapshot());
    expect(await readdir(join(dir, 'nested'))).toEqual(['ABC234.json']);
    expect(Room.restore(loaded!).game!.players[0]!.name).toBe('Ada');
  });

  it('keeps the last of several rapid saves', async () => {
    const store = new FileSnapshotStore(dir);
    const r = room();
    const saves = [];
    for (let i = 0; i < 5; i++) {
      r.apply({ type: 'END_PHASE', player: 'p1' as never });
      saves.push(store.save(r.snapshot()));
    }
    await Promise.all(saves);
    const [loaded] = await store.loadAll();
    expect(loaded!.log).toHaveLength(5);
  });

  it('returns nothing for a missing directory and skips unreadable files', async () => {
    expect(await new FileSnapshotStore(join(dir, 'none')).loadAll()).toEqual([]);
    const errors: string[] = [];
    const store = new FileSnapshotStore(dir, (_e, id) => errors.push(id));
    await writeFile(join(dir, 'ZZZZZZ.json'), '{broken');
    await writeFile(join(dir, 'notes.txt'), 'ignored');
    await store.save(room().snapshot());
    expect((await store.loadAll()).map((s) => s.id)).toEqual(['ABC234']);
    expect(errors).toEqual(['ZZZZZZ']);
  });

  it('refuses room ids that could escape the directory', () => {
    const store = new FileSnapshotStore(dir);
    expect(() => store.save({ ...room().snapshot(), id: '../x' })).toThrow(/invalid room id/);
  });

  it('deletes snapshots', async () => {
    const store = new FileSnapshotStore(dir);
    await store.save(room().snapshot());
    await store.delete('ABC234');
    expect(await store.loadAll()).toEqual([]);
  });
});
