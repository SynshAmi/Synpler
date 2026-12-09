import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  optimizeDeps: {
    include: ['@breezystack/lamejs', 'fflate', 'comlink', '@spotify/basic-pitch', '@tensorflow/tfjs'],
    exclude: ['signalsmith-stretch'],
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  worker: {
    format: 'es',
  },
});
