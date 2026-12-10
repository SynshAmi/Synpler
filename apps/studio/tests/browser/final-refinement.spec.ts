import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_WAV = path.resolve(HERE, '../fixtures/generated/sine-440hz-4s.wav');
const SCREEN_DIR = process.env.SYNPLER_SCREEN_DIR;

interface StudioTestApi {
  getState: () => {
    id: string;
    name: string;
    assets: Record<string, { id: string; name: string; durationSec: number }>;
    midi: {
      activeClipId?: string;
      clips: Record<string, { id: string; instrument: string; notes: Array<{ id: string; pitch: number }> }>;
    };
    daw: {
      trackOrder: string[];
      tracks: Record<string, { id: string; kind?: string; sequenceId?: string; midiClipId?: string }>;
      clips: Record<string, { id: string; trackId: string; assetId: string }>;
      loopRegion: { enabled: boolean; startBeat: number; endBeat: number };
      patternClips?: Record<string, { id: string; trackId: string; kind: string; durationBeats: number; loop: boolean }>;
    };
  };
}

test.describe('Final Refinement Pass E2E', () => {
  test('verifies loop playback wrapping, standalone Projects delete, Sampler trim + Piano Roll MIDI, Drum kits & wordmark', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.addInitScript(() => {
      (window as unknown as Record<string, unknown>)['__SYNPLER_TEST__'] = true;
      try {
        localStorage.setItem('synpler:onboarding-dismissed', '1');
      } catch {
        // Ignore
      }
    });

    await page.goto('/');
    await expect(page.getByTestId('synpler-wordmark')).toBeVisible({ timeout: 25_000 });
    await expect(page.getByTestId('synpler-wordmark')).toContainText('SYNPLER');
    await expect(page.getByTestId('jobs-tray-btn')).toContainText('Tasks');
    await expect(page.getByTestId('daw-resample-all-btn')).toContainText('Bounce Loop');

    // Add Audio track & import real fixture WAV
    await page.getByTestId('daw-add-track-btn').click();
    await page.getByTestId('add-track-audio').click();
    await page.getByTestId('track-audio-import-input').setInputFiles(FIXTURE_WAV);
    await expect(page.getByTestId('lab-waveform-container')).toBeVisible({ timeout: 20_000 });

    const clipId = await page.evaluate(() => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: StudioTestApi }).__SYNPLER_TEST_API__;
      return Object.keys(api.getState().daw.clips)[0]!;
    });
    expect(clipId).toBeTruthy();

    // 1. Test Arrangement Loop Playback synchronization
    await page.getByTestId('topbar-loop-btn').click();
    const initialLoop = await page.evaluate(() => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: StudioTestApi }).__SYNPLER_TEST_API__;
      return api.getState().daw.loopRegion;
    });
    expect(initialLoop.enabled).toBe(true);

    // Start transport playback and verify transport-pos advances smoothly without hanging
    await page.getByTestId('transport-play-btn').click();
    const posSamples: string[] = [];
    for (let i = 0; i < 6; i++) {
      await page.waitForTimeout(220);
      posSamples.push((await page.getByTestId('transport-pos').textContent()) ?? '');
    }
    await page.getByTestId('transport-play-btn').click();
    const uniquePositions = new Set(posSamples);
    expect(uniquePositions.size).toBeGreaterThanOrEqual(3);

    // Disable loop cleanly via TopBar
    await page.getByTestId('topbar-loop-btn').click();
    const loopAfter = await page.evaluate(() => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: StudioTestApi }).__SYNPLER_TEST_API__;
      return api.getState().daw.loopRegion.enabled;
    });
    expect(loopAfter).toBe(false);

    // 2. Test Sampler Source Sample Editor & Piano Roll MIDI integration
    await page.getByTestId('daw-add-track-btn').click();
    await page.getByTestId('add-track-sampler').click();
    await expect(page.getByTestId('sampler-view')).toBeVisible();
    await page
      .getByTestId(`daw-drag-sampler-${clipId}`)
      .dragTo(page.getByTestId('sampler-source-panel'));
    await expect(page.getByTestId('sampler-scrub-slider')).toBeVisible();
    await expect(page.getByTestId('sampler-sample-editor-bar')).toBeVisible();

    await page.getByTestId('sampler-trim-start-input').fill('0.2');
    await page.getByTestId('sampler-trim-end-input').fill('1.4');
    await page.getByTestId('sampler-apply-trim-btn').click();
    await expect(page.getByTestId('sampler-notice')).toContainText('Created new trimmed sample', {
      timeout: 15_000,
    });

    // Chop equal 4, assign to Bank A, then send to Piano Roll (MIDI)
    await page.getByTestId('sampler-equal-count').selectOption('4');
    await page.getByTestId('sampler-chop-btn').click();
    await page.getByTestId('sampler-assign-all-btn').click();
    if (SCREEN_DIR) {
      await page.screenshot({ path: path.join(SCREEN_DIR, 'screen-sampler.png') });
    }
    await page.getByTestId('sampler-edit-piano-roll-btn').click();
    await expect(page.getByTestId('midi-instrument-select')).toHaveValue('sampler');
    if (SCREEN_DIR) {
      await page.screenshot({ path: path.join(SCREEN_DIR, 'screen-piano-roll.png') });
    }

    // 3. Test Drum Sequencer Kits & Extend 1 Bar
    await page.getByTestId('daw-add-track-btn').click();
    await page.getByTestId('add-track-sequencer').click();
    await expect(page.getByTestId('seq-kit-select')).toBeVisible();
    await page.getByTestId('seq-kit-select').selectOption('electronic');
    await expect(page.getByTestId('seq-row-0')).toContainText('808 Sub Kick');
    await page.getByTestId('seq-extend-bar-btn').click();
    await expect(page.getByTestId('seq-bar-page-1')).toBeVisible();
    if (SCREEN_DIR) {
      await page.screenshot({ path: path.join(SCREEN_DIR, 'screen-sequencer.png') });
    }

    // 4. Test standalone Projects Page delete -> stays on Projects empty state without auto-creating
    await page.getByTestId('projects-screen-btn').click();
    await expect(page.getByTestId('projects-screen')).toBeVisible();
    while ((await page.locator('[data-testid^="project-delete-btn-"]').count()) > 0) {
      await page.locator('[data-testid^="project-delete-btn-"]').first().click();
      await page.getByTestId('confirm-delete-project-btn').click();
    }
    await expect(page.getByTestId('projects-empty-state')).toBeVisible();
    await expect(page.getByTestId('projects-screen')).toBeVisible();
    if (SCREEN_DIR) {
      await page.screenshot({ path: path.join(SCREEN_DIR, 'screen-projects-empty.png') });
    }

    expect(errors).toEqual([]);
  });
});
