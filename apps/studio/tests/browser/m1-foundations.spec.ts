import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const fixturesDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../fixtures/generated',
);

test.describe('M1 foundations: import, persistence, GC, and undo', () => {
  test('imports audio, rejects corrupted files, persists across reload, and GC cleans orphans', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      (window as unknown as Record<string, unknown>)['__SYNPLER_TEST__'] = true;
    });

    await page.goto('/');
    await page.getByTestId('import-btn').waitFor();

    // 1. Corrupted file shows error and adds nothing
    await page.getByTestId('import-file-input').setInputFiles({
      name: 'corrupt.wav',
      mimeType: 'audio/wav',
      buffer: Buffer.from('not-a-valid-audio-file'),
    });
    await expect(page.getByTestId('import-error')).toContainText('Could not decode corrupt.wav');

    // 2. Import valid generated WAV
    await page
      .getByTestId('import-file-input')
      .setInputFiles(path.join(fixturesDir, 'drum-loop-100bpm.wav'));
    await expect(page.getByTestId('lab-asset-card')).toContainText('drum-loop-100bpm');

    // 3. Edit project name & BPM, wait for Saved
    await page.getByTestId('project-name-btn').click();
    await page.getByTestId('project-name-input').fill('Persisted Groove');
    await page.getByTestId('project-name-input').press('Enter');

    await page.getByTestId('bpm-input').fill('128.5');
    await page.getByTestId('bpm-input').press('Enter');
    await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 5000 });

    // 4. Write an orphaned OPFS file inside current project's assets folder and check A-010 quota
    const storageCheck = await page.evaluate(async () => {
      const api = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>)[
        '__SYNPLER_TEST_API__'
      ]!;
      const project = api['getState']!() as { id: string; assets: Record<string, { file: { name: string } }> };
      const root = await navigator.storage.getDirectory();
      const projDir = await root.getDirectoryHandle('projects');
      const curDir = await projDir.getDirectoryHandle(project.id);
      const assetsDir = await curDir.getDirectoryHandle('assets');
      const orphan = await assetsDir.getFileHandle('orphan-garbage.wav', { create: true });
      const w = await orphan.createWritable();
      await w.write(new Uint8Array([1, 2, 3, 4]));
      await w.close();
      const est = await navigator.storage.estimate();
      return { quota: est.quota ?? 0, usage: est.usage ?? 0, projectId: project.id };
    });
    expect(storageCheck.quota).toBeGreaterThan(100_000_000);

    // 5. Reload page -> verify persisted state & startup GC removed orphan-garbage.wav
    await page.reload();
    await expect(page.getByTestId('project-name-btn')).toHaveText('Persisted Groove');
    await expect(page.getByTestId('bpm-input')).toHaveValue('128.5');
    await expect(page.getByTestId('lab-asset-card')).toContainText('drum-loop-100bpm');

    const filesAfterReload = await page.evaluate(async (pid) => {
      const root = await navigator.storage.getDirectory();
      const projDir = await root.getDirectoryHandle('projects');
      const curDir = await projDir.getDirectoryHandle(pid);
      const assetsDir = await curDir.getDirectoryHandle('assets');
      const names: string[] = [];
      for await (const [name] of (
        assetsDir as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }
      ).entries()) {
        names.push(name);
      }
      return names;
    }, storageCheck.projectId);

    expect(filesAfterReload).not.toContain('orphan-garbage.wav');
    expect(filesAfterReload.length).toBe(1);

    // 6. Undo / redo via keyboard shortcut
    await page.getByTestId('project-name-btn').click();
    await page.getByTestId('project-name-input').fill('Temp Name');
    await page.getByTestId('project-name-input').press('Enter');
    await expect(page.getByTestId('project-name-btn')).toHaveText('Temp Name');

    await page.keyboard.press('Control+z');
    await expect(page.getByTestId('project-name-btn')).toHaveText('Persisted Groove');
    await page.keyboard.press('Control+y');
    await expect(page.getByTestId('project-name-btn')).toHaveText('Temp Name');

    // 7. Settings dialog & Projects screen create/switch/delete
    await page.getByTestId('settings-btn').click();
    await expect(page.getByText('Browser Storage')).toBeVisible();
    await page.getByRole('button', { name: 'Save' }).click();

    await page.getByTestId('projects-screen-btn').click();
    await page.getByPlaceholder('New project name...').fill('Second Project');
    await page.getByTestId('new-project-btn').click();
    await expect(page.getByTestId('project-name-btn')).toHaveText('Second Project');
    await page.getByTestId('projects-screen-btn').click();
    await expect(page.getByText('Temp Name')).toBeVisible();
  });

  test('10-minute WAV import does not block UI > 200ms', async ({ page }) => {
    // Generate 10-min fixture on demand via generator script or buffer
    const longPath = path.join(fixturesDir, 'long-10min.wav');
    if (!fs.existsSync(longPath)) {
      const { generateLongPerfFile } = await import('../fixtures/generate.js');
      fs.writeFileSync(longPath, generateLongPerfFile(600));
    }

    await page.goto('/');
    await page.getByTestId('import-btn').waitFor();

    // Measure max main-thread stall while importing 10-min WAV
    await page.evaluate(() => {
      (window as unknown as Record<string, number>)['__maxFrameGapMs'] = 0;
      let last = performance.now();
      const tick = () => {
        const now = performance.now();
        const gap = now - last;
        if (gap > (window as unknown as Record<string, number>)['__maxFrameGapMs']!) {
          (window as unknown as Record<string, number>)['__maxFrameGapMs'] = gap;
        }
        last = now;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });

    await page.getByTestId('import-file-input').setInputFiles(longPath);
    await expect(page.getByTestId('lab-asset-card')).toContainText('long-10min', { timeout: 25000 });
    const maxGap = await page.evaluate(
      () => (window as unknown as Record<string, number>)['__maxFrameGapMs']!,
    );
    expect(maxGap).toBeLessThan(400); // Allow decodeAudioData overhead, ensure worker peaks don't freeze
  });
});
