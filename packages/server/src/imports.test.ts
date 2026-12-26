// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 The LibreRails contributors

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IMPORTED_LICENSE, LRMAP_FORMAT, LRMAP_VERSION } from '@librerails/mapfmt';
import { createMapCatalog } from './imports.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'librerails-imports-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const map = (id: string, license = IMPORTED_LICENSE) => ({
  format: LRMAP_FORMAT,
  version: LRMAP_VERSION,
  id,
  name: `Map ${id}`,
  license,
  layout: 'flat',
  mileposts: [
    { q: 0, r: 0, terrain: 'plain', city: { name: 'X', size: 'small' } },
    { q: 1, r: 0, terrain: 'plain' },
  ],
});

describe('map catalog', () => {
  it('lists built-in maps and the operator’s imported maps', async () => {
    await writeFile(join(dir, 'imported-a.lrmap.json'), JSON.stringify(map('imported-a')));
    const errors: string[] = [];
    const cat = createMapCatalog(dir, (m) => errors.push(m));
    expect(cat.list()).toContainEqual({ id: 'demo-loop', name: 'Demo Loop', imported: false, greatCities: expect.objectContaining({ big: false }) });
    expect(cat.list()).toContainEqual({ id: 'imported-a', name: 'Map imported-a', imported: true, greatCities: { total: 0, joinable: 0, big: false } });
    expect(cat.load('imported-a').layout).toBe('flat');
    expect(cat.load('demo-loop').id).toBe('demo-loop');
    expect(cat.file('imported-a')).toBe('private'); // never handed out
    expect(errors).toEqual([]);
  });

  it('skips files that are broken, mislabelled, or could shadow a built-in map', async () => {
    await writeFile(join(dir, 'imported-b.lrmap.json'), '{broken');
    await writeFile(join(dir, 'imported-c.lrmap.json'), JSON.stringify(map('imported-c', 'CC-BY-SA-4.0')));
    await writeFile(join(dir, 'demo.lrmap.json'), JSON.stringify(map('demo-loop')));
    await writeFile(join(dir, 'notes.txt'), 'ignored');
    const errors: string[] = [];
    const cat = createMapCatalog(dir, (m) => errors.push(m));
    expect(cat.list().filter((m) => m.imported)).toEqual([]);
    expect(errors).toHaveLength(3);
    expect(() => cat.load('imported-b')).toThrow();
  });

  it('copes with a missing directory', () => {
    expect(createMapCatalog(join(dir, 'nope')).list().every((m) => !m.imported)).toBe(true);
    expect(createMapCatalog(null).list().length).toBeGreaterThan(0);
  });
});
