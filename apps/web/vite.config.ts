import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// Build info shown in About: the workspace version, the commit and when it was built.
const version: string = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;
const commit = (() => {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA.slice(0, 7);
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return '';
  }
})();

// base: './' so the same build works from a web server, Electron (app://) and Capacitor.
export default defineConfig({
  base: './',
  plugins: [react()],
  define: {
    __KOOP_VERSION__: JSON.stringify(version),
    __KOOP_COMMIT__: JSON.stringify(commit),
    __KOOP_BUILT__: JSON.stringify(new Date().toISOString()),
  },
  build: { outDir: 'dist', target: 'es2022', chunkSizeWarningLimit: 1024 },
  test: { environment: 'node', include: ['test/**/*.test.ts'] },
});
