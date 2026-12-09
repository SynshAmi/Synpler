import { expect, test } from '@playwright/test';

interface TestCaptureApi {
  getState: () => {
    assets: Record<
      string,
      {
        id: string;
        name: string;
        kind: string;
        inbox: boolean;
        durationSec: number;
        sampleRate: number;
        channels: number;
        origin?: { capture?: { silent: boolean; title: string } };
      }
    >;
  };
  startSyntheticCapture: (opts: {
    mode: 'record' | 'listen';
    freqHz?: number;
    amplitude?: number;
    title?: string;
    url?: string;
    maxDurationSec?: number;
  }) => Promise<void>;
  setSyntheticCaptureAmplitude: (amp: number) => void;
  stopSyntheticSourceTrack: () => void;
  recordWhileListening: () => Promise<void>;
  saveListenSnapshot: () => Promise<string | null>;
  stopSyntheticCapture: () => Promise<string | null>;
  stopSyntheticListening: () => Promise<void>;
  seedPendingCaptureRecovery: (durationSec?: number, title?: string) => Promise<void>;
  getDecodedAssetSamples: (id: string) => Promise<{ sampleRate: number; left: number[] }>;
}

test.describe('M3 Capture, Listen Mode, Silence & Recovery (F1, F2, F4 inbox)', () => {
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

  test('synthetic capture records to Captures inbox, auto-saves on track close, and supports inbox actions', async ({
    page,
  }) => {
    // 1. Record 1.2 s of 440Hz synthetic MediaStream
    await page.evaluate(async () => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: TestCaptureApi })
        .__SYNPLER_TEST_API__;
      await api.startSyntheticCapture({
        mode: 'record',
        freqHz: 440,
        amplitude: 0.4,
        title: 'Synth Track A',
      });
    });

    await expect(page.getByTestId('capturing-badge')).toContainText('Synth Track A');
    await page.waitForTimeout(1200);

    const savedId = await page.evaluate(async () => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: TestCaptureApi })
        .__SYNPLER_TEST_API__;
      return api.stopSyntheticCapture();
    });
    expect(savedId).toBeTruthy();

    await expect(page.getByText('Captures inbox (1)')).toBeVisible();

    const assetCheck = await page.evaluate(async (id: string) => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: TestCaptureApi })
        .__SYNPLER_TEST_API__;
      const a = api.getState().assets[id]!;
      const decoded = await api.getDecodedAssetSamples(id);
      const maxAbs = decoded.left.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
      return { asset: a, maxAbs };
    }, savedId!);

    expect(assetCheck.asset.kind).toBe('capture');
    expect(assetCheck.asset.inbox).toBe(true);
    expect(assetCheck.asset.sampleRate).toBe(48000);
    expect(assetCheck.asset.channels).toBe(2);
    expect(assetCheck.asset.durationSec).toBeGreaterThan(0.8);
    expect(assetCheck.asset.origin?.capture?.silent).toBe(false);
    expect(assetCheck.maxAbs).toBeGreaterThan(0.1);

    // Keep moves capture from Captures inbox to Audio
    await page.getByRole('button', { name: 'Keep' }).click();
    await expect(page.getByText('Audio (1)')).toBeVisible();

    // 2. Closing source track mid-capture saves what was captured (AC-F1.4)
    await page.evaluate(async () => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: TestCaptureApi })
        .__SYNPLER_TEST_API__;
      await api.startSyntheticCapture({
        mode: 'record',
        freqHz: 330,
        amplitude: 0.35,
        title: 'Closed Tab',
      });
    });
    await page.waitForTimeout(800);
    await page.evaluate(() => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: TestCaptureApi })
        .__SYNPLER_TEST_API__;
      api.stopSyntheticSourceTrack();
    });

    await expect(page.getByText('Captures inbox (1)')).toBeVisible({ timeout: 5_000 });
    await expect(page.getByTestId('capturing-badge')).toHaveCount(0);

    // Open now moves to Audio AND opens in Lab
    await page.getByRole('button', { name: 'Open now' }).click();
    await expect(page.getByTestId('lab-asset-card')).toContainText('Closed Tab');
    await expect(page.getByText('Audio (2)')).toBeVisible();
  });

  test('detects silence within 4 s, clears on signal, and saves silent flag cleanly', async ({
    page,
  }) => {
    await page.evaluate(async () => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: TestCaptureApi })
        .__SYNPLER_TEST_API__;
      await api.startSyntheticCapture({
        mode: 'record',
        amplitude: 0,
        title: 'Silent Tab',
      });
    });

    // AC-F1.5 Silent warning triggers within 4 s
    await expect(page.getByTestId('capture-silent-warning')).toBeVisible({ timeout: 4_500 });

    // Signal returns -> warning clears
    await page.evaluate(() => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: TestCaptureApi })
        .__SYNPLER_TEST_API__;
      api.setSyntheticCaptureAmplitude(0.3);
    });
    await expect(page.getByTestId('capture-silent-warning')).toHaveCount(0, { timeout: 2_000 });

    await page.evaluate(async () => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: TestCaptureApi })
        .__SYNPLER_TEST_API__;
      await api.stopSyntheticCapture();
    });

    // Pure silent capture produces Silent badge in inbox
    await page.evaluate(async () => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: TestCaptureApi })
        .__SYNPLER_TEST_API__;
      await api.startSyntheticCapture({
        mode: 'record',
        amplitude: 0,
        title: 'Muted Tab',
        maxDurationSec: 1.0,
      });
    });

    // Auto-stop at configured maxDurationSec shows notice & saves
    await expect(page.getByTestId('capture-notice')).toBeVisible({ timeout: 5_000 });
    await expect(page.getByText('capture · New · Silent')).toBeVisible({ timeout: 5_000 });

    // Discard removes capture from inbox
    await page.getByRole('button', { name: 'Discard' }).first().click();
    await expect(page.getByText('capture · New · Silent')).toHaveCount(0);
  });

  test('Listen Mode saves independent snapshots and runs alongside normal recording (F2)', async ({
    page,
  }) => {
    await page.evaluate(async () => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: TestCaptureApi })
        .__SYNPLER_TEST_API__;
      await api.startSyntheticCapture({
        mode: 'listen',
        freqHz: 523.25,
        amplitude: 0.3,
        title: 'Live Radio',
      });
    });

    await expect(page.getByTestId('listening-badge')).toBeVisible();
    await page.waitForTimeout(900);

    // Save twice in a row -> two independent assets, listening continues (AC-F2.2)
    await page.getByTestId('capture-save-30s-btn').click();
    await page.waitForTimeout(300);
    await page.getByTestId('capture-save-30s-btn').click();

    await expect(page.getByText('Captures inbox (2)')).toBeVisible({ timeout: 5_000 });
    await expect(page.getByTestId('listening-badge')).toBeVisible();

    // Pressing Record while listening starts normal recording on same stream (F2.3)
    await page.getByTestId('capture-record-btn').click();
    await expect(page.getByTestId('capturing-badge')).toBeVisible();
    await expect(page.getByTestId('listening-badge')).toBeVisible();

    await page.waitForTimeout(500);
    await page.getByTestId('capture-stop-record-btn').click();
    await expect(page.getByText('Captures inbox (3)')).toBeVisible({ timeout: 5_000 });
    await expect(page.getByTestId('listening-badge')).toBeVisible();

    await page.getByTestId('capture-stop-listen-btn').click();
    await expect(page.getByTestId('listening-badge')).toHaveCount(0);
  });

  test('Crash recovery restores unsaved capture across reload (AC-F1.6)', async ({ page }) => {
    await page.evaluate(async () => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: TestCaptureApi })
        .__SYNPLER_TEST_API__;
      await api.seedPendingCaptureRecovery(1.5, 'Crashed Tab');
    });

    await page.reload();
    await expect(page.getByTestId('project-name-btn')).toBeVisible({ timeout: 15_000 });

    const banner = page.getByTestId('capture-recovery-recover-test-session');
    await expect(banner).toBeVisible({ timeout: 10_000 });
    await expect(banner).toContainText('Crashed Tab');

    await page.getByTestId('capture-recover-btn-recover-test-session').click();
    await expect(page.getByText('Captures inbox (1)')).toBeVisible({ timeout: 8_000 });
    await expect(banner).toHaveCount(0);

    const recovered = await page.evaluate(() => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: TestCaptureApi })
        .__SYNPLER_TEST_API__;
      return Object.values(api.getState().assets)[0]!;
    });
    expect(recovered.durationSec).toBeCloseTo(1.5, 1);
    expect(recovered.kind).toBe('capture');
    expect(recovered.inbox).toBe(true);
  });
});
