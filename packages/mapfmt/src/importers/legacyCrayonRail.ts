// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import type { Board } from '@librerails/core';
import { ImportError, registerImporter } from '../importer.js';

/**
 * Clean-room importer for legacy crayon-rail map files that a user already owns.
 *
 * The on-disk layout is to be reverse-engineered for interoperability only
 * (roadmap M5). We derive the *format* (a data-structure spec) and convert it to
 * the engine Board. We do NOT ship any such files, and this importer must never
 * be used to publish third-party content into the project. See docs/IP-POLICY.md.
 */
registerImporter({
  id: 'legacy-crayon-rail',
  label: 'Legacy crayon-rail map (import your own file)',
  // Extensions are filled in once the format work lands (M5).
  extensions: [],
  sniff(): boolean {
    // Format detection pending reverse-engineering (M5).
    return false;
  },
  toBoard(): Board {
    throw new ImportError('legacy crayon-rail import is not implemented yet (roadmap M5)');
  },
});
