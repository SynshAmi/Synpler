import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from './node_modules/vite/dist/node/index.js';
import { chromium } from '../apps/studio/node_modules/@playwright/test/index.mjs';

const spikesDir = path.dirname(fileURLToPath(import.meta.url));
const arg = process.argv[2] || 'all';

const server = await createServer({
  root: spikesDir,
  server: { port: 5174, strictPort: true },
});
await server.listen();

try {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--autoplay-policy=no-user-gesture-required'],
  });
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on('pageerror', (err) => console.error('[PAGEERROR]', err.message));
  page.on('console', (msg) => {
    console.log(`[CONSOLE ${msg.type()}]`, msg.text());
  });

  if (arg === 's6' || arg === 'all') {
    await page.goto('http://localhost:5174/s6-parity/spike-s6.html');
    const s6 = await page.evaluate(() => window.__runS6Parity());
    console.log('\n=== SPIKE S6 RESULTS ===');
    console.log(JSON.stringify(s6, null, 2));
  }

  if (arg === 's7' || arg === 'all') {
    await page.goto('http://localhost:5174/s7-signalsmith/spike-s7.html', { waitUntil: 'networkidle' });
    await page.waitForFunction(() => typeof window.__runS7 === 'function');
    const s7 = await page.evaluate(() => window.__runS7());
    console.log('\n=== SPIKE S7 RESULTS ===');
    console.log(JSON.stringify(s7, null, 2));
  }

  if (arg === 's4' || arg === 'all') {
    await page.goto('http://localhost:5174/s4-essentia/spike-s4.html', { waitUntil: 'networkidle' });
    await page.waitForFunction(() => typeof window.__runS4 === 'function');
    const s4 = await page.evaluate(() => window.__runS4());
    console.log('\n=== SPIKE S4 RESULTS ===');
    console.log(JSON.stringify(s4, null, 2));
  }

  if (arg === 's5' || arg === 'all') {
    await page.goto('http://localhost:5174/s5-basic-pitch/spike-s5.html', { waitUntil: 'networkidle' });
    await page.waitForFunction(() => typeof window.__runS5 === 'function');
    const s5 = await page.evaluate(() => window.__runS5());
    console.log('\n=== SPIKE S5 RESULTS ===');
    console.log(JSON.stringify(s5, null, 2));
  }

  if (arg === 's1-opfs' || arg === 'all') {
    await page.goto('http://localhost:5174/s1-capture/studio.html', { waitUntil: 'networkidle' });
    const s1Opfs = await page.evaluate(() => window.__runOpfs10MinStressTest());
    console.log('\n=== SPIKE S1 (OPFS 10-MIN STREAMING) ===');
    console.log(JSON.stringify(s1Opfs, null, 2));
  }

  if (arg === 's1-synth' || arg === 'all') {
    await page.goto('http://localhost:5174/s1-capture/studio.html', { waitUntil: 'networkidle' });
    const s1Synth = await page.evaluate(() => window.__runSyntheticCaptureTest());
    console.log('\n=== SPIKE S1 (SYNTHETIC MEDIASTREAM CAPTURE) ===');
    console.log(JSON.stringify(s1Synth, null, 2));
  }

  await browser.close();
} finally {
  await server.close();
}
