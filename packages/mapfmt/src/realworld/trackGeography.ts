// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import type { Coord, TrackLink } from '@librerails/core';
import type { ElevationSampler } from './elevation.js';
import type { GeoGrid } from './generate.js';

type LandMask = (lat: number, lon: number) => boolean;

// Ontario's Hudson Bay Lowlands ecozone, generalized by GeoHub to 0.1 degrees.
// https://geohub.lio.gov.on.ca/datasets/ecozone
export const LOWLANDS_SOURCE = 'Contains information licensed under the Open Government Licence – Ontario. Hudson Bay Lowlands ecozone from Geospatial Ontario.';
export const LOWLANDS_SCALE = 1000;
export const HUDSON_LOWLANDS = [[[
  -88862, 56840, -91712, 55115, -91222, 54842, -89462, 54493, -88180, 54048,
  -87745, 54046, -87436, 54296, -87160, 54088, -85983, 53989, -86331, 53638,
  -86110, 53584, -86209, 53513, -86011, 53226, -86363, 52603, -86171, 52351,
  -86495, 52177, -85624, 50145, -84012, 49945, -83339, 50400, -83177, 50133,
  -81629, 50177, -81381, 50316, -81473, 50450, -80701, 50581, -80862, 50686,
  -80577, 50866, -79517, 50677, -79516, 51460, -79801, 51157, -80385, 51339,
  -80689, 51846, -81391, 52120, -81546, 52443, -82283, 52977, -82113, 53268,
  -82126, 53820, -82437, 54255, -82198, 54804, -82253, 55109, -85043, 55274,
  -85903, 55655, -87431, 55999, -87973, 56462, -88862, 56840,
]]] as const;

/** A scale-aware approximation of the longest water span and steepest land grade. */
export function geographicLink(
  a: Coord,
  b: Coord,
  grid: GeoGrid,
  isLand: LandMask,
  landElevation: ElevationSampler | undefined,
): TrackLink | undefined {
  const spacing = grid.geo.spacingKm;
  const steps = Math.max(8, Math.min(80, Math.ceil(spacing / 0.75)));
  const sample = (fraction: number) => grid.toLatLon(a.q + fraction * (b.q - a.q), a.r + fraction * (b.r - a.r));
  let run = 0;
  let longest = 0;
  for (let i = 0; i < steps; i++) {
    const { lat, lon } = sample((i + 0.5) / steps);
    run = isLand(lat, lon) ? 0 : run + 1;
    longest = Math.max(run, longest);
  }

  const span = (longest * spacing) / steps;
  // Avoid charging for sub-pixel slivers. One short crossing can be bridged.
  const bridgeLimit = Math.max(1, Math.min(3, spacing / 3));
  const water = span >= 0.65 ? (span > bridgeLimit ? 'blocked' : 'bridge') : undefined;
  if (water === 'blocked') return { a, b, water };

  let gradeCost = 0;
  if (landElevation) {
    const intervals = Math.max(1, Math.min(8, Math.round(spacing / 3)));
    let last: number | undefined;
    for (let i = 0; i <= intervals; i++) {
      const { lat, lon } = sample(i / intervals);
      const metres = landElevation(lat, lon);
      if (last !== undefined && metres !== undefined) {
        const grade = Math.abs(metres - last) / ((spacing * 1000) / intervals);
        gradeCost = Math.max(gradeCost, grade >= 0.025 ? 2 : grade >= 0.01 ? 1 : 0);
      }
      last = metres;
    }
  }
  if (!water && !gradeCost) return undefined;
  return { a, b, ...(water ? { water } : {}), ...(gradeCost ? { gradeCost } : {}) };
}
