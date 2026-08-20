import { defineConfig } from 'vite';
import { terrainSavePlugin } from './scripts/terrain-save-plugin.mjs';
import { surfaceSavePlugin } from './scripts/surface-save-plugin.mjs';

export default defineConfig(({ command }) => ({
  root: '.',
  base: './',
  build: {
    target: 'esnext',
    outDir: 'dist',
    assetsInlineLimit: 100000000,
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
      },
    },
  },
  // Dev-only: lets the in-browser terrain sculpt tools (task 37) and surface
  // paint brush (task 39) write edited tiles straight to public/terrain/ and
  // public/surface/. `command` is 'serve' for `vite`/`npm run dev` and
  // 'build' for `vite build`/`npm run build`, so these plugins — and the
  // endpoints they register — are absent from any production bundle and
  // from `vite preview`'s static file server.
  plugins: command === 'serve' ? [terrainSavePlugin(), surfaceSavePlugin()] : [],
}));
