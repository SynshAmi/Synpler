import { execSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../..');
const fixturesDir = path.resolve(__dirname, '../fixtures/generated');
const mlServiceDir = path.resolve(repoRoot, 'services/ml');
const mlPython =
  process.platform === 'win32'
    ? path.join(mlServiceDir, '.venv/Scripts/python.exe')
    : path.join(mlServiceDir, '.venv/bin/python');

interface AssetSnapshot {
  id: string;
  name: string;
  kind: string;
  analysis?: {
    status: string;
    bpm?: number;
    key?: string;
    scale?: string;
    bpmNote?: string;
    keyNote?: string;
    beatsSec?: number[];
  };
}

function makeShortClipWav(tempDir: string): string {
  const sr = 48000;
  const durSec = 1.1;
  const frames = Math.round(sr * durSec);
  const dataBytes = frames * 4;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);
  let off = 44;
  for (let i = 0; i < frames; i++) {
    const t = i / sr;
    const v =
      0.22 * Math.sin(2 * Math.PI * 261.63 * t) +
      0.22 * Math.sin(2 * Math.PI * 329.63 * t) +
      0.22 * Math.sin(2 * Math.PI * 392.0 * t);
    const s = Math.round(v * 32767);
    buf.writeInt16LE(s, off);
    buf.writeInt16LE(s, off + 2);
    off += 4;
  }
  const p = path.join(tempDir, 'short-1.1s-cmaj.wav');
  fs.writeFileSync(p, buf);
  return p;
}

async function waitForHealth(url: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/health`);
      if (res.ok) return;
    } catch {
      // Retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`ML backend at ${url} did not become healthy`);
}

function killTree(proc: ChildProcess | null): void {
  if (!proc?.pid) return;
  try {
    if (process.platform === 'win32') {
      execSync(`taskkill /F /T /PID ${proc.pid}`, { stdio: 'ignore' });
    } else {
      proc.kill('SIGKILL');
    }
  } catch {
    // Ignore
  }
}

test.describe('M-R2B Reliable Analysis & Stem Workflow', () => {
  test('prevents false-positive BPM/Key on silence, clicks, drums, melody, and short clips in live Essentia worker', async ({
    page,
  }) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'synpler-mr2b-'));
    const shortClipPath = makeShortClipWav(tmpDir);
    try {
      await page.addInitScript(() => {
        (window as unknown as Record<string, unknown>)['__SYNPLER_TEST__'] = true;
      });
      await page.goto('/');
      await expect(page.getByTestId('arrangement-workspace')).toBeVisible({ timeout: 15_000 });

      await page.getByTestId('library-toggle-btn').click();
      await expect(page.getByTestId('library-sidebar')).toBeVisible();

      await page.getByTestId('import-file-input').setInputFiles([
        path.join(fixturesDir, 'silence-5s.wav'),
        path.join(fixturesDir, 'click-120bpm.wav'),
        path.join(fixturesDir, 'drum-loop-100bpm.wav'),
        path.join(fixturesDir, 'melody-sine.wav'),
        path.join(fixturesDir, 'chords-c-major.wav'),
        path.join(fixturesDir, 'chords-a-minor.wav'),
        shortClipPath,
      ]);

      await expect
        .poll(
          async () =>
            page.evaluate(() => {
              const api = (
                window as unknown as {
                  __SYNPLER_TEST_API__: {
                    getState: () => { assets: Record<string, AssetSnapshot> };
                  };
                }
              ).__SYNPLER_TEST_API__;
              const list = Object.values(api.getState().assets);
              return list.length === 7 && list.every((a) => a.analysis?.status === 'done');
            }),
          { timeout: 35_000 },
        )
        .toBe(true);

      const assets = await page.evaluate(() => {
        const api = (
          window as unknown as {
            __SYNPLER_TEST_API__: { getState: () => { assets: Record<string, AssetSnapshot> } };
          }
        ).__SYNPLER_TEST_API__;
        return Object.values(api.getState().assets);
      });
      const byName = new Map(assets.map((a) => [a.name, a]));

      // Silence -> zero BPM & zero Key, honest explanation
      const silence = byName.get('silence-5s')!.analysis!;
      expect(silence.bpm).toBeUndefined();
      expect(silence.beatsSec).toBeUndefined();
      expect(silence.key).toBeUndefined();
      expect(silence.bpmNote).toContain('too quiet');

      // Clicks & drums -> accurate BPM, zero fabricated Key
      const clicks = byName.get('click-120bpm')!.analysis!;
      expect(clicks.bpm).toBeGreaterThanOrEqual(119);
      expect(clicks.bpm).toBeLessThanOrEqual(121);
      expect(clicks.key).toBeUndefined();

      const drums = byName.get('drum-loop-100bpm')!.analysis!;
      expect(drums.bpm).toBeGreaterThanOrEqual(99);
      expect(drums.bpm).toBeLessThanOrEqual(101);
      expect(drums.key).toBeUndefined();

      // Melody (unpulsed) -> C major accurate, zero fabricated BPM
      const melody = byName.get('melody-sine')!.analysis!;
      expect(melody.key).toBe('C');
      expect(melody.scale).toBe('major');
      expect(melody.bpm).toBeUndefined();

      // Chords -> accurate Key & BPM
      const cmaj = byName.get('chords-c-major')!.analysis!;
      expect(cmaj.key).toBe('C');
      expect(cmaj.scale).toBe('major');
      expect(cmaj.bpm).toBeGreaterThan(85);

      const amin = byName.get('chords-a-minor')!.analysis!;
      expect(amin.key).toBe('A');
      expect(amin.scale).toBe('minor');

      // Short clip -> honest <2s note, no bogus BPM
      const shortRes = byName.get('short-1.1s-cmaj')!.analysis!;
      expect(shortRes.bpm).toBeUndefined();
      expect(shortRes.bpmNote).toContain('under 2s');

      // Click silence-5s in Library to open it in Audio Track drawer -> verify honest unavailable notes
      await page.getByText('silence-5s', { exact: true }).click();
      await expect(page.getByTestId('bottom-editor-dock')).toBeVisible();
      await expect(page.getByTestId('analysis-bpm-value')).toHaveText('—');
      await expect(page.getByTestId('analysis-bpm-note')).toContainText('too quiet');
      await expect(page.getByTestId('analysis-key-value')).toHaveText('—');
      await expect(page.getByTestId('analysis-key-note')).toContainText('too quiet');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test.describe('Stem preview and direct Add Stems to Arrangement flow', () => {
    let serverProc: ChildProcess | null = null;
    const mlPort = 8767;
    const mlUrl = `http://127.0.0.1:${mlPort}`;

    test.beforeAll(async () => {
      serverProc = spawn(
        mlPython,
        ['-m', 'uvicorn', 'synpler_ml.main:app', '--host', '127.0.0.1', '--port', String(mlPort)],
        {
          cwd: mlServiceDir,
          env: { ...process.env, SYNPLER_FAKE_SEPARATOR: 'normal' },
          stdio: 'pipe',
        },
      );
      await waitForHealth(mlUrl, 20_000);
    });

    test.afterAll(() => {
      killTree(serverProc);
      serverProc = null;
    });

    test('separates stems, previews synced stems, and adds stem tracks directly to Arrangement', async ({
      page,
    }) => {
      await page.addInitScript((url) => {
        (window as unknown as Record<string, unknown>)['__SYNPLER_TEST__'] = true;
        localStorage.setItem('synpler.settings.v1', JSON.stringify({ mlBaseUrl: url }));
      }, mlUrl);

      await page.goto('/');
      await expect(page.getByTestId('arrangement-workspace')).toBeVisible({ timeout: 15_000 });

      await page.getByTestId('library-toggle-btn').click();
      await page.getByTestId('import-file-input').setInputFiles(path.join(fixturesDir, 'chords-c-major.wav'));
      await expect(page.getByRole('button', { name: 'To DAW' }).first()).toBeVisible({ timeout: 10_000 });
      await page.getByRole('button', { name: 'To DAW' }).first().click();

      await page.locator('[data-testid^="daw-clip-"]').first().click();
      await expect(page.getByTestId('lab-separate-stems-btn')).toBeVisible({ timeout: 10_000 });

      await page.getByTestId('lab-separate-stems-btn').click();
      await expect(page.getByTestId('stems-start-btn')).toBeEnabled({ timeout: 10_000 });
      await page.getByTestId('stems-start-btn').click();

      // StemPreviewMixer renders prominently near the top of the Audio Track drawer
      await expect(page.getByTestId('stem-preview-mixer')).toBeVisible({ timeout: 20_000 });
      await page.getByTestId('stem-mixer-play-btn').click();
      await expect(page.getByTestId('stem-mixer-play-btn')).toHaveText('Stop Stems');
      await page.getByTestId('stem-mixer-play-btn').click();

      await page.getByTestId('send-all-stems-daw-btn').click();
      await expect(page.getByTestId('stems-added-notice')).toContainText('Added 4 stem tracks');
      // 1 original clip + 4 aligned stem clips = 5 clips across tracks
      await expect(page.locator('[data-testid^="daw-clip-"]')).toHaveCount(5);
    });
  });
});
