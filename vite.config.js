import { defineConfig } from 'vite';

// base './' so `npm run build` produces a folder that opens from any path,
// including a local file server or itch-like static host.
export default defineConfig({
  base: './',
  server: { port: 5173, strictPort: true },
  build: { target: 'es2022', sourcemap: true },
});
