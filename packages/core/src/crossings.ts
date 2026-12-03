// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import type { Board, Coord, GameState } from './types.js';
import { coordKey, neighbors, segmentKey } from './grid.js';

/**
 * Which milepost-to-milepost segments cross a river, worked out once per board
 * from its `features`. River lines are in axial coordinates, the same space as
 * mileposts, and whether two straight lines cross does not depend on how the
 * grid is drawn, so the test needs no projection.
 */
const cache = new WeakMap<Board, ReadonlySet<string>>();

type Seg = readonly [number, number, number, number];

const cross = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number =>
  (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);

/** Does milepost edge p→q cross river piece s, away from the mileposts themselves? */
function crosses(p: Coord, q: Coord, s: Seg): boolean {
  const d1 = cross(s[0], s[1], s[2], s[3], p.q, p.r);
  const d2 = cross(s[0], s[1], s[2], s[3], q.q, q.r);
  const d3 = cross(p.q, p.r, q.q, q.r, s[0], s[1]);
  const d4 = cross(p.q, p.r, q.q, q.r, s[2], s[3]);
  // The edge's ends lie strictly on opposite sides of the river line, and the
  // river piece reaches the edge (touching it at an end counts).
  return d1 * d2 < 0 && d3 * d4 <= 0;
}

export function riverCrossings(board: Board): ReadonlySet<string> {
  const hit = cache.get(board);
  if (hit) return hit;
  const out = new Set<string>();
  const pieces: Seg[] = [];
  for (const f of board.features ?? []) {
    if (f.kind !== 'river') continue;
    for (let i = 0; i + 3 < f.path.length; i += 2) {
      pieces.push([f.path[i]!, f.path[i + 1]!, f.path[i + 2]!, f.path[i + 3]!]);
    }
  }
  if (pieces.length > 0) {
    // Bucket river pieces by unit cell so each edge checks only nearby pieces.
    const buckets = new Map<string, Seg[]>();
    for (const s of pieces) {
      for (let x = Math.floor(Math.min(s[0], s[2])); x <= Math.floor(Math.max(s[0], s[2])); x++) {
        for (let y = Math.floor(Math.min(s[1], s[3])); y <= Math.floor(Math.max(s[1], s[3])); y++) {
          const k = `${x},${y}`;
          const list = buckets.get(k);
          if (list) list.push(s);
          else buckets.set(k, [s]);
        }
      }
    }
    const onBoard = new Set(board.mileposts.map((m) => coordKey(m.coord)));
    for (const m of board.mileposts) {
      for (const n of neighbors(m.coord)) {
        const key = segmentKey(m.coord, n);
        if (out.has(key) || !onBoard.has(coordKey(n))) continue;
        const seen = new Set<Seg>();
        search: for (let x = Math.min(m.coord.q, n.q) - 1; x <= Math.max(m.coord.q, n.q); x++) {
          for (let y = Math.min(m.coord.r, n.r) - 1; y <= Math.max(m.coord.r, n.r); y++) {
            for (const s of buckets.get(`${x},${y}`) ?? []) {
              if (seen.has(s)) continue;
              seen.add(s);
              if (crosses(m.coord, n, s)) {
                out.add(key);
                break search;
              }
            }
          }
        }
      }
    }
  }
  cache.set(board, out);
  return out;
}

/** The bridge surcharge for building a segment between `a` and `b` (0 if no river is crossed). */
export function bridgeCost(state: GameState, a: Coord, b: Coord): number {
  const fee = state.ruleset.riverCrossingCost ?? 0;
  if (fee <= 0) return 0;
  return riverCrossings(state.board).has(segmentKey(a, b)) ? fee : 0;
}
