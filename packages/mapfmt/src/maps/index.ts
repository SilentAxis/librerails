// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import type { Board } from '@librerails/core';
import type { LrMapFile } from '../lrmap.js';
import { parseLrMap } from '../lrmap.js';
import { demoLoopMap } from './demoLoop.js';

/** Built-in, original, CC-BY-SA-4.0 maps shipped with LibreRails. */
export const BUILTIN_MAPS: Readonly<Record<string, LrMapFile>> = {
  'demo-loop': demoLoopMap,
};

export interface BuiltinMapInfo {
  readonly id: string;
  readonly name: string;
}

export function listBuiltinMaps(): BuiltinMapInfo[] {
  return Object.values(BUILTIN_MAPS).map((m) => ({ id: m.id, name: m.name }));
}

/** Load a built-in map by id and validate it into an engine Board. */
export function loadBuiltinBoard(id: string): Board {
  const file = BUILTIN_MAPS[id];
  if (!file) throw new Error(`unknown built-in map: ${id}`);
  return parseLrMap(file);
}
