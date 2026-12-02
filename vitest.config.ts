// SPDX-License-Identifier: AGPL-3.0-or-later
import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  resolve: {
    alias: {
      '@librerails/core': fileURLToPath(new URL('./packages/core/src/index.ts', import.meta.url)),
      '@librerails/mapfmt': fileURLToPath(new URL('./packages/mapfmt/src/index.ts', import.meta.url)),
    },
  },
  test: {
    include: ['packages/*/src/**/*.test.ts'],
  },
});
