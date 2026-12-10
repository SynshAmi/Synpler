import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

function copyDirMerge(srcDir: string, destDir: string): void {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyDirMerge(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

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

      // Bundle built Studio & standalone Editor directly inside the extension so both launch without a dev server.
      const studioDistDir = path.resolve(__dirname, '../studio/dist');
      const studioIndex = path.join(studioDistDir, 'index.html');
      if (!fs.existsSync(studioIndex)) {
        throw new Error(
          `Missing Studio build at ${studioIndex}. Run "pnpm --filter @synpler/studio build" first.`,
        );
      }
      fs.copyFileSync(studioIndex, path.join(outDir, 'studio.html'));
      const studioEditor = path.join(studioDistDir, 'editor.html');
      if (fs.existsSync(studioEditor)) {
        fs.copyFileSync(studioEditor, path.join(outDir, 'editor.html'));
      }
      for (const folder of ['assets', 'worklets', 'instruments', 'models']) {
        copyDirMerge(path.join(studioDistDir, folder), path.join(outDir, folder));
      }

      // Expose stable worker URL for extension offscreen analysis
      const assetsDir = path.join(studioDistDir, 'assets');
      if (fs.existsSync(assetsDir)) {
        const analysisWorkerAsset = fs
          .readdirSync(assetsDir)
          .find((name) => /^analysis\.worker-.*\.js$/.test(name));
        if (analysisWorkerAsset) {
          fs.mkdirSync(path.join(outDir, 'workers'), { recursive: true });
          fs.writeFileSync(
            path.join(outDir, 'workers', 'analysis.worker.js'),
            `import '../assets/${analysisWorkerAsset}';\n`,
          );
        }
      }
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
        offscreen: path.resolve(__dirname, 'offscreen.html'),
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
