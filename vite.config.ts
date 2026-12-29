import { defineConfig } from 'vite';

export default defineConfig({
  root: 'src/web',
  server: {
    port: 5173,
    strictPort: false,
  },
  build: {
    outDir: '../../dist/web',
    emptyOutDir: true,
  },
});
