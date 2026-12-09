import { defineConfig } from 'vite';

export default defineConfig({
  optimizeDeps: {
    exclude: ['signalsmith-stretch'],
  },
  server: {
    port: 5174,
    strictPort: true,
  },
  worker: {
    format: 'es',
  },
});
