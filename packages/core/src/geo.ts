// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * Where a real-world board lies on the globe. Maps made from geography carry
 * the projection of their grid (see GeoGrid in mapfmt, which lays them out);
 * the engine only needs to know how far north or south a milepost is.
 */

import type { Board, Coord } from './types.js';

const EARTH_KM = 6371.0088;
const RAD = Math.PI / 180;

/** The latitude of a milepost in degrees, or null on a map that is no real place. */
export function latitudeAt(board: Board, c: Coord): number | null {
  const g = board.geo;
  if (!g) return null;
  const rows = c.r - g.originR;
  const x = g.spacingKm * (c.q - g.originQ + rows / 2);
  const y = -g.spacingKm * (Math.sqrt(3) / 2) * rows;
  const rho = Math.hypot(x, y);
  if (rho < 1e-9) return g.lat0;
  // The inverse of Lambert's azimuthal equal-area projection.
  const angle = 2 * Math.asin(Math.min(1, rho / (2 * EARTH_KM)));
  const sin = Math.cos(angle) * Math.sin(g.lat0 * RAD) + (y * Math.sin(angle) * Math.cos(g.lat0 * RAD)) / rho;
  return Math.asin(Math.max(-1, Math.min(1, sin))) / RAD;
}
