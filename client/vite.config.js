import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => ({
  resolve: {
    alias: {
      '#world': fileURLToPath(new URL(mode === 'site' ? './src/site-world.js' : './src/world-api.js', import.meta.url)),
    },
  },
  server: {
    proxy: { '/api': 'http://127.0.0.1:4320' },
  },
}));
