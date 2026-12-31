import { defineConfig } from 'vite';
import { serviceWorker } from '../tools/sw-plugin.mjs';

export default defineConfig(({ mode }) => ({
  // Relative paths let the same build run at a domain root or in a subfolder such as GitHub Pages.
  base: './',
  server: { port: 5173, strictPort: true, proxy: { '/api': { target: 'http://127.0.0.1:8787', ws: true } } },
  build: { target: 'es2022', chunkSizeWarningLimit: 4000 },
  // The apps already contain every file.
  plugins: mode === 'app' ? [] : [serviceWorker()],
}));
