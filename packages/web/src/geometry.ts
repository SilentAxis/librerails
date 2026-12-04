// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * Board geometry: axial hex coordinates ↔ world pixels, and the camera that
 * maps world pixels to the screen. Pure functions, no DOM.
 */

import type { Board, BoardLayout, Coord, Milepost } from '@librerails/core';
import { coordKey } from '@librerails/core';

/** Distance from a milepost's centre to a hex corner, in world pixels. */
export const HEX_SIZE = 40;
const SQRT3 = Math.sqrt(3);

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** Axial coordinate → world pixels, for pointy-top (default) or flat-top hexes. */
export function toWorld(c: Coord, layout: BoardLayout = 'pointy'): Point {
  if (layout === 'flat') return { x: HEX_SIZE * 1.5 * c.q, y: HEX_SIZE * SQRT3 * (c.r + c.q / 2) };
  return { x: HEX_SIZE * SQRT3 * (c.q + c.r / 2), y: HEX_SIZE * 1.5 * c.r };
}

/** World pixels → fractional axial coordinate (inverse of `toWorld`). */
function fromWorld(p: Point, layout: BoardLayout): { q: number; r: number } {
  if (layout === 'flat') {
    const q = ((2 / 3) * p.x) / HEX_SIZE;
    return { q, r: (-p.x / 3 + (SQRT3 / 3) * p.y) / HEX_SIZE };
  }
  return { q: ((SQRT3 / 3) * p.x - p.y / 3) / HEX_SIZE, r: ((2 / 3) * p.y) / HEX_SIZE };
}

/** Distance between neighbouring mileposts, in world pixels. */
export const MILEPOST_SPACING = HEX_SIZE * SQRT3;

export interface Camera {
  /** World point shown at the screen origin. */
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

export const MIN_ZOOM = 0.05; // large imported maps must still fit a phone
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

/** The parts of a wheel event that say what the player meant. */
export interface WheelInput {
  readonly deltaX: number;
  readonly deltaY: number;
  /** 0: pixels, 1: lines, 2: pages. */
  readonly deltaMode: number;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
}

export type WheelIntent =
  | { readonly kind: 'zoom'; readonly factor: number }
  | { readonly kind: 'pan'; readonly dx: number; readonly dy: number };

/**
 * Tell a touchpad from a mouse wheel. Touchpads scroll in small pixel steps
 * and sideways too; two-finger scrolling should move the map, and a pinch
 * (sent as ctrl+wheel) zoom it. A mouse wheel moves in big notches and zooms.
 * `touchpadRecently` keeps a fast touchpad flick, whose steps grow big, from
 * suddenly zooming mid-gesture.
 */
export function readWheel(e: WheelInput, touchpadRecently: boolean): { intent: WheelIntent; touchpad: boolean } {
  const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
  const dx = e.deltaX * scale;
  const dy = e.deltaY * scale;
  if (e.ctrlKey || e.metaKey) {
    const step = Math.max(-60, Math.min(60, dy));
    return { intent: { kind: 'zoom', factor: Math.exp(-step * 0.01) }, touchpad: touchpadRecently };
  }
  if (e.shiftKey) return { intent: { kind: 'pan', dx: -(dx || dy), dy: 0 }, touchpad: touchpadRecently };
  // Not "is it a whole number": on a scaled display a mouse notch arrives as
  // e.g. 199.99999 px.
  const touchpad = touchpadRecently || dx !== 0 || (e.deltaMode === 0 && Math.abs(dy) < 40);
  if (touchpad) return { intent: { kind: 'pan', dx: -dx, dy: -dy }, touchpad };
  return { intent: { kind: 'zoom', factor: Math.exp(-dy * 0.0015) }, touchpad };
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
    const p = toWorld(m.coord, board.layout);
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
  readonly layout: BoardLayout;
  constructor(readonly board: Board) {
    this.layout = board.layout ?? 'pointy';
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
    const f = fromWorld(p, this.layout);
    const q0 = Math.round(f.q);
    const r0 = Math.round(f.r);
    let best: Milepost | undefined;
    let bestD = maxDist;
    for (let dq = -1; dq <= 1; dq++) {
      for (let dr = -1; dr <= 1; dr++) {
        const m = this.at({ q: q0 + dq, r: r0 + dr });
        if (!m) continue;
        const w = toWorld(m.coord, this.layout);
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
