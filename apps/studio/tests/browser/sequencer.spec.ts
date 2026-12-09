import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(__dirname, '../fixtures/generated');

interface SeqTestApi {
  getState: () => {
    bpm: number;
    assets: Record<string, { id: string; name: string; kind: string }>;
    sequencer: {
      activeSequenceId?: string;
      sequences: Record<
        string,
        {
          id: string;
          name: string;
          swing: number;
          rows: Array<{ id: string; name: string; steps: (0 | 1 | 2)[]; mute: boolean; solo: boolean }>;
        }
      >;
    };
    daw: {
      clips: Record<string, { id: string; assetId: string; startBeat: number; loopLengthBeats?: number }>;
    };
  };
  renderSequenceOffline: (
    sequenceId?: string,
    seamlessSecondPass?: boolean,
  ) => Promise<{ sampleRate: number; left: number[]; right: number[] }>;
  renderSamplerPadOffline: (
    padId: string,
    gateDurationSec?: number,
  ) => Promise<{ sampleRate: number; left: number[]; right: number[] } | null>;
  playSequencerLive: () => Promise<void>;
  stopSequencerLive: () => void;
  stopTap: () => Promise<{ left: number[]; right: number[]; sampleRate: number }>;
}

function findStepPeakTimesMs(samples: number[], sr: number, windowStartMs: number, windowEndMs: number): number {
  const s0 = Math.max(0, Math.floor((windowStartMs / 1000) * sr));
  const s1 = Math.min(samples.length, Math.floor((windowEndMs / 1000) * sr));
  for (let i = s0; i < s1; i++) {
    if (Math.abs(samples[i]!) > 0.02) {
      return (i / sr) * 1000;
    }
  }
  return -1;
}

function rmsSlice(samples: number[], start: number, end: number): number {
  let sum = 0;
  const n = Math.max(1, end - start);
  for (let i = start; i < end && i < samples.length; i++) {
    const v = samples[i]!;
    sum += v * v;
  }
  return Math.sqrt(sum / n);
}

test.describe('M7 Drum Sequencer (F11)', () => {
  test.beforeEach(async ({ page }) => {
    page.on('pageerror', (err) => console.error('[BROWSER PAGEERROR]', err));
    await page.addInitScript(() => {
      (window as unknown as Record<string, unknown>)['__SYNPLER_TEST__'] = true;
    });
    await page.goto('/');
    await expect(page.getByTestId('project-name-btn')).toBeVisible({ timeout: 15_000 });
  });

  test('verifies step timing with swing (AC-F11.1), open/closed hat choke, pad-row parity (AC-F11.2), and live/offline parity (AC-F11.3)', async ({
    page,
  }) => {
    test.setTimeout(60_000);

    // Import drum loop & assign slice to Pad A1
    await page
      .getByTestId('import-file-input')
      .setInputFiles(path.join(fixturesDir, 'drum-loop-100bpm.wav'));
    await expect(page.getByTestId('lab-asset-card')).toBeVisible({ timeout: 10_000 });

    const drumAssetId = await page.evaluate(() => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: SeqTestApi }).__SYNPLER_TEST_API__;
      return Object.keys(api.getState().assets)[0]!;
    });

    await page.getByRole('tab', { name: 'Sampler' }).click();
    await page.getByTestId('sampler-source-select').selectOption(drumAssetId);
    await page.getByTestId('sampler-chop-mode').selectOption('equal');
    await page.getByTestId('sampler-chop-btn').click();
    await expect(page.getByTestId('sampler-assign-all-btn')).toBeEnabled({ timeout: 10_000 });
    await page.getByTestId('sampler-assign-all-btn').click();
    await expect(page.getByTestId('sampler-pad-A1')).not.toContainText('Empty', { timeout: 10_000 });

    // Switch to Sequencer
    await page.getByRole('tab', { name: 'Sequencer' }).click();
    await expect(page.getByTestId('sequencer-view')).toBeVisible();

    // 1. Program Rim (row 7, short 45 ms decay) on step 0 (accent via Shift+click) & step 1 (straight 125ms at 120 BPM)
    await page.getByTestId('seq-step-7-0').click({ modifiers: ['Shift'] });
    await page.getByTestId('seq-step-7-1').click();

    const straightRender = await page.evaluate(() =>
      (window as unknown as { __SYNPLER_TEST_API__: SeqTestApi }).__SYNPLER_TEST_API__.renderSequenceOffline(undefined, false),
    );
    const onset0 = findStepPeakTimesMs(straightRender.left, straightRender.sampleRate, 0, 50);
    const onset1 = findStepPeakTimesMs(straightRender.left, straightRender.sampleRate, 100, 180);
    expect(onset0).toBeGreaterThanOrEqual(0);
    expect(onset0).toBeLessThanOrEqual(10); // master limiter ~6ms lookahead + 1ms rim attack
    expect(Math.abs((onset1 - onset0) - 125)).toBeLessThanOrEqual(2);

    // Set Swing to 75% -> step 1 shifts +0.125 beats = +62.5 ms => expected interval 187.5 ms (AC-F11.1)
    await page.getByTestId('seq-swing-slider').fill('75');
    const swungRender = await page.evaluate(() =>
      (window as unknown as { __SYNPLER_TEST_API__: SeqTestApi }).__SYNPLER_TEST_API__.renderSequenceOffline(undefined, false),
    );
    const onsetSwung0 = findStepPeakTimesMs(swungRender.left, swungRender.sampleRate, 0, 50);
    const onsetSwung1 = findStepPeakTimesMs(swungRender.left, swungRender.sampleRate, 150, 230);
    expect(Math.abs((onsetSwung1 - onsetSwung0) - 187.5)).toBeLessThanOrEqual(2);

    // Reset swing back to 50%
    await page.getByTestId('seq-swing-slider').fill('50');

    // 2. Test Live vs Offline Envelope Parity (AC-F11.3)
    const liveData = await page.evaluate(async () => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: SeqTestApi }).__SYNPLER_TEST_API__;
      await api.playSequencerLive();
      await new Promise((r) => setTimeout(r, 950));
      api.stopSequencerLive();
      return api.stopTap();
    });
    const offlineRms = rmsSlice(straightRender.left, 0, Math.floor(straightRender.sampleRate * 0.4));
    // Find live onset first peak and take 0.4 s window
    const liveOnsetSample = Math.max(
      0,
      liveData.left.findIndex((v) => Math.abs(v) > 0.02),
    );
    const liveRms = rmsSlice(
      liveData.left,
      liveOnsetSample,
      liveOnsetSample + Math.floor(liveData.sampleRate * 0.4),
    );
    const rmsRatioDb = Math.abs(20 * Math.log10((liveRms + 1e-6) / (offlineRms + 1e-6)));
    expect(rmsRatioDb).toBeLessThan(1.5);

    // 3. Test Hat Choke (row 4 Open Hat choked by row 3 Closed Hat at step 1)
    await page.getByTestId('seq-clear-btn').click();
    await page.getByTestId('seq-step-4-0').click({ modifiers: ['Shift'] }); // Open Hat on step 0
    const openOnly = await page.evaluate(() =>
      (window as unknown as { __SYNPLER_TEST_API__: SeqTestApi }).__SYNPLER_TEST_API__.renderSequenceOffline(undefined, false),
    );
    await page.getByTestId('seq-step-3-1').click(); // Closed Hat on step 1 (125 ms)
    const choked = await page.evaluate(() =>
      (window as unknown as { __SYNPLER_TEST_API__: SeqTestApi }).__SYNPLER_TEST_API__.renderSequenceOffline(undefined, false),
    );
    const tailStart = Math.floor(0.185 * choked.sampleRate);
    const tailEnd = Math.floor(0.32 * choked.sampleRate);
    const rmsOpenTail = rmsSlice(openOnly.left, tailStart, tailEnd);
    const rmsChokedTail = rmsSlice(choked.left, tailStart, tailEnd);
    expect(rmsOpenTail).toBeGreaterThan(0.005);
    expect(rmsChokedTail).toBeLessThan(rmsOpenTail * 0.15);

    // 4. Test Pad Row Identity (AC-F11.2)
    await page.getByTestId('seq-clear-btn').click();
    await page.getByTestId('seq-row-kind-0').selectOption('pad');
    await page.getByTestId('seq-row-pad-0').selectOption('A1');
    await page.getByTestId('seq-step-0-0').click({ modifiers: ['Shift'] }); // Accent = 1.0

    const [padDirect, seqPadRow] = await page.evaluate(async () => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: SeqTestApi }).__SYNPLER_TEST_API__;
      return [
        await api.renderSamplerPadOffline('A1'),
        await api.renderSequenceOffline(undefined, false),
      ];
    });
    expect(padDirect).not.toBeNull();
    const compareN = Math.min(padDirect!.left.length, Math.floor(seqPadRow.sampleRate * 0.2));
    let maxDiff = 0;
    for (let i = 0; i < compareN; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(padDirect!.left[i]! - seqPadRow.left[i]!));
    }
    expect(maxDiff).toBeLessThan(0.002);
  });

  test('supports sequence management, WAV/MIDI exports, and Send/Update in DAW', async ({
    page,
  }) => {
    await page.getByRole('tab', { name: 'Sequencer' }).click();
    await expect(page.getByTestId('sequencer-view')).toBeVisible();

    // Add step & test Sequence CRUD
    await page.getByTestId('seq-step-0-0').click({ modifiers: ['Shift'] });
    await page.getByTestId('seq-step-1-4').click();

    await page.getByTestId('seq-duplicate-btn').click();
    const seqCount = await page.evaluate(() =>
      Object.keys(
        (window as unknown as { __SYNPLER_TEST_API__: SeqTestApi }).__SYNPLER_TEST_API__.getState()
          .sequencer.sequences,
      ).length,
    );
    expect(seqCount).toBe(2);

    // Export MIDI
    const midiDownloadPromise = page.waitForEvent('download');
    await page.getByTestId('seq-export-midi-btn').click();
    const midiDl = await midiDownloadPromise;
    expect(midiDl.suggestedFilename()).toContain('.mid');
    const midiPath = await midiDl.path();
    const midiBytes = fs.readFileSync(midiPath!);
    expect(midiBytes.subarray(0, 4).toString('ascii')).toBe('MThd');

    // Export WAV
    const wavDownloadPromise = page.waitForEvent('download');
    await page.getByTestId('seq-export-wav-btn').click();
    const wavDl = await wavDownloadPromise;
    expect(wavDl.suggestedFilename()).toContain('.wav');

    // Send to DAW -> verify clip + loopLengthBeats = 4
    await page.getByTestId('seq-send-daw-btn').click();
    await expect(page.getByTestId('seq-update-daw-btn')).toBeVisible({ timeout: 10_000 });

    const beforeUpdate = await page.evaluate(() =>
      (window as unknown as { __SYNPLER_TEST_API__: SeqTestApi }).__SYNPLER_TEST_API__.getState(),
    );
    const clip = Object.values(beforeUpdate.daw.clips)[0]!;
    expect(clip.loopLengthBeats).toBe(4);
    const oldAssetId = clip.assetId;

    // Modify step and click Update in DAW -> replaces clip's assetId cleanly
    await page.getByTestId('seq-step-0-8').click();
    await page.getByTestId('seq-update-daw-btn').click();
    await expect
      .poll(async () => {
        return page.evaluate(() => {
          const clips = Object.values(
            (window as unknown as { __SYNPLER_TEST_API__: SeqTestApi }).__SYNPLER_TEST_API__.getState()
              .daw.clips,
          );
          return clips[0]?.assetId;
        });
      })
      .not.toBe(oldAssetId);
  });
});
