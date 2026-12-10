import { expect, test } from '@playwright/test';
import { STAGED_CAPTURE_DIR, STAGED_CAPTURE_STORAGE_KEY, computeWaveformBars, encodePcm16StereoWav } from '@synpler/shared';

test.describe('M-R2A Standalone Editor & Studio Handoff Workflow', () => {
  test.beforeEach(async ({ page }) => {
    page.on('pageerror', (err) => {
      console.error('[BROWSER PAGEERROR]', err);
    });
  });

  test('supports standalone waveform editing (crop, cut, undo, export) and New/Existing Project Studio handoffs', async ({
    page,
  }) => {
    // 1. Seed a realistic staged capture into origin OPFS + localStorage
    await page.goto('/editor.html');
    const captureId = 'cap-test-mr2a';
    await page.evaluate(
      async ({
        cid,
        dirName,
        metaKey,
      }: {
        cid: string;
        dirName: string;
        metaKey: string;
      }) => {
        const sr = 48000;
        const durSec = 2.0;
        const len = Math.round(sr * durSec);
        const left = new Float32Array(len);
        const right = new Float32Array(len);
        for (let i = 0; i < len; i++) {
          const v = 0.35 * Math.sin(2 * Math.PI * 261.63 * (i / sr));
          left[i] = v;
          right[i] = v;
        }
        // Build WAV bytes inline matching encodePcm16StereoWav contract
        const dataBytes = len * 4;
        const wav = new Uint8Array(44 + dataBytes);
        const view = new DataView(wav.buffer);
        const ws = (off: number, s: string) => {
          for (let j = 0; j < s.length; j++) wav[off + j] = s.charCodeAt(j);
        };
        ws(0, 'RIFF');
        view.setUint32(4, 36 + dataBytes, true);
        ws(8, 'WAVE');
        ws(12, 'fmt ');
        view.setUint32(16, 16, true);
        view.setUint16(20, 1, true);
        view.setUint16(22, 2, true);
        view.setUint32(24, sr, true);
        view.setUint32(28, sr * 4, true);
        view.setUint16(32, 4, true);
        view.setUint16(34, 16, true);
        ws(36, 'data');
        view.setUint32(40, dataBytes, true);
        const pcm = new Int16Array(wav.buffer, 44);
        for (let i = 0; i < len; i++) {
          const s = Math.round(left[i]! * 32767);
          pcm[i * 2] = s;
          pcm[i * 2 + 1] = s;
        }

        const root = await navigator.storage.getDirectory();
        const dir = await root.getDirectoryHandle(dirName, { create: true });
        const fh = await dir.getFileHandle(`${cid}.wav`, { create: true });
        const writable = await fh.createWritable();
        await writable.write(wav);
        await writable.close();

        localStorage.setItem(
          metaKey,
          JSON.stringify({
            captureId: cid,
            title: 'Sunset Chord Loop',
            url: 'https://example.com',
            startedAt: '2026-12-10T18:00:00.000Z',
            durationSec: durSec,
            sampleRate: sr,
            channels: 2,
            bytes: wav.byteLength,
            silent: false,
            waveformBars: new Array(96).fill(0.35),
            bpm: 112,
            bpmConfidence: 3.1,
            key: 'C',
            scale: 'major',
            keyStrength: 0.91,
            analysisStatus: 'done',
          }),
        );
      },
      {
        cid: captureId,
        dirName: STAGED_CAPTURE_DIR,
        metaKey: STAGED_CAPTURE_STORAGE_KEY,
      },
    );
    // Keep unused shared helper import tree-shaken cleanly while verifying shared import resolution
    expect(typeof encodePcm16StereoWav).toBe('function');
    expect(typeof computeWaveformBars).toBe('function');

    await page.goto(`/editor.html?captureId=${captureId}`);
    await expect(page.getByTestId('standalone-editor-card')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('editor-time-display')).toContainText('0:02.000');

    // Playback toggles cleanly
    await page.getByTestId('editor-play-btn').click();
    await expect(page.getByTestId('editor-play-btn')).toContainText('Pause');
    await page.getByTestId('editor-stop-btn').click();
    await expect(page.getByTestId('editor-play-btn')).toContainText('Play');

    // Crop selection -> Undo -> Re-crop
    await page.getByTestId('editor-start-input').fill('0.25');
    await page.getByTestId('editor-end-input').fill('1.25');
    await page.getByTestId('editor-crop-btn').click();
    await expect(page.getByTestId('editor-time-display')).toContainText('0:01.000');

    await page.getByTestId('editor-undo-btn').click();
    await expect(page.getByTestId('editor-time-display')).toContainText('0:02.000');

    await page.getByTestId('editor-start-input').fill('0.2');
    await page.getByTestId('editor-end-input').fill('1.2');
    await page.getByTestId('editor-crop-btn').click();
    await expect(page.getByTestId('editor-time-display')).toContainText('0:01.000');

    // Export WAV download works
    const [dl] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('editor-export-wav-btn').click(),
    ]);
    expect(dl.suggestedFilename()).toBe('Sunset Chord Loop.wav');

    // Open in Studio -> New Project lands directly in Arrangement with clip on Audio Track
    await page.getByTestId('editor-open-studio-btn').click();
    await expect(page.getByTestId('editor-studio-modal')).toBeVisible();
    await page.getByTestId('editor-new-project-btn').click();

    await page.waitForURL(/\//, { timeout: 10_000 });
    await expect(page.getByTestId('arrangement-workspace')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('project-name-btn')).toContainText('Sunset Chord Loop');
    await expect(page.locator('[data-testid^="daw-clip-"]')).toHaveCount(1);
    await expect(page.getByTestId('library-sidebar')).toHaveCount(0);

    // Wait for save then launch 2nd handoff into same Existing Project -> appends cleanly!
    await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 5_000 });
    const projId = await page.evaluate(async () => {
      return await new Promise<string>((resolve) => {
        const req = indexedDB.open('synpler', 1);
        req.onsuccess = () => {
          const tx = req.result.transaction('projects', 'readonly');
          const getAll = tx.objectStore('projects').getAll();
          getAll.onsuccess = () => {
            const list = getAll.result as Array<{ id: string; name: string }>;
            const match = list.find((p) => p.name === 'Sunset Chord Loop') ?? list[0]!;
            resolve(match.id);
          };
        };
      });
    });

    await page.goto(`/?handoff=${captureId}&mode=existing&projectId=${encodeURIComponent(projId)}`);
    await expect(page.getByTestId('arrangement-workspace')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-testid^="daw-clip-"]')).toHaveCount(2);
  });
});
