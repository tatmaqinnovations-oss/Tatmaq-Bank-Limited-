import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));

// The look first-time visitors see (index.html carries it in a meta tag). Set VITE_DEFAULT_DISPLAY to classic or executive before the build to change it.
process.env.VITE_DEFAULT_DISPLAY ||= 'executive';

// In production the API server serves the built files from client/dist, so the browser only ever talks to one origin.
export default defineConfig({
  root,
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true, sourcemap: false, chunkSizeWarningLimit: 900 },
  server: { host: '0.0.0.0', port: 5173, allowedHosts: true, proxy: { '/api': 'http://127.0.0.1:3000' } },
});
