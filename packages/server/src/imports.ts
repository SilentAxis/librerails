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
import type { Board } from '@librerails/core';
import { IMPORTED_LICENSE, listBuiltinMaps, loadBuiltinBoard, parseLrMap } from '@librerails/mapfmt';

/** `<repo>/imports`, from both `src/` (dev) and `dist/` (built); `IMPORTS_DIR` overrides. */
export function defaultImportsDir(): string {
  return process.env.IMPORTS_DIR ?? fileURLToPath(new URL('../../../imports', import.meta.url));
}

export interface MapInfo {
  readonly id: string;
  readonly name: string;
  /** True for maps converted from the operator's own files. */
  readonly imported: boolean;
}

export interface MapCatalog {
  list(): MapInfo[];
  load(id: string): Board;
}

/**
 * Built-in maps plus every `*.lrmap.json` in `importsDir`. Imported maps are
 * read once at startup; a broken file is reported and skipped.
 */
export function createMapCatalog(
  importsDir: string | null,
  log: (msg: string, err?: unknown) => void = () => {},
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

  return {
    list() {
      return [
        ...listBuiltinMaps().map((m) => ({ ...m, imported: false })),
        ...[...imported.values()].map((b) => ({ id: b.id, name: b.name, imported: true })),
      ];
    },
    load(id) {
      return imported.get(id) ?? loadBuiltinBoard(id);
    },
  };
}
