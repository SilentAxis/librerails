// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

export * from './lrmap.js';
export * from './importer.js';

// Register built-in importers (side effects).
import './importers/legacyCrayonRail.js';
