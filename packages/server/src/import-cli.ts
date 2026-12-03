// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

/**
 * Convert a map file you own into a local LibreRails map:
 *
 *   npm run import-map -- path/to/map.ebm [--out imports]
 *
 * The result goes into a git-ignored directory and is only ever played on
 * your own server. Never commit or share imported maps (docs/IP-POLICY.md).
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { importMap, ImportError, parseLrMap } from '@librerails/mapfmt';
import { defaultImportsDir } from './imports.js';

function main(argv: string[]): number {
  const args = argv.slice(2);
  const outIdx = args.indexOf('--out');
  const outDir = outIdx >= 0 ? resolve(args[outIdx + 1] ?? 'imports') : defaultImportsDir();
  const files = args.filter((a, i) => !a.startsWith('--') && (outIdx < 0 || i !== outIdx + 1));
  if (files.length === 0) {
    console.error('usage: npm run import-map -- <map file> [--out <dir>]');
    return 2;
  }

  console.log('Importing map files you own, for your own local play only.');
  console.log('Imported maps are not redistributable: never commit or share them.\n');

  let failed = 0;
  for (const file of files) {
    try {
      const { map, warnings } = importMap(readFileSync(file), extname(file).toLowerCase());
      const board = parseLrMap(map);
      mkdirSync(outDir, { recursive: true });
      const target = join(outDir, `${map.id}.lrmap.json`);
      writeFileSync(target, JSON.stringify(map), 'utf8');
      const cities = board.mileposts.filter((m) => m.city).length;
      console.log(`${basename(file)} → ${target}`);
      console.log(`  ${board.mileposts.length} mileposts, ${cities} cities, layout ${board.layout ?? 'pointy'}`);
      for (const w of warnings) console.log(`  note: ${w}`);
    } catch (err) {
      failed++;
      const msg = err instanceof ImportError || err instanceof Error ? err.message : String(err);
      console.error(`${basename(file)}: ${msg}`);
    }
  }
  if (failed === 0) console.log(`\nRestart the server (IMPORTS_DIR=${outDir}) to play the imported map(s).`);
  return failed === 0 ? 0 : 1;
}

process.exitCode = main(process.argv);
