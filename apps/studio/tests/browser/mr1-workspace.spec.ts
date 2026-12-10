import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_WAV = path.resolve(HERE, '../fixtures/generated/chords-a-minor.wav');

test.describe('M-R1 Unified Arrangement Workspace & Contextual Bottom Dock', () => {
  test('opens directly in Arrangement with collapsed Library, creates typed tracks, resizes/expands/collapses contextual editors, and persists Key/TimeSig & ZIP round-trip', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/');
    await expect(page.getByTestId('arrangement-workspace')).toBeVisible();
    await expect(page.getByTestId('daw-view')).toBeVisible();

    // 1. No top-level mode tabs; Library is collapsed by default
    await expect(page.getByRole('tab')).toHaveCount(0);
    await expect(page.getByTestId('library-sidebar')).toHaveCount(0);

    // Toggle Library open and closed cleanly
    await page.getByTestId('library-toggle-btn').click();
    await expect(page.getByTestId('library-sidebar')).toBeVisible();
    await page.getByTestId('library-toggle-btn').click();
    await expect(page.getByTestId('library-sidebar')).toHaveCount(0);

    // 2. Project Key and Time Signature persist across reload
    await page.getByTestId('project-key-select').selectOption('A');
    await page.getByTestId('project-scale-select').selectOption('minor');
    await page.getByTestId('project-timesig-select').selectOption('3/4');

    // 3. Add Track compact popover -> add Instrument, two Sequencers, Sampler, Audio
    await page.getByTestId('daw-add-track-btn').click();
    await expect(page.getByTestId('add-track-popover')).toBeVisible();
    await page.getByTestId('add-track-instrument').click();
    await expect(page.getByTestId('bottom-editor-dock')).toBeVisible();
    await expect(page.getByTestId('piano-roll-grid')).toBeVisible();

    // Switch Instrument track sound from Piano -> Synth and verify track identity badge updates
    await page.getByTestId('midi-instrument-select').selectOption('synth');
    await expect(page.getByTestId('bottom-dock-track-name')).toHaveText('Instrument 1');

    // Add two Drum Sequencer tracks and verify genuinely independent patterns
    await page.getByTestId('daw-add-track-btn').click();
    await page.getByTestId('add-track-sequencer').click();
    await expect(page.getByTestId('bottom-dock-track-name')).toHaveText('Drums 1');
    const step0Row0 = page.getByTestId('seq-step-0-0');
    await step0Row0.click();
    await expect(step0Row0).toHaveAttribute('aria-pressed', 'true');

    await page.getByTestId('daw-add-track-btn').click();
    await page.getByTestId('add-track-sequencer').click();
    await expect(page.getByTestId('bottom-dock-track-name')).toHaveText('Drums 2');
    // Drums 2 must open its OWN fresh empty pattern, not Drums 1's active step
    await expect(page.getByTestId('seq-step-0-0')).toHaveAttribute('aria-pressed', 'false');

    // Add Sampler track and verify Sampler contextual editor
    await page.getByTestId('daw-add-track-btn').click();
    await page.getByTestId('add-track-sampler').click();
    await expect(page.getByTestId('sampler-pad-grid-panel')).toBeVisible();

    // Add an empty Audio track and import audio directly onto it
    await page.getByTestId('daw-add-track-btn').click();
    await page.getByTestId('add-track-audio').click();
    await expect(page.getByTestId('audio-track-empty-editor')).toBeVisible();
    await page.getByTestId('track-audio-import-input').setInputFiles(FIXTURE_WAV);
    await expect(page.getByTestId('lab-waveform-container')).toBeVisible({ timeout: 15_000 });

    // 4. Verify Bottom Editor Dock vertical drag-resize, Expand/Restore, Mix & FX switch, and Collapse
    const dock = page.getByTestId('bottom-editor-dock');
    const initialBox = await dock.boundingBox();
    expect(initialBox).not.toBeNull();
    const resizer = page.getByTestId('bottom-dock-resizer');
    const rBox = (await resizer.boundingBox())!;
    await page.mouse.move(rBox.x + rBox.width / 2, rBox.y + rBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(rBox.x + rBox.width / 2, rBox.y - 90, { steps: 6 });
    await page.mouse.up();
    const resizedBox = await dock.boundingBox();
    expect(resizedBox!.height).toBeGreaterThan(initialBox!.height + 40);

    // Switch to Mix & FX and back to Editor
    await page.getByTestId('bottom-dock-mode-mix').click();
    await expect(page.getByTestId('daw-fx-panel')).toBeVisible();
    await page.getByTestId('bottom-dock-mode-editor').click();

    // Expand to full workspace and restore
    await page.getByTestId('bottom-dock-expand-btn').click();
    await expect(page.getByTestId('daw-view')).toHaveCount(0);
    await page.getByTestId('bottom-dock-expand-btn').click();
    await expect(page.getByTestId('daw-view')).toBeVisible();

    // Collapse dock -> Arrangement dominates
    await page.getByTestId('bottom-dock-close-btn').click();
    await expect(page.getByTestId('bottom-editor-dock')).toHaveCount(0);

    // 5. Wait for autosave to complete and verify Reload persistence
    await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 5_000 });
    await page.reload();
    await expect(page.getByTestId('arrangement-workspace')).toBeVisible();
    await expect(page.getByTestId('project-key-select')).toHaveValue('A');
    await expect(page.getByTestId('project-scale-select')).toHaveValue('minor');
    await expect(page.getByTestId('project-timesig-select')).toHaveValue('3/4');

    // Verify all 6 tracks (default Track 1 + 5 created) persisted cleanly
    await expect(page.locator('[data-testid^="daw-track-header-"]')).toHaveCount(6);

    // 6. Export ZIP and re-import as a fresh copy verifying typed track round-trip
    await page.getByTestId('projects-screen-btn').click();
    const exportBtn = page.locator('[data-testid^="export-project-zip-btn-"]').first();
    const dlPromise = page.waitForEvent('download');
    await exportBtn.click();
    const download = await dlPromise;
    const zipPath = await download.path();
    expect(zipPath).toBeTruthy();
    await page.getByTestId('import-project-zip-input').setInputFiles(zipPath!);
    await expect(page.getByTestId('arrangement-workspace')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('[data-testid^="daw-track-header-"]')).toHaveCount(6);
    await expect(page.getByTestId('project-key-select')).toHaveValue('A');

    expect(errors).toEqual([]);
  });
});
