import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// base: './' so the same build works from a web server, Electron (app://) and Capacitor.
export default defineConfig({
  base: './',
  plugins: [react()],
  build: { outDir: 'dist', target: 'es2022', chunkSizeWarningLimit: 1024 },
  test: { environment: 'node', include: ['test/**/*.test.ts'] },
});
