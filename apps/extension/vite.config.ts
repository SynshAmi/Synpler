import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

function buildManifestPlugin(): Plugin {
  return {
    name: 'synpler-manifest-generator',
    writeBundle(options) {
      const outDir = options.dir ?? path.resolve(__dirname, 'dist');
      const studioUrlsRaw = process.env['STUDIO_URLS'] ?? 'http://localhost:5173';
      const studioOrigins = studioUrlsRaw
        .split(',')
        .map((s) => s.trim().replace(/\/+$/, ''))
        .filter(Boolean)
        .map((u) => `${u}/*`);

      const templatePath = path.resolve(__dirname, 'manifest.template.json');
      const template = JSON.parse(fs.readFileSync(templatePath, 'utf-8')) as Record<string, unknown>;
      template['host_permissions'] = studioOrigins;
      const contentScripts = template['content_scripts'] as Array<{ matches: string[] }>;
      if (contentScripts[0]) {
        contentScripts[0].matches = studioOrigins;
      }
      fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(template, null, 2));
    },
  };
}

export default defineConfig({
  plugins: [react(), buildManifestPlugin()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        popup: path.resolve(__dirname, 'popup.html'),
        background: path.resolve(__dirname, 'src/background.ts'),
      },
      output: {
        entryFileNames: '[name].js',
        chunkFileNames: 'chunks/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
});
