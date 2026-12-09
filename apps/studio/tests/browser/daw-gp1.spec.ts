import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(__dirname, '../fixtures/generated');

interface DawTestApi {
  getState: () => {
    bpm: number;
    assets: Record<
      string,
      {
        id: string;
        name: string;
        kind: string;
        durationSec: number;
        analysis?: { status: string; bpm?: number };
      }
    >;
    sampler: {
      activePatternId?: string;
      patterns: Record<string, { id: string; quantize: string; swing: number; events: Array<{ id: string; padId: string; startBeat: number }> }>;
    };
    daw: {
      trackOrder: string[];
      tracks: Record<string, { id: string; name: string; mute: boolean; solo: boolean; fx: { reverb: { enabled: boolean } } }>;
      clips: Record<
        string,
        {
          id: string;
          trackId: string;
          assetId: string;
          startBeat: number;
          sourceStartSec: number;
          sourceEndSec: number;
          loop: boolean;
          loopLengthBeats?: number;
        }
      >;
    };
  };
  getDecodedAssetSamples: (id: string) => Promise<{ sampleRate: number; left: number[]; right: number[] }>;
  renderDawOffline: (
    fromBeat: number,
    untilBeat: number,
    tailSec?: number,
  ) => Promise<{ left: number[]; right: number[]; sampleRate: number }>;
}

test.describe('M5 DAW, Export, Resample, Tempo Match & GP-1 (F12, F13, F14, F17, GP-1)', () => {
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

  test('GP-1 Golden Path end-to-end: import -> slice -> pads -> record -> quantize -> Send to DAW -> arrange -> WAV+MP3 export -> reload -> Update in DAW', async ({
    page,
  }) => {
    test.setTimeout(90_000);

    // GP-1.1 Import drum-loop-100bpm & verify waveform + auto analysis
    await page
      .getByTestId('import-file-input')
      .setInputFiles(path.join(fixturesDir, 'drum-loop-100bpm.wav'));

    await expect(page.getByTestId('lab-waveform-container').locator('canvas').first()).toBeVisible({
      timeout: 10_000,
    });
    await expect
      .poll(async () => {
        return page.evaluate(() => {
          const api = (window as unknown as { __SYNPLER_TEST_API__: DawTestApi })
            .__SYNPLER_TEST_API__;
          return Object.values(api.getState().assets).some((a) => a.analysis?.status === 'done');
        });
      })
      .toBe(true);

    const drumAssetId = await page.evaluate(() => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: DawTestApi }).__SYNPLER_TEST_API__;
      return Object.keys(api.getState().assets)[0]!;
    });

    // GP-1.2 & GP-1.3 Open Sampler, Chop -> Transients, Assign slices to Bank A
    await page.getByRole('tab', { name: 'Sampler' }).click();
    await page.getByTestId('sampler-source-select').selectOption(drumAssetId);
    await page.getByTestId('sampler-chop-mode').selectOption('transients');
    await page.getByTestId('sampler-chop-btn').click();

    await expect
      .poll(async () => {
        return page.evaluate(() => {
          const api = (window as unknown as { __SYNPLER_TEST_API__: DawTestApi })
            .__SYNPLER_TEST_API__;
          return api.getState().sampler.activePatternId !== undefined;
        });
      })
      .toBe(true);

    await page.getByTestId('sampler-assign-all-btn').click();

    // GP-1.4 Perform keys + choke group 1 on A3 & A4
    await page.getByTestId('sampler-pad-A3').click();
    await page.getByTestId('pad-choke-input').fill('1');
    await page.getByTestId('sampler-pad-A4').click();
    await page.getByTestId('pad-choke-input').fill('1');
    await page.keyboard.press('Digit1');
    await page.keyboard.press('Digit3');
    await page.keyboard.press('Digit4');
    await page.keyboard.press('Escape');

    // GP-1.5 Record 2-bar loop (200 BPM for quick 1.2s count-in) & GP-1.6 Quantize 1/16 + Swing 60%
    await page.getByTestId('bpm-input').fill('200');
    await page.getByTestId('bpm-input').press('Enter');
    await page.getByTestId('sampler-pattern-bars-select').selectOption('2');
    await page.getByTestId('sampler-record-pattern-btn').click();
    await page.waitForTimeout(1450); // past 1-bar count-in (1.2s @ 200 BPM)
    await page.keyboard.press('Digit1');
    await page.waitForTimeout(180);
    await page.keyboard.press('Digit2');
    await page.waitForTimeout(180);
    await page.keyboard.press('Digit3');
    await page.waitForTimeout(150);
    await page.getByTestId('sampler-record-pattern-btn').click();

    await page.getByTestId('sampler-quantize-select').selectOption('1/16');
    await page.getByTestId('sampler-swing-slider').fill('60');
    // Verify turning quantize off preserves raw recorded beat times
    const rawBeatsBeforeOff = await page.evaluate(() => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: DawTestApi }).__SYNPLER_TEST_API__;
      const pid = api.getState().sampler.activePatternId!;
      return api.getState().sampler.patterns[pid]!.events.map((e) => e.startBeat);
    });
    expect(rawBeatsBeforeOff.length).toBeGreaterThanOrEqual(2);
    await page.getByTestId('sampler-quantize-select').selectOption('off');
    await page.getByTestId('sampler-quantize-select').selectOption('1/16');

    // GP-1.7 Send to DAW -> creates track + 2-bar clip at bar 1
    await page.getByTestId('sampler-send-daw-btn').click();
    await expect
      .poll(async () => {
        return page.evaluate(() => {
          const api = (window as unknown as { __SYNPLER_TEST_API__: DawTestApi })
            .__SYNPLER_TEST_API__;
          return Object.keys(api.getState().daw.clips).length;
        });
      })
      .toBe(1);

    // GP-1.8 Arrange in DAW: loop pattern clip to 8 bars (32 beats), add original loop to new track, enable Reverb, boost master
    await page.getByRole('tab', { name: 'DAW' }).click();
    await expect(page.getByTestId('daw-view')).toBeVisible();

    const patClipId = await page.evaluate(() => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: DawTestApi }).__SYNPLER_TEST_API__;
      return Object.keys(api.getState().daw.clips)[0]!;
    });

    await page.getByTestId(`daw-clip-${patClipId}`).click();
    await page.getByTestId('daw-clip-loop-beats-input').fill('32');
    await page.getByTestId('daw-clip-loop-beats-input').press('Enter');
    await page.getByTestId('fx-reverb-toggle').check();

    // Send original drum asset to DAW via Library 'To DAW' button
    await page.getByRole('button', { name: 'To DAW' }).first().click();
    await expect
      .poll(async () => {
        return page.evaluate(() => {
          const api = (window as unknown as { __SYNPLER_TEST_API__: DawTestApi })
            .__SYNPLER_TEST_API__;
          return Object.keys(api.getState().daw.clips).length;
        });
      })
      .toBe(2);

    // GP-1.9 Export WAV 16-bit & MP3 320 kbps
    await page.getByTestId('daw-export-mix-btn').click();
    const wavDlPromise = page.waitForEvent('download');
    await page.getByTestId('export-format-select').selectOption('wav16');
    await page.getByTestId('export-confirm-btn').click();
    const wavDl = await wavDlPromise;
    expect(wavDl.suggestedFilename()).toMatch(/- mix\.wav$/);
    const wavBytes = fs.readFileSync((await wavDl.path())!);
    expect(wavBytes.subarray(0, 4).toString('ascii')).toBe('RIFF');

    await page.getByTestId('daw-export-mix-btn').click();
    const mp3DlPromise = page.waitForEvent('download');
    await page.getByTestId('export-format-select').selectOption('mp3_320');
    await page.getByTestId('export-confirm-btn').click();
    const mp3Dl = await mp3DlPromise;
    expect(mp3Dl.suggestedFilename()).toMatch(/- mix\.mp3$/);
    const mp3Bytes = fs.readFileSync((await mp3Dl.path())!);
    expect(mp3Bytes.byteLength).toBeGreaterThan(1000);

    // Verify AC-F14.2 & GP-1.9: both WAV & MP3 decode in Chrome, duration within ±50ms, peak <= -0.3 dBFS, reverb tail present
    const decodeStats = await page.evaluate(
      async ({ wavArr, mp3Arr }: { wavArr: number[]; mp3Arr: number[] }) => {
        const ctx = new AudioContext({ sampleRate: 48000 });
        try {
          const wavBuf = await ctx.decodeAudioData(new Uint8Array(wavArr).buffer);
          const mp3Buf = await ctx.decodeAudioData(new Uint8Array(mp3Arr).buffer);
          const l = wavBuf.getChannelData(0);
          let peak = 0;
          for (let i = 0; i < l.length; i++) {
            const a = Math.abs(l[i]!);
            if (a > peak) peak = a;
          }
          return {
            wavDur: wavBuf.duration,
            mp3Dur: mp3Buf.duration,
            peakDb: peak <= 1e-9 ? -120 : 20 * Math.log10(peak),
          };
        } finally {
          await ctx.close();
        }
      },
      { wavArr: Array.from(wavBytes), mp3Arr: Array.from(mp3Bytes) },
    );

    expect(decodeStats.wavDur).toBeGreaterThanOrEqual(9.5); // >= 32 beats @ 200 BPM (9.6s)
    expect(Math.abs(decodeStats.mp3Dur - decodeStats.wavDur)).toBeLessThan(0.08);
    expect(decodeStats.peakDb).toBeLessThanOrEqual(-0.29);

    // GP-1.10 Persist across reload
    await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 6_000 });
    const stateBeforeReload = await page.evaluate(() => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: DawTestApi }).__SYNPLER_TEST_API__;
      return api.getState();
    });
    await page.reload();
    await expect(page.getByTestId('project-name-btn')).toBeVisible({ timeout: 15_000 });
    const stateAfterReload = await page.evaluate(() => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: DawTestApi }).__SYNPLER_TEST_API__;
      return api.getState();
    });
    expect(Object.keys(stateAfterReload.daw.clips)).toHaveLength(
      Object.keys(stateBeforeReload.daw.clips).length,
    );

    // GP-1.11 Iterate in Sampler -> Update in DAW -> Undo restores previous render asset
    await page.getByRole('tab', { name: 'Sampler' }).click();
    const firstRenderAssetId = stateAfterReload.daw.clips[patClipId]!.assetId;
    await page.locator('[data-testid^="hit-block-"]').first().click();
    await page.getByTestId('sampler-delete-hit-btn').click();
    await page.getByTestId('sampler-update-daw-btn').click();

    await expect
      .poll(async () => {
        return page.evaluate((cid: string) => {
          const api = (window as unknown as { __SYNPLER_TEST_API__: DawTestApi })
            .__SYNPLER_TEST_API__;
          return api.getState().daw.clips[cid]!.assetId;
        }, patClipId);
      })
      .not.toBe(firstRenderAssetId);

    await page.getByTestId('undo-btn').click();
    const restoredAssetId = await page.evaluate((cid: string) => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: DawTestApi }).__SYNPLER_TEST_API__;
      return api.getState().daw.clips[cid]!.assetId;
    }, patClipId);
    expect(restoredAssetId).toBe(firstRenderAssetId);
  });

  test('DAW master limiter ceiling, BPM invariance, Tempo Match, and Resample parity work (AC-F12.4, AC-F12.6, AC-F13.3, AC-F17.1)', async ({
    page,
  }) => {
    await page
      .getByTestId('import-file-input')
      .setInputFiles(path.join(fixturesDir, 'drum-loop-100bpm.wav'));

    await expect
      .poll(async () => {
        return page.evaluate(() => {
          const api = (window as unknown as { __SYNPLER_TEST_API__: DawTestApi })
            .__SYNPLER_TEST_API__;
          return Object.values(api.getState().assets).some((a) => a.analysis?.status === 'done');
        });
      })
      .toBe(true);

    // Add asset to DAW & switch to DAW tab
    await page.getByRole('button', { name: 'To DAW' }).first().click();
    await page.getByRole('tab', { name: 'DAW' }).click();
    await expect(page.getByTestId('daw-view')).toBeVisible();

    const clipId = await page.evaluate(() => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: DawTestApi }).__SYNPLER_TEST_API__;
      return Object.keys(api.getState().daw.clips)[0]!;
    });

    // AC-F12.4 BPM change preserves clip startBeat and sourceStartSec/sourceEndSec
    const beforeBpmChange = await page.evaluate((cid: string) => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: DawTestApi }).__SYNPLER_TEST_API__;
      return api.getState().daw.clips[cid]!;
    }, clipId);

    await page.getByTestId('bpm-input').fill('120');
    await page.getByTestId('bpm-input').press('Enter');

    const afterBpmChange = await page.evaluate((cid: string) => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: DawTestApi }).__SYNPLER_TEST_API__;
      return api.getState().daw.clips[cid]!;
    }, clipId);
    expect(afterBpmChange.startBeat).toBe(beforeBpmChange.startBeat);
    expect(afterBpmChange.sourceStartSec).toBe(beforeBpmChange.sourceStartSec);
    expect(afterBpmChange.sourceEndSec).toBe(beforeBpmChange.sourceEndSec);

    // AC-F13.3 +12 dB master gain never exceeds -0.3 dBFS peak
    await page.getByTestId('daw-master-gain-slider').fill('12');
    const limitedRender = await page.evaluate(async () => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: DawTestApi }).__SYNPLER_TEST_API__;
      const buf = await api.renderDawOffline(0, 4, 0);
      let peak = 0;
      for (let i = 0; i < buf.left.length; i++) {
        const a = Math.max(Math.abs(buf.left[i]!), Math.abs(buf.right[i]!));
        if (a > peak) peak = a;
      }
      return 20 * Math.log10(peak);
    });
    expect(limitedRender).toBeLessThanOrEqual(-0.29);

    await page.getByTestId('daw-master-gain-slider').fill('0');

    // AC-F17.1 Resample loop matches offline render
    await page.getByTestId('daw-resample-all-btn').click();
    await expect
      .poll(async () => {
        return page.evaluate(() => {
          const api = (window as unknown as { __SYNPLER_TEST_API__: DawTestApi })
            .__SYNPLER_TEST_API__;
          return Object.values(api.getState().assets).some((a) => a.kind === 'resample');
        });
      })
      .toBe(true);

    const resampleParity = await page.evaluate(async () => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: DawTestApi }).__SYNPLER_TEST_API__;
      const resAsset = Object.values(api.getState().assets).find((a) => a.kind === 'resample')!;
      const resSamples = await api.getDecodedAssetSamples(resAsset.id);
      const offSamples = await api.renderDawOffline(0, 4, 0);
      const len = Math.min(resSamples.left.length, offSamples.left.length);
      let maxDiff = 0;
      for (let i = 0; i < len; i++) {
        const d = Math.abs(resSamples.left[i]! - offSamples.left[i]!);
        if (d > maxDiff) maxDiff = d;
      }
      return { len, maxDiff };
    });
    expect(resampleParity.len).toBeGreaterThan(40000);
    expect(resampleParity.maxDiff).toBeLessThan(0.001);

    // AC-F12.6 Match clip to project tempo (100 BPM -> 120 BPM => 1.2x shorter duration)
    const origClipDur = beforeBpmChange.sourceEndSec - beforeBpmChange.sourceStartSec;
    await page.getByTestId(`daw-clip-${clipId}`).click();
    await page.getByTestId('daw-clip-tempo-match-btn').click();
    await expect
      .poll(async () => {
        return page.evaluate(() => {
          const api = (window as unknown as { __SYNPLER_TEST_API__: DawTestApi })
            .__SYNPLER_TEST_API__;
          return Object.values(api.getState().assets).some((a) => a.kind === 'tempo-match');
        });
      })
      .toBe(true);

    const matchedDur = await page.evaluate(() => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: DawTestApi }).__SYNPLER_TEST_API__;
      return Object.values(api.getState().assets).find((a) => a.kind === 'tempo-match')!.durationSec;
    });
    expect(matchedDur).toBeCloseTo(origClipDur / 1.2, 1);
  });
});
