// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import type { Board, Coord, Milepost } from './types.js';

export const coordKey = (c: Coord): string => `${c.q},${c.r}`;

export const sameCoord = (a: Coord, b: Coord): boolean => a.q === b.q && a.r === b.r;

/** Undirected key for a segment between two coords. */
export const segmentKey = (a: Coord, b: Coord): string => {
  const ka = coordKey(a);
  const kb = coordKey(b);
  return ka <= kb ? `${ka}~${kb}` : `${kb}~${ka}`;
};

/** Six neighbor directions on the axial grid. */
const DIRECTIONS: readonly Coord[] = [
  { q: 1, r: 0 },
  { q: -1, r: 0 },
  { q: 0, r: 1 },
  { q: 0, r: -1 },
  { q: 1, r: -1 },
  { q: -1, r: 1 },
];

export function neighbors(c: Coord): Coord[] {
  return DIRECTIONS.map((d) => ({ q: c.q + d.q, r: c.r + d.r }));
}

export function areAdjacent(a: Coord, b: Coord): boolean {
  return neighbors(a).some((n) => sameCoord(n, b));
}

export function milepostAt(board: Board, c: Coord): Milepost | undefined {
  return board.mileposts.find((m) => sameCoord(m.coord, c));
}
