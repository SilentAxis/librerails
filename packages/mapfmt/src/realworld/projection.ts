// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * Lambert azimuthal equal-area projection around a centre point, in
 * kilometres: x east, y north. Areas stay true and shapes near the centre
 * stay close, so a region of any size and latitude looks right.
 */

const R = 6371.0088;
const rad = Math.PI / 180;

export interface Projection {
  readonly lat0: number;
  readonly lon0: number;
  forward(lat: number, lon: number): { x: number; y: number };
  inverse(x: number, y: number): { lat: number; lon: number };
}

export function azimuthalEqualArea(lat0: number, lon0: number): Projection {
  const phi0 = lat0 * rad;
  const sin0 = Math.sin(phi0);
  const cos0 = Math.cos(phi0);
  return {
    lat0,
    lon0,
    forward(lat, lon) {
      const phi = lat * rad;
      const dl = (lon - lon0) * rad;
      const k = Math.sqrt(2 / Math.max(1e-12, 1 + sin0 * Math.sin(phi) + cos0 * Math.cos(phi) * Math.cos(dl)));
      return {
        x: R * k * Math.cos(phi) * Math.sin(dl),
        y: R * k * (cos0 * Math.sin(phi) - sin0 * Math.cos(phi) * Math.cos(dl)),
      };
    },
    inverse(x, y) {
      const rho = Math.hypot(x, y);
      if (rho < 1e-9) return { lat: lat0, lon: lon0 };
      const c = 2 * Math.asin(Math.min(1, rho / (2 * R)));
      const sinC = Math.sin(c);
      const cosC = Math.cos(c);
      const lat = Math.asin(cosC * sin0 + (y * sinC * cos0) / rho) / rad;
      const lon = lon0 + Math.atan2(x * sinC, rho * cos0 * cosC - y * sin0 * sinC) / rad;
      return { lat, lon: ((((lon + 180) % 360) + 360) % 360) - 180 };
    },
  };
}
