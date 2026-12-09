import path from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    lib: {
      entry: path.resolve(__dirname, 'src/content.ts'),
      name: 'SynplerContentScript',
      formats: ['iife'],
      fileName: () => 'content.js',
    },
  },
});
