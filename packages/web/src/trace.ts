// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * Tracing over a picture in the map editor. The picture is placed on the
 * board by a transform from its pixels to board (world) points, set by
 * pinning two places on it to where they belong. The picture never leaves
 * this browser: it is kept in IndexedDB, next to the draft.
 */

import type { Point } from './geometry';

/** A canvas transform `[a, b, c, d, e, f]`: x' = a·x + c·y + e, y' = b·x + d·y + f. */
export type Affine = readonly [number, number, number, number, number, number];

export function apply(m: Affine, p: Point): Point {
  return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] };
}

/** The picture pixel under a board point (or null when the transform squashes everything). */
export function unapply(m: Affine, p: Point): Point | null {
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(det) < 1e-12) return null;
  const x = p.x - m[4];
  const y = p.y - m[5];
  return { x: (m[3] * x - m[2] * y) / det, y: (m[0] * y - m[1] * x) / det };
}

/** Lay a `w` × `h` picture over a box of the board, as large as fits, centred. */
export function fitTransform(w: number, h: number, box: { x0: number; y0: number; x1: number; y1: number }): Affine {
  const k = Math.min((box.x1 - box.x0) / w, (box.y1 - box.y0) / h);
  const e = (box.x0 + box.x1) / 2 - (w * k) / 2;
  const f = (box.y0 + box.y1) / 2 - (h * k) / 2;
  return [k, 0, 0, k, e, f];
}

/**
 * The move, turn and uniform scale that takes picture points `u1`, `u2` to
 * board points `w1`, `w2`: complex z = (w2 − w1) / (u2 − u1), t = w1 − z·u1.
 * Null when the two picture points are the same.
 */
export function twoPinTransform(u1: Point, w1: Point, u2: Point, w2: Point): Affine | null {
  const ux = u2.x - u1.x;
  const uy = u2.y - u1.y;
  const den = ux * ux + uy * uy;
  if (den < 1e-9) return null;
  const wx = w2.x - w1.x;
  const wy = w2.y - w1.y;
  const p = (wx * ux + wy * uy) / den;
  const q = (wy * ux - wx * uy) / den;
  return [p, q, -q, p, w1.x - (p * u1.x - q * u1.y), w1.y - (q * u1.x + p * u1.y)];
}

/* ---- keeping the picture in this browser ---- */

export interface StoredPicture {
  /** The map it belongs to. */
  readonly mapId: string;
  readonly blob: Blob;
  readonly m: Affine;
  readonly opacity: number;
}

const DB = 'librerails-editor';
const STORE = 'pictures';
const SLOT = 'current';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = fn(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

/** The picture kept for this map, if any. Only one is kept: the draft's. */
export async function loadPicture(mapId: string): Promise<StoredPicture | null> {
  try {
    const p = (await run('readonly', (s) => s.get(SLOT))) as StoredPicture | undefined;
    return p && p.mapId === mapId ? p : null;
  } catch {
    return null;
  }
}

export async function storePicture(p: StoredPicture | null): Promise<void> {
  try {
    if (p) await run('readwrite', (s) => s.put(p, SLOT));
    else await run('readwrite', (s) => s.delete(SLOT));
  } catch {
    /* storage blocked: the picture just is not kept */
  }
}
