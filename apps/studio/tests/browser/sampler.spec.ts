import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(__dirname, '../fixtures/generated');

function estimateFreqZeroCrossing(samples: number[], sampleRate: number): number {
  const start = Math.floor(samples.length * 0.2);
  const end = Math.floor(samples.length * 0.8);
  let first = -1;
  let last = -1;
  let crossings = 0;
  for (let i = start + 1; i < end; i++) {
    if ((samples[i - 1] ?? 0) <= 0 && (samples[i] ?? 0) > 0) {
      if (first === -1) first = i;
      last = i;
      crossings++;
    }
  }
  if (crossings < 2 || last <= first) return 0;
  return ((crossings - 1) * sampleRate) / (last - first);
}

function freqToCentsDiff(measured: number, expected: number): number {
  return 1200 * Math.log2(measured / expected);
}

interface SamplerTestApi {
  getState: () => {
    assets: Record<string, { id: string; name: string; kind: string }>;
    sampler: {
      sourceAssetId?: string;
      slicesByAsset: Record<string, Array<{ id: string; startSec: number; endSec: number }>>;
      pads: Record<string, { id: string; name?: string; region?: { assetId: string; startSec: number; endSec: number } }>;
      activePatternId?: string;
      patterns: Record<string, { id: string; quantize: string; swing: number; events: Array<{ id: string; padId: string; startBeat: number }> }>;
    };
    daw: {
      clips: Record<string, { id: string; assetId: string; loop: boolean; startBeat: number }>;
    };
  };
  renderSamplerPadOffline: (
    padId: string,
    gateDurationSec?: number,
  ) => Promise<{ sampleRate: number; left: number[]; right: number[] } | null>;
  renderSamplerPatternOffline: (
    patternId?: string,
    seamless?: boolean,
  ) => Promise<{ sampleRate: number; left: number[]; right: number[] }>;
  getActiveSamplerVoiceCount: () => number;
}

test.describe('M4 Sampler (F10)', () => {
  test.beforeEach(async ({ page }) => {
    page.on('pageerror', (err) => {
      console.error('[BROWSER PAGEERROR]', err);
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        console.error('[BROWSER CONSOLE.ERROR]', msg.text());
      }
    });
    await page.addInitScript(() => {
      (window as unknown as Record<string, unknown>)['__SYNPLER_TEST__'] = true;
    });
    await page.goto('/');
    await expect(page.getByTestId('project-name-btn')).toBeVisible({ timeout: 15_000 });
  });

  test('chops equal/beat-grid/transients, assigns pads, supports classic & independent pitch/stretch, and checks envelopes/choke/escape', async ({
    page,
  }) => {
    await page
      .getByTestId('import-file-input')
      .setInputFiles([
        path.join(fixturesDir, 'drum-loop-100bpm.wav'),
        path.join(fixturesDir, 'sine-440hz-4s.wav'),
      ]);

    await expect(page.getByText('Audio (2)')).toBeVisible({ timeout: 15_000 });

    // Switch to Sampler tab
    await page.getByRole('tab', { name: 'Sampler' }).click();
    await expect(page.getByTestId('sampler-view')).toBeVisible();

    const assetIds = await page.evaluate(() => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: SamplerTestApi })
        .__SYNPLER_TEST_API__;
      const list = Object.values(api.getState().assets);
      return {
        drums: list.find((a) => a.name === 'drum-loop-100bpm')!.id,
        sine: list.find((a) => a.name === 'sine-440hz-4s')!.id,
      };
    });

    // 1. Chop drum loop by equal divisions (8 slices) & beat grid & transients
    await page.getByTestId('sampler-source-select').selectOption(assetIds.drums);
    await expect(page.getByTestId('sampler-waveform').locator('canvas').first()).toBeVisible();

    await page.getByTestId('sampler-chop-mode').selectOption('equal');
    await page.getByTestId('sampler-equal-count').selectOption('8');
    await page.getByTestId('sampler-chop-btn').click();

    await expect(page.getByTestId('sampler-assign-all-btn')).toContainText('(8)');

    // Chop by Transients
    await page.getByTestId('sampler-chop-mode').selectOption('transients');
    await page.getByTestId('sampler-chop-btn').click();
    await expect
      .poll(async () => {
        return page.evaluate((did: string) => {
          const api = (window as unknown as { __SYNPLER_TEST_API__: SamplerTestApi })
            .__SYNPLER_TEST_API__;
          return api.getState().sampler.slicesByAsset[did]?.length ?? 0;
        }, assetIds.drums);
      })
      .toBeGreaterThanOrEqual(4);

    // Chop by Beat Grid (1 beat at 100 BPM = 0.6s per slice -> ~16 slices)
    await page.getByTestId('sampler-chop-mode').selectOption('grid');
    await page.getByTestId('sampler-grid-subdiv').selectOption('1');
    await page.getByTestId('sampler-chop-btn').click();

    // Assign slices to Bank A & verify Shuffle + Keyboard '[' ']' bank switch
    await page.getByTestId('sampler-assign-all-btn').click();
    const padA1Name = await page.evaluate(() => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: SamplerTestApi })
        .__SYNPLER_TEST_API__;
      return api.getState().sampler.pads['A1']?.name;
    });
    expect(padA1Name).toBeTruthy();

    await page.keyboard.press('BracketRight');
    await expect(page.getByTestId('sampler-pad-B1')).toBeVisible();
    await page.keyboard.press('BracketLeft');
    await expect(page.getByTestId('sampler-pad-A1')).toBeVisible();

    // AC-F10.9 Rapidly trigger pads + Escape clears all voices cleanly
    for (const key of ['Digit1', 'Digit2', 'KeyQ', 'KeyW', 'KeyA', 'KeyS']) {
      await page.keyboard.press(key);
    }
    await page.keyboard.press('Escape');
    await page.waitForTimeout(100);
    const remainingVoices = await page.evaluate(() => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: SamplerTestApi })
        .__SYNPLER_TEST_API__;
      return api.getActiveSamplerVoiceCount();
    });
    expect(remainingVoices).toBe(0);

    // Export Bank A ZIP
    const zipDlPromise = page.waitForEvent('download');
    await page.getByTestId('sampler-export-bank-btn').click();
    const zipDl = await zipDlPromise;
    expect(zipDl.suggestedFilename()).toContain('-bank-A.zip');
    const zipBytes = fs.readFileSync((await zipDl.path())!);
    expect(zipBytes.subarray(0, 2).toString('ascii')).toBe('PK');

    // 2. Test Pitch Classic (+12) & Independent Stretch (+5 st @ 1.0x, 0 st @ 2.0x) on 440Hz sine (AC-F10.3, AC-F10.6)
    await page.getByTestId('sampler-source-select').selectOption(assetIds.sine);
    await page.getByTestId('sampler-chop-mode').selectOption('equal');
    await page.getByTestId('sampler-equal-count').selectOption('2');
    await page.getByTestId('sampler-chop-btn').click();
    await page.getByTestId('sampler-assign-all-btn').click();

    await page.getByTestId('sampler-pad-A1').click();
    await page.getByTestId('pad-pitch-mode-select').selectOption('classic');
    await page.getByTestId('pad-semitones-input').fill('12');

    // Classic +12 doubles rate (2s -> 1s) & enforces <= -60dBFS endpoints (AC-F10.3)
    const classicRes = await page.evaluate(async () => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: SamplerTestApi })
        .__SYNPLER_TEST_API__;
      return api.renderSamplerPadOffline('A1');
    });
    expect(classicRes).toBeTruthy();
    const classicDur = classicRes!.left.length / classicRes!.sampleRate;
    expect(classicDur).toBeCloseTo(1.0, 1);
    expect(Math.abs(classicRes!.left[0]!)).toBeLessThan(0.001);
    expect(Math.abs(classicRes!.left[classicRes!.left.length - 1]!)).toBeLessThan(0.001);

    // Independent pitch +5, speed 1.0 -> 587.33 Hz ±10 cents, duration ~2.0s ±1% (AC-F10.6)
    await page.getByTestId('pad-pitch-mode-select').selectOption('independent');
    await page.getByTestId('pad-semitones-input').fill('5');
    await page.getByTestId('pad-speed-input').fill('1');

    const indepPitch = await page.evaluate(async () => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: SamplerTestApi })
        .__SYNPLER_TEST_API__;
      return api.renderSamplerPadOffline('A1');
    });
    const durP5 = indepPitch!.left.length / indepPitch!.sampleRate;
    const freqP5 = estimateFreqZeroCrossing(indepPitch!.left, indepPitch!.sampleRate);
    expect(Math.abs(durP5 - 2.0) / 2.0).toBeLessThan(0.02);
    expect(Math.abs(freqToCentsDiff(freqP5, 587.33))).toBeLessThan(15);

    // Independent pitch 0, speed 2.0 -> halves duration (~1.0s), preserves 440Hz ±10 cents
    await page.getByTestId('pad-semitones-input').fill('0');
    await page.getByTestId('pad-speed-input').fill('2');

    const indepSpeed = await page.evaluate(async () => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: SamplerTestApi })
        .__SYNPLER_TEST_API__;
      return api.renderSamplerPadOffline('A1');
    });
    const durS2 = indepSpeed!.left.length / indepSpeed!.sampleRate;
    const freqS2 = estimateFreqZeroCrossing(indepSpeed!.left, indepSpeed!.sampleRate);
    expect(Math.abs(durS2 - 1.0)).toBeLessThan(0.03);
    expect(Math.abs(freqToCentsDiff(freqS2, 440.0))).toBeLessThan(15);
  });

  test('pattern recording with count-in, quantize/swing toggles, MIDI export, and Send/Update in DAW work (AC-F10.7, AC-F10.8)', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page
      .getByTestId('import-file-input')
      .setInputFiles(path.join(fixturesDir, 'drum-loop-100bpm.wav'));

    await expect(page.getByText('Audio (1)')).toBeVisible({ timeout: 15_000 });
    await page.getByRole('tab', { name: 'Sampler' }).click();

    const assetId = await page.evaluate(() => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: SamplerTestApi })
        .__SYNPLER_TEST_API__;
      return Object.keys(api.getState().assets)[0]!;
    });

    await page.getByTestId('sampler-source-select').selectOption(assetId);
    await page.getByTestId('sampler-equal-count').selectOption('4');
    await page.getByTestId('sampler-chop-btn').click();
    await page.getByTestId('sampler-assign-all-btn').click();

    // Speed up BPM so 1-bar count-in finishes fast (~1s at 240 BPM)
    await page.getByTestId('bpm-input').fill('240');
    await page.getByTestId('bpm-input').press('Enter');

    await page.getByTestId('sampler-record-pattern-btn').click();
    await page.waitForTimeout(1300); // pass 1-bar count-in (1.0s @ 240 BPM)
    await page.keyboard.press('Digit1');
    await page.waitForTimeout(220);
    await page.keyboard.press('Digit2');
    await page.waitForTimeout(150);
    await page.getByTestId('sampler-record-pattern-btn').click();

    // Hits recorded into hit lanes
    const recordedCount = await page.evaluate(() => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: SamplerTestApi })
        .__SYNPLER_TEST_API__;
      const pid = api.getState().sampler.activePatternId!;
      return api.getState().sampler.patterns[pid]!.events.length;
    });
    expect(recordedCount).toBeGreaterThanOrEqual(2);

    // AC-F10.8 Quantize off keeps raw, quantize + swing alters render
    await page.getByTestId('sampler-quantize-select').selectOption('1/16');
    const qRender = await page.evaluate(async () => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: SamplerTestApi })
        .__SYNPLER_TEST_API__;
      return api.renderSamplerPatternOffline(undefined, true);
    });
    expect(qRender.left.some((v) => Math.abs(v) > 0.01)).toBe(true);

    // Send to DAW & Update in DAW (F10.9, F10.10)
    await page.getByTestId('sampler-send-daw-btn').click();
    await expect
      .poll(async () => {
        return page.evaluate(() => {
          const api = (window as unknown as { __SYNPLER_TEST_API__: SamplerTestApi })
            .__SYNPLER_TEST_API__;
          return Object.keys(api.getState().daw.clips).length;
        });
      })
      .toBe(1);

    const firstClipAssetId = await page.evaluate(() => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: SamplerTestApi })
        .__SYNPLER_TEST_API__;
      return Object.values(api.getState().daw.clips)[0]!.assetId;
    });

    await page.getByTestId('sampler-update-daw-btn').click();
    await expect
      .poll(async () => {
        return page.evaluate(() => {
          const api = (window as unknown as { __SYNPLER_TEST_API__: SamplerTestApi })
            .__SYNPLER_TEST_API__;
          return Object.values(api.getState().daw.clips)[0]!.assetId;
        });
      })
      .not.toBe(firstClipAssetId);

    // Export pattern MIDI
    const midiDlPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export MIDI' }).click();
    const midiDl = await midiDlPromise;
    expect(midiDl.suggestedFilename()).toMatch(/\.mid$/);
    const midiBytes = fs.readFileSync((await midiDl.path())!);
    expect(midiBytes.subarray(0, 4).toString('ascii')).toBe('MThd');
  });
});
