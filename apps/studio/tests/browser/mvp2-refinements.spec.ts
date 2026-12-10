import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_WAV = path.resolve(HERE, '../fixtures/generated/sine-440hz-4s.wav');

interface RefinementsTestApi {
  getState: () => {
    id: string;
    name: string;
    assets: Record<string, { id: string; durationSec: number }>;
    sampler: {
      sourceAssetId?: string;
      slicesByAsset: Record<string, Array<{ id: string; startSec: number; endSec: number }>>;
    };
    daw: {
      trackOrder: string[];
      tracks: Record<string, { id: string; name: string; solo: boolean; mute: boolean }>;
      clips: Record<string, { id: string; trackId: string; assetId: string }>;
      loopRegion: { enabled: boolean; startBeat: number; endBeat: number };
    };
  };
  getLiveTrackAudibilitySnapshot: () => Record<string, number>;
}

test.describe('MVP Refinements (Items 1-6)', () => {
  test('verifies live Solo switching, loop snap accuracy & toggle, expanded panel resize, Sampler clip drag + slice editing, Transport toggle, and Save/Save As', async ({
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

    // Rename initial project so we can unambiguously verify Save As preserves original separately
    await page.getByTestId('project-name-btn').click();
    await page.getByTestId('project-name-input').fill('Original Song');
    await page.getByTestId('project-name-input').press('Enter');
    await expect(page.getByTestId('project-name-btn')).toContainText('Original Song');
    const originalProjectId = await page.evaluate(
      () =>
        (window as unknown as { __SYNPLER_TEST_API__: RefinementsTestApi }).__SYNPLER_TEST_API__.getState().id,
    );

    // Create Track 2 (Audio) beside default Track 1 and import audio onto both
    await page.getByTestId('daw-add-track-btn').click();
    await page.getByTestId('add-track-audio').click();
    await page.getByTestId('track-audio-import-input').setInputFiles(FIXTURE_WAV);
    await expect(page.getByTestId('lab-waveform-container')).toBeVisible({ timeout: 15_000 });

    const { track1Id, track2Id, clipId } = await page.evaluate(() => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: RefinementsTestApi })
        .__SYNPLER_TEST_API__;
      const st = api.getState();
      return {
        track1Id: st.daw.trackOrder[0]!,
        track2Id: st.daw.trackOrder[1]!,
        clipId: Object.keys(st.daw.clips)[0]!,
      };
    });

    // 1. Transport Play/Pause single toggle + 2. Live Solo during playback without stop/restart
    const playBtn = page.getByTestId('transport-play-btn');
    await expect(playBtn).toContainText('Play');
    await playBtn.click();
    await expect(playBtn).toContainText('Pause');
    await expect(playBtn).toHaveAttribute('aria-pressed', 'true');

    // Initially both audible
    await expect
      .poll(() =>
        page.evaluate(() =>
          (window as unknown as { __SYNPLER_TEST_API__: RefinementsTestApi }).__SYNPLER_TEST_API__.getLiveTrackAudibilitySnapshot(),
        ),
      )
      .toEqual({ [track1Id]: 1, [track2Id]: 1 });

    // Solo track 1 LIVE while playing -> track 2 immediately mutes cleanly
    await page.getByTestId(`track-solo-${track1Id}`).click();
    await expect
      .poll(() =>
        page.evaluate(() =>
          (window as unknown as { __SYNPLER_TEST_API__: RefinementsTestApi }).__SYNPLER_TEST_API__.getLiveTrackAudibilitySnapshot(),
        ),
      )
      .toEqual({ [track1Id]: 1, [track2Id]: 0 });

    // Select track 2 header and solo track 2 / un-solo track 1 LIVE -> switches immediately!
    await page.getByTestId(`daw-track-header-${track2Id}`).click();
    await page.getByTestId(`track-solo-${track2Id}`).click();
    await page.getByTestId(`track-solo-${track1Id}`).click();
    await expect
      .poll(() =>
        page.evaluate(() =>
          (window as unknown as { __SYNPLER_TEST_API__: RefinementsTestApi }).__SYNPLER_TEST_API__.getLiveTrackAudibilitySnapshot(),
        ),
      )
      .toEqual({ [track1Id]: 0, [track2Id]: 1 });

    // Toggle Pause via same Play/Pause button
    await playBtn.click();
    await expect(playBtn).toContainText('Play');
    await expect(playBtn).toHaveAttribute('aria-pressed', 'false');

    // 3. Loop region creation and Bar/Beat snapping + Loop Snap disable
    const clipEl = page.getByTestId(`daw-clip-${clipId}`);
    const clipBox = (await clipEl.boundingBox())!;
    const pxPerBeat = clipBox.width / 8;

    await page.getByTestId('daw-snap-select').selectOption('bar');
    const loopSnapCheckbox = page.getByTestId('daw-loop-snap-checkbox');
    await expect(loopSnapCheckbox).toBeChecked();

    const ruler = page.getByTestId('daw-ruler');
    const rBox = (await ruler.boundingBox())!;
    await page.mouse.move(rBox.x + 0.15 * pxPerBeat, rBox.y + rBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(rBox.x + 7.75 * pxPerBeat, rBox.y + rBox.height / 2, { steps: 6 });
    await page.mouse.up();

    const snappedLoop = await page.evaluate(() => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: RefinementsTestApi })
        .__SYNPLER_TEST_API__;
      return api.getState().daw.loopRegion;
    });
    expect(snappedLoop.enabled).toBe(true);
    expect(snappedLoop.startBeat).toBe(0);
    expect(snappedLoop.endBeat).toBe(8); // Exact bar boundary, no +0.25 overshoot!

    // Disable Loop Snap -> free placement allowed
    await loopSnapCheckbox.uncheck();
    await page.mouse.move(rBox.x + 1.35 * pxPerBeat, rBox.y + rBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(rBox.x + 5.45 * pxPerBeat, rBox.y + rBox.height / 2, { steps: 6 });
    await page.mouse.up();

    const freeLoop = await page.evaluate(() => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: RefinementsTestApi })
        .__SYNPLER_TEST_API__;
      return api.getState().daw.loopRegion;
    });
    expect(freeLoop.startBeat).toBeGreaterThan(1.0);
    expect(freeLoop.startBeat).toBeLessThan(1.8);
    expect(freeLoop.endBeat).toBeGreaterThan(5.0);
    expect(freeLoop.endBeat).toBeLessThan(5.9);

    // 4 & 5. Add Sampler track -> drag arrangement clip into Sampler -> edit chops -> expanded panel resize!
    await page.getByTestId('daw-add-track-btn').click();
    await page.getByTestId('add-track-sampler').click();
    await expect(page.getByTestId('sampler-view')).toBeVisible();

    // Drag Arrangement clip header grip directly to Sampler Source panel
    await page
      .getByTestId(`daw-drag-sampler-${clipId}`)
      .dragTo(page.getByTestId('sampler-source-panel'));
    await expect(page.getByTestId('sampler-preview-source-btn')).toBeVisible();
    await expect(page.getByTestId('sampler-notice')).toContainText('Loaded arrangement clip');

    // Expand Sampler dock -> verify top boundary resizer still drags down to custom height!
    const expandBtn = page.getByTestId('bottom-dock-expand-btn');
    await expandBtn.click();
    await expect(expandBtn).toContainText('Restore Arrangement');
    const expandedBox = (await page.getByTestId('bottom-editor-dock').boundingBox())!;
    const resizerBox = (await page.getByTestId('bottom-dock-resizer').boundingBox())!;
    await page.mouse.move(resizerBox.x + resizerBox.width / 2, resizerBox.y + resizerBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(
      resizerBox.x + resizerBox.width / 2,
      resizerBox.y + 180,
      { steps: 6 },
    );
    await page.mouse.up();
    await expect(expandBtn).toContainText('Expand');
    const shrunkBox = (await page.getByTestId('bottom-editor-dock').boundingBox())!;
    expect(shrunkBox.height).toBeLessThan(expandedBox.height - 80);

    // Auto Chop 4 slices, fine-tune Slice #1 boundary, and split Slice #1 -> 5 slices!
    await page.getByTestId('sampler-equal-count').selectOption('4');
    await page.getByTestId('sampler-chop-btn').click();
    await page.getByTestId('sampler-slice-pill-0').click();
    await expect(page.getByTestId('sampler-slice-editor')).toBeVisible();

    const endInput = page.getByTestId('sampler-slice-end-input');
    await endInput.fill('0.85');
    await page.getByTestId('sampler-split-slice-btn').click();

    const sliceCountAfterEdit = await page.evaluate(() => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: RefinementsTestApi })
        .__SYNPLER_TEST_API__;
      const sid = api.getState().sampler.sourceAssetId!;
      return api.getState().sampler.slicesByAsset[sid]!.length;
    });
    expect(sliceCountAfterEdit).toBe(5);

    // 6. Explicit Save Project & Save As separate copy
    await page.getByTestId('save-project-btn').click();
    await expect(page.getByTestId('save-status')).toHaveText('Saved');

    await page.getByTestId('save-as-project-btn').click();
    await expect(page.getByTestId('save-as-dialog')).toBeVisible();
    await page.getByTestId('save-as-name-input').fill('Bass Guitar Remix Copy');
    await page.getByTestId('save-as-confirm-btn').click();

    await expect(page.getByTestId('save-as-dialog')).toHaveCount(0);
    await expect(page.getByTestId('project-name-btn')).toContainText('Bass Guitar Remix Copy');

    const copiedProjectId = await page.evaluate(
      () =>
        (window as unknown as { __SYNPLER_TEST_API__: RefinementsTestApi }).__SYNPLER_TEST_API__.getState().id,
    );
    expect(copiedProjectId).not.toBe(originalProjectId);

    // Open Projects Screen and verify both original and copy exist as distinct projects
    await page.getByTestId('projects-screen-btn').click();
    await expect(page.getByText('Original Song', { exact: true })).toBeVisible();
    await expect(page.getByText('Bass Guitar Remix Copy', { exact: true }).first()).toBeVisible();

    expect(errors).toEqual([]);
  });
});
