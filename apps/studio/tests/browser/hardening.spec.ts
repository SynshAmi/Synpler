import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import lamejs from '@breezystack/lamejs';
import { zipSync } from 'fflate';
import { expect, test } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(__dirname, '../fixtures/generated');

interface HardeningTestApi {
  getState: () => {
    id: string;
    name: string;
    bpm: number;
    assets: Record<string, { id: string; name: string; kind: string; durationSec: number }>;
    sequencer: {
      activeSequenceId?: string;
      sequences: Record<string, { rows: Array<{ steps: (0 | 1 | 2)[] }> }>;
    };
    midi: {
      activeClipId?: string;
      clips: Record<string, { notes: Array<{ pitch: number }> }>;
    };
    daw: {
      trackOrder: string[];
      clips: Record<string, { id: string }>;
    };
  };
  getBufferCacheStats: () => { totalBytes: number; entryCount: number; budgetBytes: number };
  getDecodedAssetSamples: (id: string) => Promise<{ sampleRate: number; left: number[] }>;
  renderDawOffline: (
    fromBeat: number,
    untilBeat: number,
    tailSec?: number,
  ) => Promise<{ left: number[]; right: number[]; sampleRate: number }>;
}

function encodeValidMp3(durationSec = 0.5, sampleRate = 44100): Buffer {
  const n = Math.floor(durationSec * sampleRate);
  const left = new Int16Array(n);
  const right = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const v = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 16000);
    left[i] = v;
    right[i] = v;
  }
  const encoder = new lamejs.Mp3Encoder(2, sampleRate, 128);
  const chunks: Uint8Array[] = [];
  const block = 1152;
  for (let i = 0; i < n; i += block) {
    const mp3buf = encoder.encodeBuffer(
      left.subarray(i, i + block),
      right.subarray(i, i + block),
    );
    if (mp3buf.length > 0) chunks.push(new Uint8Array(mp3buf));
  }
  const flush = encoder.flush();
  if (flush.length > 0) chunks.push(new Uint8Array(flush));
  return Buffer.concat(chunks);
}

function crc8(data: Uint8Array): number {
  let crc = 0;
  for (const b of data) {
    crc ^= b;
    for (let i = 0; i < 8; i++) {
      crc = (crc & 0x80) !== 0 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
    }
  }
  return crc;
}

function crc16(data: Uint8Array): number {
  let crc = 0;
  for (const b of data) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x8005) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

/**
 * Minimal RFC 9639 lossless VERBATIM FLAC file (mono 44.1kHz 16-bit) for native browser decodeAudioData verification.
 */
function encodeVerbatimFlac(durationSec = 0.25, sampleRate = 44100): Buffer {
  const blockSize = 4096;
  const totalSamples = blockSize * Math.max(1, Math.round((durationSec * sampleRate) / blockSize));
  const samples = new Int16Array(totalSamples);
  for (let i = 0; i < totalSamples; i++) {
    samples[i] = Math.round(Math.sin((2 * Math.PI * 330 * i) / sampleRate) * 16000);
  }

  const parts: Buffer[] = [];
  parts.push(Buffer.from('fLaC', 'ascii'));

  // STREAMINFO block (last metadata block flag 0x80 | type 0, length 34)
  const streamInfo = Buffer.alloc(4 + 34);
  streamInfo[0] = 0x80; // last=1, type=0 (STREAMINFO)
  streamInfo[1] = 0;
  streamInfo[2] = 0;
  streamInfo[3] = 34;
  streamInfo.writeUInt16BE(blockSize, 4); // min blocksize
  streamInfo.writeUInt16BE(blockSize, 6); // max blocksize
  // 20-bit sampleRate (44100), 3-bit (ch-1=0), 5-bit (bps-1=15), 36-bit totalSamples
  const metaVal =
    (BigInt(sampleRate) << 44n) | (0n << 41n) | (15n << 36n) | BigInt(totalSamples);
  const metaBuf = Buffer.alloc(8);
  metaBuf.writeBigUInt64BE(metaVal, 0);
  metaBuf.copy(streamInfo, 14);
  parts.push(streamInfo);

  const numFrames = totalSamples / blockSize;
  for (let f = 0; f < numFrames; f++) {
    // Fixed-blocksize frame header:
    // sync 0xFFF8 (fixed blocksize), 0b1010 (blocksize=4096) | 0b1001 (sr=44.1kHz),
    // 0b0000 (1ch mono) | 0b100 (16-bit) | 0b0 => 0x08
    const hdr: number[] = [0xff, 0xf8, 0xa9, 0x08];
    // UTF-8 encoded frame number f (valid up to 127 frames cleanly as 1 byte)
    hdr.push(f & 0x7f);
    const hdrBytes = Uint8Array.from(hdr);
    const hdrCrc = crc8(hdrBytes);

    const frameParts: Buffer[] = [];
    frameParts.push(Buffer.from(hdrBytes));
    frameParts.push(Buffer.from([hdrCrc]));
    // Subframe header: 0 (pad) | 000001 (VERBATIM) | 0 (no wasted bits) = 0x02
    frameParts.push(Buffer.from([0x02]));
    const pcmBytes = Buffer.alloc(blockSize * 2);
    for (let i = 0; i < blockSize; i++) {
      pcmBytes.writeInt16BE(samples[f * blockSize + i]!, i * 2);
    }
    frameParts.push(pcmBytes);

    const body = Buffer.concat(frameParts);
    const footer = Buffer.alloc(2);
    footer.writeUInt16BE(crc16(body), 0);
    parts.push(body, footer);
  }

  return Buffer.concat(parts);
}

test.describe('M9 Hardening, Project ZIP, Multi-format Import & Memory Budget', () => {
  let tmpMp3 = '';
  let tmpFlac = '';
  let tmpBadZip = '';
  let tmpFutureZip = '';

  test.beforeAll(() => {
    const dir = os.tmpdir();
    tmpMp3 = path.join(dir, 'synpler-test-import.mp3');
    tmpFlac = path.join(dir, 'synpler-test-import.flac');
    tmpBadZip = path.join(dir, 'synpler-corrupt.zip');
    tmpFutureZip = path.join(dir, 'synpler-future-schema.zip');

    fs.writeFileSync(tmpMp3, encodeValidMp3(0.5));
    fs.writeFileSync(tmpFlac, encodeVerbatimFlac(0.25));
    fs.writeFileSync(tmpBadZip, Buffer.from('not-a-zip-archive-12345'));

    const futureJson = Buffer.from(JSON.stringify({ schemaVersion: 999, id: 'future', name: 'Future' }));
    fs.writeFileSync(tmpFutureZip, Buffer.from(zipSync({ 'project.json': futureJson })));
  });

  test.afterAll(() => {
    for (const f of [tmpMp3, tmpFlac, tmpBadZip, tmpFutureZip]) {
      try {
        if (f && fs.existsSync(f)) fs.unlinkSync(f);
      } catch {
        // Ignore
      }
    }
  });

  test.beforeEach(async ({ page }) => {
    page.on('pageerror', (err) => console.error('[BROWSER PAGEERROR]', err));
    await page.addInitScript(() => {
      (window as unknown as Record<string, unknown>)['__SYNPLER_TEST__'] = true;
    });
    await page.goto('/');
    await expect(page.getByTestId('project-name-btn')).toBeVisible({ timeout: 15_000 });
  });

  test('exports and re-imports full Project ZIP and rejects corrupt / newer-schema ZIPs cleanly (AC-F15.1, AC-F15.3)', async ({
    page,
  }) => {
    test.setTimeout(60_000);

    await page
      .getByTestId('import-file-input')
      .setInputFiles(path.join(fixturesDir, 'drum-loop-100bpm.wav'));
    await expect(page.getByTestId('lab-asset-card')).toBeVisible({ timeout: 10_000 });

    await page.getByTestId('bpm-input').fill('134');
    await page.getByTestId('bpm-input').press('Enter');

    await page.getByRole('tab', { name: 'Sequencer' }).click();
    await page.getByTestId('seq-step-0-0').click();

    await page.getByRole('tab', { name: 'MIDI' }).click();
    await page.getByTestId('midi-new-clip-btn').click();
    await page.getByTestId('piano-roll-grid').click({ position: { x: 16, y: 12 } });

    const origState = await page.evaluate(() =>
      (window as unknown as { __SYNPLER_TEST_API__: HardeningTestApi }).__SYNPLER_TEST_API__.getState(),
    );

    // Export project ZIP
    await page.getByTestId('projects-screen-btn').click();
    const dlPromise = page.waitForEvent('download');
    await page.getByTestId(`export-project-zip-btn-${origState.id}`).click();
    const zipDl = await dlPromise;
    expect(zipDl.suggestedFilename()).toContain('.zip');
    const exportedZipPath = (await zipDl.path())!;

    // Reject corrupt ZIP & newer-schema ZIP clearly (AC-F15.3)
    await page.getByTestId('import-project-zip-input').setInputFiles(tmpBadZip);
    await expect(page.getByTestId('projects-zip-error')).toContainText('ZIP');

    await page.getByTestId('import-project-zip-input').setInputFiles(tmpFutureZip);
    await expect(page.getByTestId('projects-zip-error')).toContainText('newer');

    // Create a clean blank project so we verify import creates a distinct workspace & switches into it
    await page.getByTestId('new-project-btn').click();
    await expect
      .poll(() =>
        page.evaluate(() =>
          (window as unknown as { __SYNPLER_TEST_API__: HardeningTestApi }).__SYNPLER_TEST_API__.getState()
            .id,
        ),
      )
      .not.toBe(origState.id);
    const blankId = await page.evaluate(() =>
      (window as unknown as { __SYNPLER_TEST_API__: HardeningTestApi }).__SYNPLER_TEST_API__.getState().id,
    );

    await page.getByTestId('projects-screen-btn').click();
    await page.getByTestId('import-project-zip-input').setInputFiles(exportedZipPath);
    await expect
      .poll(
        () =>
          page.evaluate(() =>
            (window as unknown as { __SYNPLER_TEST_API__: HardeningTestApi }).__SYNPLER_TEST_API__.getState()
              .id,
          ),
        { timeout: 15_000 },
      )
      .not.toBe(blankId);

    const importedState = await page.evaluate(() =>
      (window as unknown as { __SYNPLER_TEST_API__: HardeningTestApi }).__SYNPLER_TEST_API__.getState(),
    );
    expect(importedState.id).not.toBe(origState.id);
    expect(importedState.bpm).toBe(134);
    expect(Object.keys(importedState.assets)).toHaveLength(1);
    const seq = importedState.sequencer.sequences[importedState.sequencer.activeSequenceId!]!;
    expect(seq.rows[0]!.steps[0]).toBe(1);
    const clip = importedState.midi.clips[importedState.midi.activeClipId!]!;
    expect(clip.notes).toHaveLength(1);

    // Verify imported OPFS audio asset decodes cleanly
    const assetId = Object.keys(importedState.assets)[0]!;
    const decoded = await page.evaluate(
      (id) =>
        (
          window as unknown as { __SYNPLER_TEST_API__: HardeningTestApi }
        ).__SYNPLER_TEST_API__.getDecodedAssetSamples(id),
      assetId,
    );
    expect(decoded.left.length).toBeGreaterThan(10_000);
  });

  test('imports WAV, MP3, and FLAC files cleanly (AC-F3.1)', async ({ page }) => {
    await page
      .getByTestId('import-file-input')
      .setInputFiles([
        path.join(fixturesDir, 'sine-440hz-4s.wav'),
        tmpMp3,
        tmpFlac,
      ]);

    await expect
      .poll(
        () =>
          page.evaluate(() =>
            Object.keys(
              (window as unknown as { __SYNPLER_TEST_API__: HardeningTestApi }).__SYNPLER_TEST_API__.getState()
                .assets,
            ).length,
          ),
        { timeout: 15_000 },
      )
      .toBe(3);

    const names = await page.evaluate(() =>
      Object.values(
        (window as unknown as { __SYNPLER_TEST_API__: HardeningTestApi }).__SYNPLER_TEST_API__.getState()
          .assets,
      ).map((a) => a.name),
    );
    expect(names).toContain('sine-440hz-4s');
    expect(names).toContain('synpler-test-import');
  });

  test('enforces decoded-buffer LRU budget across heavy 10-min source + 16-track DAW render (A-011)', async ({
    page,
  }) => {
    test.setTimeout(90_000);

    // Import 10-min file (230.4 MB decoded float) and short loop
    await page
      .getByTestId('import-file-input')
      .setInputFiles([
        path.join(fixturesDir, 'long-10min.wav'),
        path.join(fixturesDir, 'drum-loop-100bpm.wav'),
      ]);

    await expect
      .poll(
        () =>
          page.evaluate(() =>
            Object.keys(
              (window as unknown as { __SYNPLER_TEST_API__: HardeningTestApi }).__SYNPLER_TEST_API__.getState()
                .assets,
            ).length,
          ),
        { timeout: 30_000 },
      )
      .toBe(2);

    // Configure 64 MB budget floor so decoding the 230 MB buffer exercises eviction while pinning stays safe,
    // plus build 16 DAW tracks with clips and render 1 bar offline cleanly.
    const result = await page.evaluate(async () => {
      localStorage.setItem(
        'synpler.settings.v1',
        JSON.stringify({ decodedBufferBudgetMb: 64 }),
      );
      const api = (window as unknown as { __SYNPLER_TEST_API__: HardeningTestApi }).__SYNPLER_TEST_API__;
      const state = api.getState();
      const assets = Object.values(state.assets);
      const longAsset = assets.find((a) => a.durationSec > 500)!;
      const shortAsset = assets.find((a) => a.durationSec < 10)!;

      // Decode long asset & short asset
      await api.getDecodedAssetSamples(longAsset.id);
      await api.getDecodedAssetSamples(shortAsset.id);
      const cacheStatsAfterLong = api.getBufferCacheStats();
      return { cacheStatsAfterLong, longDur: longAsset.durationSec };
    });

    expect(result.longDur).toBeGreaterThan(590);
    // Re-query shortAsset so shortAsset is most-recent and longAsset (230 MB) exceeds the 64 MB budget cleanly
    const afterStats = await page.evaluate(async () => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: HardeningTestApi }).__SYNPLER_TEST_API__;
      const shortAsset = Object.values(api.getState().assets).find((a) => a.durationSec < 10)!;
      await api.getDecodedAssetSamples(shortAsset.id);
      return api.getBufferCacheStats();
    });
    expect(afterStats.totalBytes).toBeLessThanOrEqual(afterStats.budgetBytes);

    // Build 16 tracks on DAW using UI + offline render check
    await page.getByRole('tab', { name: 'DAW' }).click();
    for (let i = 0; i < 15; i++) {
      await page.getByTestId('daw-add-track-btn').click();
    }
    const trackCount = await page.evaluate(() =>
      (window as unknown as { __SYNPLER_TEST_API__: HardeningTestApi }).__SYNPLER_TEST_API__.getState()
        .daw.trackOrder.length,
    );
    expect(trackCount).toBe(16);

    const rendered = await page.evaluate(() =>
      (window as unknown as { __SYNPLER_TEST_API__: HardeningTestApi }).__SYNPLER_TEST_API__.renderDawOffline(
        0,
        4,
        0,
      ),
    );
    expect(rendered.left.length).toBeGreaterThan(48000);
  });

  test('preserves duplicate-named crops in ZIP and enforces UI guards (MIDI Hz, Sequencer slice picker, Sampler update visibility, empty DAW resample)', async ({
    page,
  }) => {
    test.setTimeout(60_000);

    await page
      .getByTestId('import-file-input')
      .setInputFiles(path.join(fixturesDir, 'drum-loop-100bpm.wav'));
    await expect(page.getByTestId('lab-asset-card')).toBeVisible({ timeout: 10_000 });

    // Create two crops of different durations (both produce the same `file.name`: `drum-loop-100bpm-crop.wav`)
    await page.getByTestId('lab-region-start-input').fill('0');
    await page.getByTestId('lab-region-end-input').fill('0.5');
    await page.getByTestId('lab-crop-asset-btn').click();
    await expect(page.getByText('Renders')).toHaveCount(0);
    await expect(page.getByText('Audio (2)')).toBeVisible({ timeout: 10_000 });

    await page.getByTestId('lab-region-start-input').fill('0');
    await page.getByTestId('lab-region-end-input').fill('1.5');
    await page.getByTestId('lab-crop-asset-btn').click();
    await expect(page.getByText('Audio (3)')).toBeVisible({ timeout: 10_000 });

    // MIDI dialog Hz range validation
    await page.getByTestId('lab-extract-midi-btn').click();
    await page.getByText('Advanced options (Basic Pitch defaults)').click();
    await page.getByPlaceholder('auto').nth(0).fill('500');
    await page.getByPlaceholder('auto').nth(1).fill('200');
    await expect(page.getByTestId('midi-hz-error')).toBeVisible();
    await expect(page.getByTestId('midi-continue-btn')).toBeDisabled();
    await page.getByRole('button', { name: 'Cancel' }).click();

    // Sampler: Update in DAW hidden before Send to DAW; slice asset available to Sequencer
    await page.getByRole('tab', { name: 'Sampler' }).click();
    await expect(page.getByTestId('sampler-update-daw-btn')).toHaveCount(0);
    const origId = await page.evaluate(() => {
      const assets = Object.values(
        (window as unknown as { __SYNPLER_TEST_API__: HardeningTestApi }).__SYNPLER_TEST_API__.getState()
          .assets,
      );
      return assets.find((a) => a.kind === 'import')!.id;
    });
    await page.getByTestId('sampler-source-select').selectOption(origId);
    await page.getByTestId('sampler-equal-count').selectOption('4');
    await page.getByTestId('sampler-chop-btn').click();

    // Sequencer: pick Sampler slice directly from row Asset/Slice dropdown
    await page.getByRole('tab', { name: 'Sequencer' }).click();
    await page.getByTestId('seq-row-kind-0').selectOption('asset');
    const sliceOptVal = await page
      .locator('[data-testid="seq-row-asset-0"] optgroup[label="Sampler Slices"] option')
      .first()
      .getAttribute('value');
    expect(sliceOptVal).toMatch(/^slice:/);
    await page.getByTestId('seq-row-asset-0').selectOption(sliceOptVal!);
    await expect(page.getByRole('button', { name: /· Full$/ })).toBeVisible();

    // DAW: Resample Track on empty track shows notice
    await page.getByRole('tab', { name: 'DAW' }).click();
    await page.getByTestId('daw-resample-track-btn').click();
    await expect(page.getByTestId('daw-resample-notice')).toBeVisible();

    // Project ZIP round-trip preserves both duplicate-named crops cleanly without colliding
    const origIdProj = await page.evaluate(() =>
      (window as unknown as { __SYNPLER_TEST_API__: HardeningTestApi }).__SYNPLER_TEST_API__.getState().id,
    );
    await page.getByTestId('projects-screen-btn').click();
    const dlPromise = page.waitForEvent('download');
    await page.getByTestId(`export-project-zip-btn-${origIdProj}`).click();
    const zipDl = await dlPromise;
    const exportedZipPath = (await zipDl.path())!;

    await page.getByTestId('new-project-btn').click();
    await page.getByTestId('projects-screen-btn').click();
    await page.getByTestId('import-project-zip-input').setInputFiles(exportedZipPath);
    await expect
      .poll(
        () =>
          page.evaluate(() =>
            Object.values(
              (window as unknown as { __SYNPLER_TEST_API__: HardeningTestApi }).__SYNPLER_TEST_API__.getState()
                .assets,
            ).length,
          ),
        { timeout: 15_000 },
      )
      .toBe(3);

    const cropSamples = await page.evaluate(async () => {
      const api = (window as unknown as { __SYNPLER_TEST_API__: HardeningTestApi }).__SYNPLER_TEST_API__;
      const crops = Object.values(api.getState().assets).filter((a) => a.kind === 'crop');
      const lens = [];
      for (const c of crops) {
        const dec = await api.getDecodedAssetSamples(c.id);
        lens.push(Math.round((dec.left.length / dec.sampleRate) * 10) / 10);
      }
      return lens.sort((a, b) => a - b);
    });
    expect(cropSamples).toEqual([0.5, 1.5]);
  });
});
