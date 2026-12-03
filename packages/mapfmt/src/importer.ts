// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import type { Board } from '@librerails/core';
import type { LrMapFile } from './lrmap.js';
import { parseLrMap } from './lrmap.js';

/**
 * A converter from some external, user-owned map file into a LibreRails map.
 *
 * IMPORTANT (see docs/IP-POLICY.md): importers exist for INTEROPERABILITY with
 * files the user already legally owns. LibreRails ships no third-party content
 * and never redistributes imported maps. Importers reverse-engineer *formats*
 * (data structures), which are not copyrightable.
 */
export interface MapImporter {
  readonly id: string;
  readonly label: string;
  /** Lower-case, with the dot, e.g. ".ebm". */
  readonly extensions: readonly string[];
  /** Cheap check of the raw bytes to decide whether this importer applies. */
  sniff(bytes: Uint8Array): boolean;
  /** Convert user-supplied bytes into a map document. */
  convert(bytes: Uint8Array): ImportResult;
}

export interface ImportResult {
  readonly map: LrMapFile;
  /** Things that were skipped or guessed, for the user to see. */
  readonly warnings: readonly string[];
}

export class ImportError extends Error {
  override name = 'ImportError';
}

/** Marks an imported map: the user's own file, not for redistribution. */
export const IMPORTED_LICENSE = 'LicenseRef-user-supplied-not-redistributable';

const registry: MapImporter[] = [];

export function registerImporter(imp: MapImporter): void {
  registry.push(imp);
}

export function listImporters(): readonly MapImporter[] {
  return registry.slice();
}

/** Try every registered importer; throw if none recognizes the file. */
export function importMap(bytes: Uint8Array, extensionHint?: string): ImportResult {
  const ext = extensionHint?.toLowerCase();
  for (const imp of registry) {
    const extOk = ext ? imp.extensions.includes(ext) : true;
    if (extOk && imp.sniff(bytes)) {
      const result = imp.convert(bytes);
      parseLrMap(result.map); // never hand out a map the engine would reject
      return result;
    }
  }
  throw new ImportError('no registered importer recognized this file');
}

/** Convenience: import straight to an engine Board. */
export function importBoard(bytes: Uint8Array, extensionHint?: string): Board {
  return parseLrMap(importMap(bytes, extensionHint).map);
}
