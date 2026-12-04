// SPDX-License-Identifier: AGPL-3.0-or-later
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      // Use the engine source directly in dev/build so no pre-build step is needed.
      '@librerails/core': fileURLToPath(new URL('../core/src/index.ts', import.meta.url)),
      '@librerails/mapfmt': fileURLToPath(new URL('../mapfmt/src/index.ts', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    host: true, // reachable from phones/tablets on the same network
    proxy: {
      '/ws': { target: 'ws://localhost:8080', ws: true },
      '/healthz': { target: 'http://localhost:8080' },
      '/api': { target: 'http://localhost:8080' },
    },
  },
  build: { outDir: 'dist' },
});
