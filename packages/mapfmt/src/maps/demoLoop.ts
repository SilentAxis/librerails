// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors
//
// Original sandbox map (content licensed CC-BY-SA-4.0). This TS module is the
// authoritative built-in; maps/demo-loop.lrmap.json mirrors it as a format
// example. A test asserts this parses as a valid board.

import type { LrMapFile } from '../lrmap.js';

export const demoLoopMap: LrMapFile = {
  format: 'librerails-map',
  version: 1,
  id: 'demo-loop',
  name: 'Demo Loop',
  license: 'CC-BY-SA-4.0',
  attribution: 'The LibreRails contributors — original sandbox map',
  mileposts: [
    { q: 0, r: 0, terrain: 'plain', city: { name: 'Northport', size: 'major', produces: ['steel'], great: true } },
    { q: 1, r: 0, terrain: 'hill' },
    { q: 2, r: 0, terrain: 'plain', city: { name: 'Eastburg', size: 'medium', produces: ['grain'] } },
    { q: 2, r: 1, terrain: 'forest' },
    { q: 1, r: 1, terrain: 'plain', city: { name: 'Southville', size: 'small', produces: ['cattle'] } },
    { q: 0, r: 1, terrain: 'mountain' },
  ],
};
