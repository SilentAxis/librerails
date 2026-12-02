// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import type { Board } from '@librerails/core';

/**
 * A converter from some external, user-owned map file into an engine Board.
 *
 * IMPORTANT (see docs/IP-POLICY.md): importers exist for INTEROPERABILITY with
 * files the user already legally owns. LibreRails ships no third-party content
 * and never redistributes imported maps. Importers reverse-engineer *formats*
 * (data structures), which are not copyrightable.
 */
export interface MapImporter {
  readonly id: string;
  readonly label: string;
  readonly extensions: readonly string[];
  /** Cheap check of the raw bytes to decide whether this importer applies. */
  sniff(bytes: Uint8Array): boolean;
  /** Convert user-supplied bytes into an engine Board. */
  toBoard(bytes: Uint8Array): Board;
}

export class ImportError extends Error {
  override name = 'ImportError';
}

const registry: MapImporter[] = [];

export function registerImporter(imp: MapImporter): void {
  registry.push(imp);
}

export function listImporters(): readonly MapImporter[] {
  return registry.slice();
}

/** Try every registered importer; throw if none recognizes the file. */
export function importMap(bytes: Uint8Array, extensionHint?: string): Board {
  const ext = extensionHint?.toLowerCase();
  for (const imp of registry) {
    const extOk = ext ? imp.extensions.includes(ext) : true;
    if (extOk && imp.sniff(bytes)) return imp.toBoard(bytes);
  }
  throw new ImportError('no registered importer recognized this file');
}
