// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * Maps players made in the map editor and saved on this server. Each lives in
 * `<dir>/<id>.lrmap.json`, with `<id>.meta.json` beside it holding who saved
 * it, when, and a hash of the key that lets them change or delete it again.
 * There are no accounts: the key, kept in the maker's browser, is the proof.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Board } from '@librerails/core';
import { forPlay, IMPORTED_LICENSE, parseLrMap, type LrMapFile } from '@librerails/mapfmt';

export const USER_MAP_PREFIX = 'custom-';
export const MAX_USER_MAPS = 500;
export const MAX_MILEPOSTS = 20000;

export interface UserMapInfo {
  readonly id: string;
  readonly name: string;
  readonly author: string;
  readonly updated: string;
}

interface Meta extends UserMapInfo {
  readonly created: string;
  readonly keyHash: string;
}

interface Entry {
  readonly meta: Meta;
  readonly file: LrMapFile;
  readonly board: Board;
}

/** A refusal to show the player, with the HTTP status that fits. */
export class UserMapError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const hashKey = (key: string): string => createHash('sha256').update(key).digest('hex');

function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && timingSafeEqual(x, y);
}

function slug(name: string): string {
  return (
    name
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 32) || 'map'
  );
}

const cleanText = (v: unknown, max: number): string =>
  typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';

/**
 * Check an uploaded map and put it in the form this server keeps: water left
 * out, the server's id, a name, and a licence (CC-BY-SA-4.0 unless it says
 * otherwise). Imported maps can never be shared this way.
 */
export function cleanUserMap(raw: unknown, id: string): { file: LrMapFile; board: Board } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new UserMapError(400, 'that is not a map');
  const doc = raw as LrMapFile;
  if (doc.license === IMPORTED_LICENSE || String(doc.id ?? '').startsWith('imported-')) {
    throw new UserMapError(403, 'maps imported from your own files stay private and cannot be shared');
  }
  if (!Array.isArray(doc.mileposts)) throw new UserMapError(400, 'that is not a map');
  const name = cleanText(doc.name, 60) || 'Untitled map';
  const file: LrMapFile = forPlay({
    ...doc,
    id,
    name,
    license: cleanText(doc.license, 60) || 'CC-BY-SA-4.0',
    ...(doc.attribution !== undefined ? { attribution: cleanText(doc.attribution, 500) } : {}),
  });
  if (file.mileposts.length > MAX_MILEPOSTS) {
    throw new UserMapError(413, `a map can have at most ${MAX_MILEPOSTS} land mileposts`);
  }
  let board: Board;
  try {
    board = parseLrMap(file);
  } catch (e) {
    throw new UserMapError(400, (e as Error).message);
  }
  const cities = board.mileposts.filter((m) => m.city);
  if (cities.length < 2) throw new UserMapError(400, 'a map needs at least two cities');
  if (!cities.some((m) => m.city!.produces.length > 0)) throw new UserMapError(400, 'no city on the map produces anything');
  return { file, board };
}

export class UserMapStore {
  private readonly maps = new Map<string, Entry>();

  private constructor(
    private readonly dir: string,
    private readonly limit: number,
  ) {}

  /** Open (and create) the folder, reading the maps already in it; a broken one is reported and skipped. */
  static open(dir: string, log: (msg: string, err?: unknown) => void = () => {}, limit = MAX_USER_MAPS): UserMapStore {
    const store = new UserMapStore(dir, limit);
    mkdirSync(dir, { recursive: true });
    for (const name of readdirSync(dir).filter((n) => n.endsWith('.meta.json'))) {
      const id = name.slice(0, -'.meta.json'.length);
      try {
        const meta = JSON.parse(readFileSync(join(dir, name), 'utf8')) as Meta;
        const raw: unknown = JSON.parse(readFileSync(join(dir, `${id}.lrmap.json`), 'utf8'));
        const { file, board } = cleanUserMap(raw, id);
        store.maps.set(id, { meta: { ...meta, id, name: file.name }, file, board });
      } catch (err) {
        log(`skipping saved map ${id}`, err);
      }
    }
    return store;
  }

  get size(): number {
    return this.maps.size;
  }

  list(): UserMapInfo[] {
    return [...this.maps.values()]
      .map(({ meta }) => ({ id: meta.id, name: meta.name, author: meta.author, updated: meta.updated }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  has(id: string): boolean {
    return this.maps.has(id);
  }

  load(id: string): Board | undefined {
    return this.maps.get(id)?.board;
  }

  file(id: string): LrMapFile | undefined {
    return this.maps.get(id)?.file;
  }

  /** Save a new map; returns its id and the key that lets its maker change it. */
  async create(raw: unknown, author: string, now: Date): Promise<{ id: string; key: string; name: string }> {
    if (this.maps.size >= this.limit) throw new UserMapError(507, 'this server has no room for more maps');
    const name = cleanText((raw as { name?: unknown } | null)?.name, 60) || 'Untitled map';
    let id: string;
    do id = `${USER_MAP_PREFIX}${slug(name)}-${randomBytes(3).toString('hex')}`;
    while (this.maps.has(id));
    const key = randomBytes(24).toString('base64url');
    const { file, board } = cleanUserMap(raw, id);
    const at = now.toISOString();
    const meta: Meta = { id, name: file.name, author: cleanText(author, 32) || 'someone', created: at, updated: at, keyHash: hashKey(key) };
    await this.write(id, file, meta);
    this.maps.set(id, { meta, file, board });
    return { id, key, name: file.name };
  }

  /** Replace a map with a new version, given its key. */
  async update(id: string, key: string, raw: unknown, author: string, now: Date): Promise<{ id: string; name: string }> {
    const entry = this.authorize(id, key);
    const { file, board } = cleanUserMap(raw, id);
    const meta: Meta = {
      ...entry.meta,
      name: file.name,
      author: cleanText(author, 32) || entry.meta.author,
      updated: now.toISOString(),
    };
    await this.write(id, file, meta);
    this.maps.set(id, { meta, file, board });
    return { id, name: file.name };
  }

  async remove(id: string, key: string): Promise<void> {
    this.authorize(id, key);
    this.maps.delete(id);
    await Promise.all([
      unlink(join(this.dir, `${id}.meta.json`)).catch(() => {}),
      unlink(join(this.dir, `${id}.lrmap.json`)).catch(() => {}),
    ]);
  }

  private authorize(id: string, key: string): Entry {
    const entry = this.maps.get(id);
    if (!entry) throw new UserMapError(404, 'no such map');
    if (!key || !sameHash(hashKey(key), entry.meta.keyHash)) {
      throw new UserMapError(403, 'only the browser that saved this map can change it');
    }
    return entry;
  }

  /** Write both files, each through a temporary file so a crash never leaves half a map. */
  private async write(id: string, file: LrMapFile, meta: Meta): Promise<void> {
    const put = async (name: string, body: string) => {
      const tmp = join(this.dir, `.${name}.tmp`);
      await writeFile(tmp, body);
      await rename(tmp, join(this.dir, name));
    };
    await put(`${id}.lrmap.json`, JSON.stringify(file));
    await put(`${id}.meta.json`, JSON.stringify(meta));
  }
}
