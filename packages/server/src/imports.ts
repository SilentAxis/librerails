// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * Maps imported from files the server operator owns. They live in a local,
 * git-ignored directory (default `imports/`), are listed and played on this
 * server only, and are never bundled or redistributed (docs/IP-POLICY.md).
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { countGreatCities } from '@librerails/core';
import type { Board, GreatCityCount } from '@librerails/core';
import { BUILTIN_MAPS, IMPORTED_LICENSE, listBuiltinMaps, loadBuiltinBoard, parseLrMap, type LrMapFile } from '@librerails/mapfmt';
import type { UserMapStore } from './usermaps.js';

/** `<repo>/imports`, from both `src/` (dev) and `dist/` (built); `IMPORTS_DIR` overrides. */
export function defaultImportsDir(): string {
  return process.env.IMPORTS_DIR ?? fileURLToPath(new URL('../../../imports', import.meta.url));
}

export interface MapInfo {
  readonly id: string;
  readonly name: string;
  /** True for maps converted from the operator's own files. */
  readonly imported: boolean;
  /** True for maps players made in the editor and saved here. */
  readonly custom?: boolean;
  /** Who saved a custom map. */
  readonly author?: string;
  /** Its great cities, so the setup screen can say what it takes to win. */
  readonly greatCities: GreatCityCount;
}

export interface MapCatalog {
  list(): MapInfo[];
  load(id: string): Board;
  /**
   * The map file, for the editor to open: built-in and saved maps only.
   * `private` for imported maps, which are never handed out.
   */
  file(id: string): LrMapFile | 'private' | undefined;
}

/** Counting walks the whole map, so each board is counted once. */
const counted = new WeakMap<Board, GreatCityCount>();
function greatCitiesOf(board: Board): GreatCityCount {
  let n = counted.get(board);
  if (!n) counted.set(board, (n = countGreatCities(board)));
  return n;
}

/**
 * Built-in maps plus every `*.lrmap.json` in `importsDir`. Imported maps are
 * read once at startup; a broken file is reported and skipped.
 */
export function createMapCatalog(
  importsDir: string | null,
  log: (msg: string, err?: unknown) => void = () => {},
  userMaps?: UserMapStore,
): MapCatalog {
  const imported = new Map<string, Board>();
  if (importsDir) {
    let names: string[] = [];
    try {
      names = readdirSync(importsDir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log(`cannot read imports dir ${importsDir}`, err);
    }
    for (const name of names.filter((n) => n.endsWith('.lrmap.json')).sort()) {
      try {
        const json: unknown = JSON.parse(readFileSync(join(importsDir, name), 'utf8'));
        const board = parseLrMap(json);
        if (!board.id.startsWith('imported-')) throw new Error('imported map ids must start with "imported-"');
        const license = (json as { license?: unknown }).license;
        if (license !== IMPORTED_LICENSE) throw new Error('not marked as a user-supplied import');
        imported.set(board.id, board);
      } catch (err) {
        log(`skipping imported map ${name}`, err);
      }
    }
  }

  const builtin = listBuiltinMaps().map((m) => ({ ...m, imported: false, greatCities: greatCitiesOf(loadBuiltinBoard(m.id)) }));

  return {
    list() {
      return [
        ...builtin,
        ...[...imported.values()].map((b) => ({ id: b.id, name: b.name, imported: true, greatCities: greatCitiesOf(b) })),
        ...(userMaps?.list() ?? []).map((m) => ({
          id: m.id,
          name: m.name,
          imported: false,
          custom: true,
          author: m.author,
          greatCities: greatCitiesOf(userMaps!.load(m.id)!),
        })),
      ];
    },
    load(id) {
      return imported.get(id) ?? userMaps?.load(id) ?? loadBuiltinBoard(id);
    },
    file(id) {
      if (imported.has(id)) return 'private';
      return userMaps?.file(id) ?? BUILTIN_MAPS[id];
    },
  };
}
