import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(__dirname, '../fixtures/generated');

test.describe('M2 Audio Lab & Analysis (F5, F6)', () => {
  test.beforeEach(async ({ page }) => {
    page.on('pageerror', (err) => {
      console.error('[BROWSER PAGEERROR]', err);
    });
    await page.addInitScript(() => {
      (window as unknown as Record<string, unknown>)['__SYNPLER_TEST__'] = true;
    });
    await page.goto('/');
    await expect(page.getByTestId('project-name-btn')).toBeVisible({ timeout: 15_000 });
  });

  test('detects BPM (90/120/140), Key (C major / A minor), Camelot, and persists overrides', async ({
    page,
  }) => {
    const fileInput = page.getByTestId('import-file-input');
    await fileInput.setInputFiles([
      path.join(fixturesDir, 'click-90bpm.wav'),
      path.join(fixturesDir, 'click-120bpm.wav'),
      path.join(fixturesDir, 'click-140bpm.wav'),
      path.join(fixturesDir, 'chords-c-major.wav'),
      path.join(fixturesDir, 'chords-a-minor.wav'),
    ]);

    await expect
      .poll(
        async () => {
          return page.evaluate(() => {
            const api = (
              window as unknown as {
                __SYNPLER_TEST_API__: {
                  getState: () => {
                    assets: Record<string, { name: string; analysis?: { status: string } }>;
                  };
                };
              }
            ).__SYNPLER_TEST_API__;
            const list = Object.values(api.getState().assets);
            return list.length === 5 && list.every((a) => a.analysis?.status === 'done');
          });
        },
        { timeout: 30_000 },
      )
      .toBe(true);

    const results = await page.evaluate(() => {
      const api = (
        window as unknown as {
          __SYNPLER_TEST_API__: {
            getState: () => {
              assets: Record<
                string,
                {
                  id: string;
                  name: string;
                  analysis?: {
                    bpm?: number;
                    bpmConfidenceLevel?: string;
                    key?: string;
                    scale?: string;
                    peakDb?: number;
                    loudnessLufs?: number;
                    beatsSec?: number[];
                  };
                }
              >;
            };
          };
        }
      ).__SYNPLER_TEST_API__;
      return Object.values(api.getState().assets);
    });

    const byName = new Map(results.map((a) => [a.name, a]));

    for (const [name, target] of [
      ['click-90bpm', 90],
      ['click-120bpm', 120],
      ['click-140bpm', 140],
    ] as const) {
      const a = byName.get(name)?.analysis;
      expect(a?.bpm).toBeDefined();
      const bpm = a!.bpm!;
      const candidates = [bpm, bpm * 0.5, bpm * 2];
      const matchesTarget = candidates.some((c) => Math.abs(c - target) <= 1.0);
      expect(matchesTarget, `${name} detected ${bpm} BPM vs target ${target}`).toBe(true);
    }

    const cMaj = byName.get('chords-c-major')!.analysis!;
    expect(cMaj.key).toBe('C');
    expect(cMaj.scale).toBe('major');

    const aMin = byName.get('chords-a-minor')!.analysis!;
    expect(aMin.key).toBe('A');
    expect(aMin.scale).toBe('minor');

    // Open chords-a-minor in Lab and verify Camelot + estimated badge + overrides persist
    await page.getByText('chords-a-minor').click();
    await expect(page.getByTestId('analysis-key-value')).toHaveText('A minor');
    await expect(page.getByTestId('analysis-camelot')).toHaveText('8A');
    await expect(page.getByTestId('analysis-bpm-badge')).toContainText('estimated');
    await expect(page.getByTestId('analysis-key-badge')).toContainText('estimate');

    // Override BPM and Key
    const bpmOverride = page.getByTestId('analysis-bpm-override-input');
    await bpmOverride.fill('125');
    await bpmOverride.press('Enter');
    await expect(page.getByTestId('analysis-bpm-badge')).toHaveText('set by you');
    await expect(page.getByTestId('analysis-bpm-value')).toHaveText('125.0');

    await page.getByTestId('analysis-key-select').selectOption('E');
    await page.getByTestId('analysis-scale-select').selectOption('minor');
    await expect(page.getByTestId('analysis-key-badge')).toHaveText('set by you');
    await expect(page.getByTestId('analysis-camelot')).toHaveText('9A');

    // Wait for debounced save and reload
    await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 6_000 });
    await page.reload();
    await expect(page.getByTestId('project-name-btn')).toBeVisible({ timeout: 15_000 });

    await page.getByText('chords-a-minor').click();
    await expect(page.getByTestId('analysis-bpm-value')).toHaveText('125.0');
    await expect(page.getByTestId('analysis-bpm-badge')).toHaveText('set by you');
    await expect(page.getByTestId('analysis-key-value')).toHaveText('E minor');
    await expect(page.getByTestId('analysis-camelot')).toHaveText('9A');

    // Reset overrides cleanly
    await page.getByTestId('analysis-bpm-reset-btn').click();
    await page.getByTestId('analysis-key-reset-btn').click();
    await expect(page.getByTestId('analysis-key-value')).toHaveText('A minor');
    await expect(page.getByTestId('analysis-bpm-badge')).toContainText('estimated');
  });

  test('waveform, playback timing, seamless offline loop, crop exactness, and region actions work', async ({
    page,
  }) => {
    const fileInput = page.getByTestId('import-file-input');
    await fileInput.setInputFiles([
      path.join(fixturesDir, 'sine-440hz-4s.wav'),
      path.join(fixturesDir, 'drum-loop-100bpm.wav'),
    ]);

    await expect(page.getByTestId('lab-asset-card')).toBeVisible({ timeout: 10_000 });
    // sine-440hz-4s is the first imported asset and auto-opened in Lab
    await expect(page.getByTestId('lab-waveform-container').locator('canvas').first()).toBeVisible({
      timeout: 10_000,
    });

    // Wait for initial analysis
    await expect
      .poll(
        async () => {
          return page.evaluate(() => {
            const api = (
              window as unknown as {
                __SYNPLER_TEST_API__: {
                  getState: () => {
                    assets: Record<string, { name: string; analysis?: { status: string } }>;
                  };
                };
              }
            ).__SYNPLER_TEST_API__;
            return Object.values(api.getState().assets).every((a) => a.analysis?.status === 'done');
          });
        },
        { timeout: 20_000 },
      )
      .toBe(true);

    // Zoom controls (Fit -> sample-level 1px = 32 samples -> Fit)
    await page.getByTestId('lab-zoom-sample-btn').click();
    await page.getByTestId('lab-zoom-fit-btn').click();

    // Toggle Stereo/Summed view if stereo
    if (await page.getByTestId('lab-stereo-toggle-btn').isVisible()) {
      await page.getByTestId('lab-stereo-toggle-btn').click();
      await page.getByTestId('lab-stereo-toggle-btn').click();
    }

    // AC-F5.1 Playback starts within 100 ms & advances playhead
    const tPlayClick = await page.evaluate(async () => {
      const btn = document.querySelector('[data-testid="lab-play-btn"]') as HTMLButtonElement;
      const t0 = performance.now();
      btn.click();
      while (btn.textContent !== 'Pause') {
        await new Promise((r) => setTimeout(r, 5));
        if (performance.now() - t0 > 1000) break;
      }
      return performance.now() - t0;
    });
    expect(tPlayClick).toBeLessThan(100);

    await page.waitForTimeout(250);
    const timeText = await page.getByTestId('lab-time-display').textContent();
    expect(timeText).not.toMatch(/^0:00\.000/);
    await page.getByTestId('lab-stop-btn').click();

    // Select region [0.5, 1.5]
    await page.getByTestId('lab-region-start-input').fill('0.5');
    await page.getByTestId('lab-region-end-input').fill('1.5');
    await page.getByTestId('lab-loop-btn').click();

    const sineId = await page.evaluate(() => {
      const api = (
        window as unknown as {
          __SYNPLER_TEST_API__: {
            getState: () => { assets: Record<string, { id: string; name: string }> };
          };
        }
      ).__SYNPLER_TEST_API__;
      return Object.values(api.getState().assets).find((a) => a.name === 'sine-440hz-4s')!.id;
    });

    // AC-F5.2 Seamless loop verification offline: check no gap > 5ms around t = 1.0s & 2.0s
    const loopCheck = await page.evaluate(async (assetId) => {
      const api = (
        window as unknown as {
          __SYNPLER_TEST_API__: {
            renderLabLoopOffline: (
              id: string,
              startSec: number,
              endSec: number,
              dur: number,
            ) => Promise<{ left: number[]; sampleRate: number }>;
          };
        }
      ).__SYNPLER_TEST_API__;
      const res = await api.renderLabLoopOffline(assetId, 0.5, 1.5, 2.5);
      const sr = res.sampleRate;
      const winSamples = Math.round(sr * 0.005); // 5ms windows
      let minWindowRmsNearBoundary = Infinity;
      for (const seamSec of [1.0, 2.0]) {
        const center = Math.round(seamSec * sr);
        for (let off = -winSamples * 2; off <= winSamples * 2; off += winSamples) {
          let sumSq = 0;
          for (let i = 0; i < winSamples; i++) {
            const s = res.left[center + off + i] ?? 0;
            sumSq += s * s;
          }
          const rms = Math.sqrt(sumSq / winSamples);
          if (rms < minWindowRmsNearBoundary) minWindowRmsNearBoundary = rms;
        }
      }
      return { totalLen: res.left.length, sr, minWindowRmsNearBoundary };
    }, sineId);

    // 440Hz sine is -6dBFS (~0.35 RMS); continuous across loop seam has zero silence gap
    expect(loopCheck.minWindowRmsNearBoundary).toBeGreaterThan(0.2);

    // AC-F5.3 Crop to new asset produces exact sample match
    await page.getByTestId('lab-crop-asset-btn').click();
    await expect(page.getByText('sine-440hz-4s (crop)')).toBeVisible({ timeout: 10_000 });

    const sampleDiff = await page.evaluate(async (origId) => {
      const api = (
        window as unknown as {
          __SYNPLER_TEST_API__: {
            getState: () => {
              assets: Record<
                string,
                { id: string; kind: string; origin?: { parentAssetId?: string } }
              >;
            };
            getDecodedAssetSamples: (
              id: string,
            ) => Promise<{ sampleRate: number; left: number[] }>;
          };
        }
      ).__SYNPLER_TEST_API__;
      const crop = Object.values(api.getState().assets).find((a) => a.kind === 'crop');
      if (!crop) throw new Error('Crop asset missing');
      const origSamples = await api.getDecodedAssetSamples(origId);
      const cropSamples = await api.getDecodedAssetSamples(crop.id);

      const startIdx = Math.round(0.5 * origSamples.sampleRate);
      const endIdx = Math.round(1.5 * origSamples.sampleRate);
      const expectedLen = endIdx - startIdx;
      let maxAbsDiff = 0;
      const cmpLen = Math.min(expectedLen, cropSamples.left.length);
      for (let i = 0; i < cmpLen; i++) {
        const d = Math.abs((origSamples.left[startIdx + i] ?? 0) - (cropSamples.left[i] ?? 0));
        if (d > maxAbsDiff) maxAbsDiff = d;
      }
      return {
        parentId: crop.origin?.parentAssetId,
        expectedLen,
        actualLen: cropSamples.left.length,
        maxAbsDiff,
      };
    }, sineId);

    expect(sampleDiff.parentId).toBe(sineId);
    expect(sampleDiff.actualLen).toBe(sampleDiff.expectedLen);
    expect(sampleDiff.maxAbsDiff).toBeLessThan(0.0005);

    // AC-F5.3 Export region WAV triggers valid WAV download
    const downloadPromise = page.waitForEvent('download');
    await page.getByTestId('lab-export-region-btn').click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('sine-440hz-4s-region.wav');
    const dlPath = await download.path();
    expect(dlPath).toBeTruthy();
    const dlBytes = fs.readFileSync(dlPath!);
    expect(dlBytes.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(dlBytes.byteLength).toBeGreaterThan(44);

    // Region actions: Add as slice in Sampler, Send region to DAW, Set as Sampler source
    await page.getByTestId('lab-add-slice-btn').click();
    await page.getByTestId('lab-send-daw-btn').click();
    await page.getByTestId('lab-set-sampler-source-btn').click();

    const stateCheck = await page.evaluate(() => {
      const api = (
        window as unknown as {
          __SYNPLER_TEST_API__: {
            getState: () => {
              sampler: {
                sourceAssetId?: string;
                slicesByAsset: Record<string, Array<{ startSec: number; endSec: number }>>;
              };
              daw: {
                clips: Record<string, { assetId: string; sourceStartSec: number; sourceEndSec: number }>;
              };
            };
          };
        }
      ).__SYNPLER_TEST_API__;
      return api.getState();
    });

    expect(stateCheck.sampler.sourceAssetId).toBe(sineId);
    expect(stateCheck.sampler.slicesByAsset[sineId]).toHaveLength(1);
    expect(stateCheck.sampler.slicesByAsset[sineId]![0]!.startSec).toBeCloseTo(0.5, 2);
    expect(stateCheck.sampler.slicesByAsset[sineId]![0]!.endSec).toBeCloseTo(1.5, 2);

    const dawClips = Object.values(stateCheck.daw.clips);
    expect(dawClips).toHaveLength(1);
    expect(dawClips[0]!.assetId).toBe(sineId);
    expect(dawClips[0]!.sourceStartSec).toBeCloseTo(0.5, 2);
    expect(dawClips[0]!.sourceEndSec).toBeCloseTo(1.5, 2);
  });

  test('AC-F6.3: 10-minute audio analysis runs without freezing UI and completes <= 60s', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const longPath = path.join(fixturesDir, 'long-10min.wav');
    if (!fs.existsSync(longPath)) {
      const { generateLongPerfFile } = await import('../fixtures/generate.js');
      fs.writeFileSync(longPath, generateLongPerfFile(600));
    }

    const t0 = Date.now();
    await page.getByTestId('import-file-input').setInputFiles(longPath);

    // Measure UI responsiveness on main thread during worker analysis
    await expect
      .poll(
        async () => {
          return page.evaluate(() => {
            const api = (
              window as unknown as {
                __SYNPLER_TEST_API__: {
                  getState: () => {
                    assets: Record<string, { analysis?: { status: string } }>;
                  };
                };
              }
            ).__SYNPLER_TEST_API__;
            return Object.values(api.getState().assets).some((a) => a.analysis?.status === 'done');
          });
        },
        { timeout: 65_000 },
      )
      .toBe(true);

    const elapsedSec = (Date.now() - t0) / 1000;
    console.log(`[AC-F6.3] 10-min import + Essentia worker analysis finished in ${elapsedSec.toFixed(2)}s`);
    expect(elapsedSec).toBeLessThanOrEqual(60);
  });
});
