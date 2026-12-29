import { defineConfig } from 'vite';

export default defineConfig({
  // Relative paths let the same build run at a domain root or in a subfolder such as GitHub Pages.
  base: './',
  server: { port: 5173, strictPort: true },
  preview: { port: 4173, strictPort: true },
  build: { target: 'es2022', chunkSizeWarningLimit: 4000 },
});
