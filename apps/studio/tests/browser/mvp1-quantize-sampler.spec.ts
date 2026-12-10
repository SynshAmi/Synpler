import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_WAV = path.resolve(HERE, '../fixtures/generated/sine-440hz-4s.wav');

interface Mvp1TestApi {
  getState: () => {
    bpm: number;
    sampler: {
      playbackMode?: 'poly' | 'mono';
      sourceAssetId?: string;
      pads: Record<string, { region?: { assetId: string; startSec: number; endSec: number } }>;
      slicesByAsset: Record<string, Array<{ id: string; startSec: number; endSec: number }>>;
    };
    daw: {
      clips: Record<
        string,
        {
          id: string;
          startBeat: number;
          sourceStartSec: number;
          sourceEndSec: number;
        }
      >;
    };
  };
  triggerLivePadTest: (padId: string) => Promise<void>;
  getActiveSamplerVoiceCount: () => number;
  stopAllSamplerVoices: () => void;
}

test.describe('MVP-1: DAW Bar/Beat/Off Quantization & Sampler Poly/Mono + Previews', () => {
  test('verifies Bar/Beat/Off move & trim snap, BPM input width, sample & chop audition, and Polyphonic vs Monophonic playback', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.addInitScript(() => {
      (window as unknown as Record<string, unknown>)['__SYNPLER_TEST__'] = true;
    });
    await page.goto('/');
    await expect(page.getByTestId('arrangement-workspace')).toBeVisible();

    // 1. BPM input should render 120.0 without horizontal text clipping
    const bpmInput = page.getByTestId('bpm-input');
    const bpmOverflow = await bpmInput.evaluate((el: HTMLInputElement) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(bpmOverflow.scrollWidth).toBeLessThanOrEqual(bpmOverflow.clientWidth + 1);

    // 2. Snap dropdown has exactly Bar, Beat, Off
    const snapSelect = page.getByTestId('daw-snap-select');
    const snapValues = await snapSelect
      .locator('option')
      .evaluateAll((opts) => opts.map((o) => (o as HTMLOptionElement).value));
    expect(snapValues).toEqual(['bar', 'beat', 'off']);

    // 3. Import 4s WAV onto an Audio track (8 beats at 120 BPM)
    await page.getByTestId('daw-add-track-btn').click();
    await page.getByTestId('add-track-audio').click();
    await page.getByTestId('track-audio-import-input').setInputFiles(FIXTURE_WAV);
    await expect(page.getByTestId('lab-waveform-container')).toBeVisible({ timeout: 15_000 });

    const clipId = await page.evaluate(() => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: Mvp1TestApi }).__SYNPLER_TEST_API__;
      return Object.keys(api.getState().daw.clips)[0]!;
    });

    const clipEl = page.getByTestId(`daw-clip-${clipId}`);
    const initialClipBox = (await clipEl.boundingBox())!;
    const pxPerBeat = initialClipBox.width / 8;

    // 3a. Move on Beat snap
    await snapSelect.selectOption('beat');
    await page.mouse.move(
      initialClipBox.x + initialClipBox.width / 2,
      initialClipBox.y + initialClipBox.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      initialClipBox.x + initialClipBox.width / 2 + 1.3 * pxPerBeat,
      initialClipBox.y + initialClipBox.height / 2,
      { steps: 5 },
    );
    await page.mouse.up();

    const afterMoveBeat = await page.evaluate((id) => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: Mvp1TestApi }).__SYNPLER_TEST_API__;
      return api.getState().daw.clips[id]!.startBeat;
    }, clipId);
    expect(afterMoveBeat).toBe(1);

    // 3b. Left trim on Beat snap (drag left handle right by ~0.9 beats -> snaps startBeat from 1 to 2)
    const leftHandle = page.getByTestId(`daw-trim-left-${clipId}`);
    const leftBox = (await leftHandle.boundingBox())!;
    await page.mouse.move(leftBox.x + leftBox.width / 2, leftBox.y + leftBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(
      leftBox.x + leftBox.width / 2 + 0.9 * pxPerBeat,
      leftBox.y + leftBox.height / 2,
      { steps: 5 },
    );
    await page.mouse.up();

    const afterLeftTrim = await page.evaluate((id) => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: Mvp1TestApi }).__SYNPLER_TEST_API__;
      return api.getState().daw.clips[id]!;
    }, clipId);
    expect(afterLeftTrim.startBeat).toBe(2);
    expect(afterLeftTrim.sourceStartSec).toBeCloseTo(0.5, 3);

    // 3c. Right trim on Beat snap (currently endBeat = 2 + 7 = 9; drag left by ~1.3 beats -> snaps endBeat to 8)
    const rightHandle = page.getByTestId(`daw-trim-right-${clipId}`);
    const rightBox = (await rightHandle.boundingBox())!;
    await page.mouse.move(rightBox.x + rightBox.width / 2, rightBox.y + rightBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(
      rightBox.x + rightBox.width / 2 - 1.3 * pxPerBeat,
      rightBox.y + rightBox.height / 2,
      { steps: 5 },
    );
    await page.mouse.up();

    const afterRightTrimBeat = await page.evaluate((id) => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: Mvp1TestApi }).__SYNPLER_TEST_API__;
      const c = api.getState().daw.clips[id]!;
      return c.startBeat + (c.sourceEndSec - c.sourceStartSec) * 2;
    }, clipId);
    expect(afterRightTrimBeat).toBeCloseTo(8, 3);

    // 3d. Move on Bar snap (from 2 + 1.6 = 3.6 -> snaps to Bar 2 / beat 4)
    await snapSelect.selectOption('bar');
    const movedBox = (await clipEl.boundingBox())!;
    await page.mouse.move(movedBox.x + movedBox.width / 2, movedBox.y + movedBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(
      movedBox.x + movedBox.width / 2 + 1.6 * pxPerBeat,
      movedBox.y + movedBox.height / 2,
      { steps: 5 },
    );
    await page.mouse.up();

    const afterMoveBar = await page.evaluate((id) => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: Mvp1TestApi }).__SYNPLER_TEST_API__;
      return api.getState().daw.clips[id]!.startBeat;
    }, clipId);
    expect(afterMoveBar).toBe(4);

    // 3e. Right trim on Off snap allows sub-beat fractional end position
    await snapSelect.selectOption('off');
    const rightBoxOff = (await rightHandle.boundingBox())!;
    await page.mouse.move(rightBoxOff.x + rightBoxOff.width / 2, rightBoxOff.y + rightBoxOff.height / 2);
    await page.mouse.down();
    await page.mouse.move(
      rightBoxOff.x + rightBoxOff.width / 2 - 0.37 * pxPerBeat,
      rightBoxOff.y + rightBoxOff.height / 2,
      { steps: 5 },
    );
    await page.mouse.up();

    const afterRightTrimOff = await page.evaluate((id) => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: Mvp1TestApi }).__SYNPLER_TEST_API__;
      const c = api.getState().daw.clips[id]!;
      return c.startBeat + (c.sourceEndSec - c.sourceStartSec) * 2;
    }, clipId);
    expect(afterRightTrimOff).toBeGreaterThan(9.3);
    expect(afterRightTrimOff).toBeLessThan(9.9);

    // 4. Add Sampler track & verify Full Sample Preview, Chop Audition, and Poly/Mono modes
    await page.getByTestId('daw-add-track-btn').click();
    await page.getByTestId('add-track-sampler').click();
    await page.getByTestId('bottom-dock-expand-btn').click();
    await expect(page.getByTestId('sampler-view')).toBeVisible();

    const samplerTrackId = await page.evaluate(() => {
      const api = (window as unknown as {
        __SYNPLER_TEST_API__: {
          getState: () => {
            daw: { trackOrder: string[]; tracks: Record<string, { kind?: string }> };
          };
        };
      }).__SYNPLER_TEST_API__;
      const st = api.getState();
      return st.daw.trackOrder.find((id) => st.daw.tracks[id]?.kind === 'sampler')!;
    });

    await page.getByTestId('sampler-source-select').selectOption({ index: 1 });

    // Full sample preview toggle
    const samplePreviewBtn = page.getByTestId('sampler-preview-source-btn');
    await expect(samplePreviewBtn).toContainText('Play Full Sample');
    await samplePreviewBtn.click();
    await expect(samplePreviewBtn).toContainText('Stop Sample');
    await samplePreviewBtn.click();
    await expect(samplePreviewBtn).toContainText('Play Full Sample');

    // Equal chop 4 + individual chop audition
    await page.getByTestId('sampler-equal-count').selectOption('4');
    await page.getByTestId('sampler-chop-btn').click();
    const chop0Preview = page.getByTestId('sampler-preview-slice-0');
    await expect(chop0Preview).toBeVisible();
    await chop0Preview.click();
    await expect(chop0Preview).toHaveText('■');
    await chop0Preview.click();
    await expect(chop0Preview).toHaveText('▶');

    await page.getByTestId('sampler-assign-all-btn').click();

    // Polyphonic mode lets multiple pads overlap simultaneously
    const polyBtn = page.getByTestId('sampler-mode-poly-btn');
    const monoBtn = page.getByTestId('sampler-mode-mono-btn');
    await expect(polyBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(monoBtn).toHaveAttribute('aria-pressed', 'false');

    const polyCount = await page.evaluate(async () => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: Mvp1TestApi }).__SYNPLER_TEST_API__;
      api.stopAllSamplerVoices();
      await api.triggerLivePadTest('A1');
      await api.triggerLivePadTest('A2');
      return api.getActiveSamplerVoiceCount();
    });
    expect(polyCount).toBe(2);

    // Switch to Monophonic: triggering A2 immediately cuts A1 down to 1 active voice
    await monoBtn.click();
    await expect(monoBtn).toHaveAttribute('aria-pressed', 'true');

    const monoCount = await page.evaluate(async () => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: Mvp1TestApi }).__SYNPLER_TEST_API__;
      api.stopAllSamplerVoices();
      await api.triggerLivePadTest('A1');
      await api.triggerLivePadTest('A2');
      return api.getActiveSamplerVoiceCount();
    });
    expect(monoCount).toBe(1);

    // Persistence across reload preserves Monophonic mode
    await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 6_000 });
    await page.reload();
    await page.getByTestId(`daw-track-header-${samplerTrackId}`).click();
    await expect(page.getByTestId('sampler-mode-mono-btn')).toHaveAttribute('aria-pressed', 'true');

    expect(errors).toEqual([]);
  });
});
