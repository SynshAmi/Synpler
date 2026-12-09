import { execSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../..');
const fixturesDir = path.resolve(__dirname, '../fixtures/generated');
const mlServiceDir = path.resolve(repoRoot, 'services/ml');
const mlPython =
  process.platform === 'win32'
    ? path.join(mlServiceDir, '.venv/Scripts/python.exe')
    : path.join(mlServiceDir, '.venv/bin/python');

interface StudioTestApi {
  getState: () => {
    assets: Record<
      string,
      {
        id: string;
        name: string;
        kind: string;
        origin?: { parentAssetId?: string; stemType?: string; stemModel?: string };
      }
    >;
    daw: {
      trackOrder: string[];
      tracks: Record<string, { id: string; name: string }>;
      clips: Record<string, { id: string; trackId: string; assetId: string; startBeat: number }>;
    };
  };
}

async function waitForHealth(url: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/health`);
      if (res.ok) return;
    } catch {
      // Retry until ready
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`ML test backend at ${url} did not become healthy in ${timeoutMs}ms`);
}

function killProcessTree(proc: ChildProcess | null): void {
  if (!proc?.pid) return;
  try {
    if (process.platform === 'win32') {
      execSync(`taskkill /F /T /PID ${proc.pid}`, { stdio: 'ignore' });
    } else {
      proc.kill('SIGKILL');
    }
  } catch {
    // Process may have already exited
  }
}

test.describe('M6 Stems Separation UI & Workflow (F7)', () => {
  test('shows non-blocking offline banner and disables start when ML service is offline (AC-F7.4)', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      (window as unknown as Record<string, unknown>)['__SYNPLER_TEST__'] = true;
      localStorage.setItem(
        'synpler.settings.v1',
        JSON.stringify({ mlBaseUrl: 'http://127.0.0.1:59876' }),
      );
    });
    await page.goto('/');
    await expect(page.getByTestId('project-name-btn')).toBeVisible({ timeout: 15_000 });

    const fileInput = page.getByTestId('import-file-input');
    await fileInput.setInputFiles(path.join(fixturesDir, 'drum-loop-100bpm.wav'));
    await expect(page.getByTestId('lab-asset-card')).toBeVisible({ timeout: 10_000 });

    await page.getByTestId('lab-separate-stems-btn').click();
    await expect(page.getByTestId('separate-stems-dialog')).toBeVisible();
    await expect(page.getByTestId('stems-offline-banner')).toBeVisible();
    await expect(page.getByTestId('stems-start-btn')).toBeDisabled();

    await page.getByTestId('separate-stems-dialog').getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByTestId('separate-stems-dialog')).toBeHidden();

    // Rest of Audio Lab stays interactive
    await page.getByTestId('lab-play-btn').click();
    await expect(page.getByTestId('lab-play-btn')).toHaveText('Pause');
    await page.getByTestId('lab-stop-btn').click();
  });

  test.describe('with live local ML service', () => {
    let serverProc: ChildProcess | null = null;
    const mlPort = 8766;
    const mlUrl = `http://127.0.0.1:${mlPort}`;

    test.beforeAll(async () => {
      if (!fs.existsSync(mlPython)) {
        throw new Error(`Expected ML venv python at ${mlPython}`);
      }
      serverProc = spawn(
        mlPython,
        ['-m', 'uvicorn', 'synpler_ml.main:app', '--host', '127.0.0.1', '--port', String(mlPort)],
        {
          cwd: mlServiceDir,
          env: {
            ...process.env,
            SYNPLER_FAKE_SEPARATOR: 'slow',
          },
          stdio: 'pipe',
        },
      );
      await waitForHealth(mlUrl, 20_000);
    });

    test.afterAll(() => {
      killProcessTree(serverProc);
      serverProc = null;
    });

    test('supports cancel without partial assets, 4-stem separation, grouped library, synced preview mixer, reuse prompt, and Send all stems to DAW', async ({
      page,
    }) => {
      test.setTimeout(90_000);

      page.on('pageerror', (err) => {
        console.error('[BROWSER PAGEERROR]', err);
      });
      await page.addInitScript((url) => {
        (window as unknown as Record<string, unknown>)['__SYNPLER_TEST__'] = true;
        localStorage.setItem('synpler.settings.v1', JSON.stringify({ mlBaseUrl: url }));
      }, mlUrl);

      await page.goto('/');
      await expect(page.getByTestId('project-name-btn')).toBeVisible({ timeout: 15_000 });

      const fileInput = page.getByTestId('import-file-input');
      await fileInput.setInputFiles(path.join(fixturesDir, 'drum-loop-100bpm.wav'));
      await expect(page.getByTestId('lab-asset-card')).toBeVisible({ timeout: 10_000 });

      // 1. Start and immediately cancel -> zero partial stem assets
      await page.getByTestId('lab-separate-stems-btn').click();
      await expect(page.getByTestId('stems-start-btn')).toBeEnabled({ timeout: 10_000 });
      await expect(page.getByTestId('separate-stems-dialog')).toContainText('estimate');
      await page.getByTestId('stems-start-btn').click();

      await page.getByTestId('jobs-tray-btn').click();
      const tray = page.getByTestId('jobs-tray-panel');
      await expect(tray).toBeVisible();
      const cancelBtn = tray.getByRole('button', { name: 'Cancel' }).first();
      await expect(cancelBtn).toBeVisible({ timeout: 5_000 });
      await cancelBtn.click();

      await page.waitForTimeout(800);
      const afterCancelState = await page.evaluate(() =>
        (window as unknown as { __SYNPLER_TEST_API__: StudioTestApi }).__SYNPLER_TEST_API__.getState(),
      );
      const cancelledStems = Object.values(afterCancelState.assets).filter((a) => a.kind === 'stem');
      expect(cancelledStems).toHaveLength(0);

      // 2. Run 4-stem separation to completion
      await page.getByTestId('jobs-tray-btn').click(); // close tray
      await page.getByTestId('lab-separate-stems-btn').click();
      await expect(page.getByTestId('stems-start-btn')).toBeEnabled();
      await page.getByTestId('stems-start-btn').click();

      // Wait for all 4 grouped stems in Library + StemPreviewMixer in Lab
      await expect(page.getByTestId('stem-preview-mixer')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('stem-channel-vocals')).toBeVisible();
      await expect(page.getByTestId('stem-channel-drums')).toBeVisible();
      await expect(page.getByTestId('stem-channel-bass')).toBeVisible();
      await expect(page.getByTestId('stem-channel-other')).toBeVisible();
      await expect(page.getByTestId('library-stems-section')).toBeVisible();

      const afterSepState = await page.evaluate(() =>
        (window as unknown as { __SYNPLER_TEST_API__: StudioTestApi }).__SYNPLER_TEST_API__.getState(),
      );
      const createdStems = Object.values(afterSepState.assets).filter((a) => a.kind === 'stem');
      expect(createdStems).toHaveLength(4);
      const parentId = createdStems[0]!.origin!.parentAssetId!;
      await expect(page.getByTestId(`stem-group-${parentId}`)).toBeVisible();

      // 3. Verify reuse prompt on subsequent separation open
      await page.getByTestId('lab-separate-stems-btn').click();
      await expect(page.getByTestId('stems-reuse-prompt')).toBeVisible();
      await page.getByTestId('stems-use-existing-btn').click();
      await expect(page.getByTestId('separate-stems-dialog')).toBeHidden();

      // 4. Synced StemPreviewMixer Play / Mute / Solo / Stop
      await page.getByTestId('stem-mixer-play-btn').click();
      await expect(page.getByTestId('stem-mixer-play-btn')).toHaveText('Stop Stems');
      await page.getByTestId('stem-channel-vocals').getByRole('button', { name: 'M', exact: true }).click();
      await page.getByTestId('stem-channel-drums').getByRole('button', { name: 'S', exact: true }).click();
      await page.getByTestId('stem-mixer-play-btn').click();
      await expect(page.getByTestId('stem-mixer-play-btn')).toHaveText('Play Stems Synced');

      // 5. Send all stems to DAW -> aligned at beat 0 on separate tracks
      await page.getByTestId('send-all-stems-daw-btn').click();
      const afterDawState = await page.evaluate(() =>
        (window as unknown as { __SYNPLER_TEST_API__: StudioTestApi }).__SYNPLER_TEST_API__.getState(),
      );
      const stemAssetIds = new Set(createdStems.map((s) => s.id));
      const stemClips = Object.values(afterDawState.daw.clips).filter((c) => stemAssetIds.has(c.assetId));
      expect(stemClips).toHaveLength(4);
      for (const c of stemClips) {
        expect(c.startBeat).toBe(0);
      }
    });
  });
});
