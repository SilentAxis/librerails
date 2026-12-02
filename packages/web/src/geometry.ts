// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * Board geometry: axial hex coordinates ↔ world pixels, and the camera that
 * maps world pixels to the screen. Pure functions, no DOM.
 */

import type { Board, Coord, Milepost } from '@librerails/core';
import { coordKey } from '@librerails/core';

/** Distance from a milepost's centre to a hex corner, in world pixels. */
export const HEX_SIZE = 40;
const SQRT3 = Math.sqrt(3);

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** Pointy-top axial layout. */
export function toWorld(c: Coord): Point {
  return { x: HEX_SIZE * SQRT3 * (c.q + c.r / 2), y: HEX_SIZE * 1.5 * c.r };
}

/** Distance between neighbouring mileposts, in world pixels. */
export const MILEPOST_SPACING = HEX_SIZE * SQRT3;

export interface Camera {
  /** World point shown at the screen origin. */
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 4;

export const worldToScreen = (cam: Camera, p: Point): Point => ({
  x: (p.x - cam.x) * cam.zoom,
  y: (p.y - cam.y) * cam.zoom,
});

export const screenToWorld = (cam: Camera, p: Point): Point => ({
  x: p.x / cam.zoom + cam.x,
  y: p.y / cam.zoom + cam.y,
});

const clampZoom = (z: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

/** Zoom by `factor`, keeping the world point under `screen` fixed. */
export function zoomAt(cam: Camera, screen: Point, factor: number): Camera {
  const zoom = clampZoom(cam.zoom * factor);
  const w = screenToWorld(cam, screen);
  return { zoom, x: w.x - screen.x / zoom, y: w.y - screen.y / zoom };
}

export function panBy(cam: Camera, dxScreen: number, dyScreen: number): Camera {
  return { ...cam, x: cam.x - dxScreen / cam.zoom, y: cam.y - dyScreen / cam.zoom };
}

/** A camera that fits the whole board into a viewport, with padding. */
export function fitBoard(
  board: Board,
  width: number,
  height: number,
  pad = 48,
  /** Extra space kept clear at the bottom, e.g. for the floating action bar. */
  padBottom = 0,
): Camera {
  if (board.mileposts.length === 0 || width <= 0 || height <= 0) return { x: 0, y: 0, zoom: 1 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const m of board.mileposts) {
    const p = toWorld(m.coord);
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  const bw = maxX - minX + HEX_SIZE * 2;
  const bh = maxY - minY + HEX_SIZE * 2;
  const usableH = Math.max(1, height - padBottom);
  const zoom = clampZoom(Math.min((width - pad * 2) / bw, (usableH - pad * 2) / bh));
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  return { zoom, x: cx - width / 2 / zoom, y: cy - usableH / 2 / zoom };
}

/** Fast milepost lookup by coordinate. */
export class BoardIndex {
  readonly byKey = new Map<string, Milepost>();
  constructor(readonly board: Board) {
    for (const m of board.mileposts) this.byKey.set(coordKey(m.coord), m);
  }
  at(c: Coord): Milepost | undefined {
    return this.byKey.get(coordKey(c));
  }
  /**
   * The milepost nearest to a world point, if within `maxDist` world pixels.
   * Touch passes a larger radius than a mouse so fingers can hit targets.
   */
  nearest(p: Point, maxDist = MILEPOST_SPACING / 2): Milepost | undefined {
    // Round to the containing hex, then check it and its neighbours.
    const qf = ((SQRT3 / 3) * p.x - p.y / 3) / HEX_SIZE;
    const rf = ((2 / 3) * p.y) / HEX_SIZE;
    const q0 = Math.round(qf);
    const r0 = Math.round(rf);
    let best: Milepost | undefined;
    let bestD = maxDist;
    for (let dq = -1; dq <= 1; dq++) {
      for (let dr = -1; dr <= 1; dr++) {
        const m = this.at({ q: q0 + dq, r: r0 + dr });
        if (!m) continue;
        const w = toWorld(m.coord);
        const d = Math.hypot(w.x - p.x, w.y - p.y);
        if (d <= bestD) {
          best = m;
          bestD = d;
        }
      }
    }
    return best;
  }
}
