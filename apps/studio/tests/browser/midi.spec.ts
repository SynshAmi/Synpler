import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import toneMidi from '@tonejs/midi';
import { expect, test } from '@playwright/test';

const { Midi } = toneMidi;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(__dirname, '../fixtures/generated');

interface MidiTestApi {
  getState: () => {
    id: string;
    bpm: number;
    assets: Record<
      string,
      {
        id: string;
        name: string;
        kind: string;
        durationSec: number;
      }
    >;
    midi: {
      activeClipId?: string;
      clips: Record<
        string,
        {
          id: string;
          name: string;
          lengthBars: number;
          instrument: 'piano' | 'synth';
          gainDb: number;
          experimental: boolean;
          notes: Array<{
            id: string;
            pitch: number;
            startBeat: number;
            durationBeats: number;
            velocity: number;
          }>;
        }
      >;
    };
    daw: {
      clips: Record<string, { id: string; assetId: string; startBeat: number; loopLengthBeats?: number }>;
    };
  };
  renderMidiClipOffline: (
    clipId?: string,
    seamlessSecondPass?: boolean,
  ) => Promise<{ sampleRate: number; left: number[]; right: number[] }>;
  playMidiLive: () => Promise<void>;
  stopMidiLive: () => void;
  stopTap: () => Promise<{ left: number[]; right: number[]; sampleRate: number }>;
}

function buildMonoSineWav(durationSec: number, sampleRate = 22050): Buffer {
  const numSamples = Math.floor(durationSec * sampleRate);
  const dataBytes = numSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < numSamples; i++) {
    const val = Math.sin((2 * Math.PI * 220 * i) / sampleRate) * 0.4;
    buf.writeInt16LE(Math.round(val * 32767), 44 + i * 2);
  }
  return buf;
}

function rmsWindow(samples: number[], start: number, end: number): number {
  let sum = 0;
  const len = Math.max(1, end - start);
  for (let i = start; i < end && i < samples.length; i++) {
    const v = samples[i]!;
    sum += v * v;
  }
  return Math.sqrt(sum / len);
}

test.describe('M8 MIDI Extraction, Piano Roll, Playback & Export (F8, F9)', () => {
  let tempStemPath = '';

  test.beforeAll(() => {
    tempStemPath = path.join(os.tmpdir(), 'synpler-test-3min-stem.wav');
    fs.writeFileSync(tempStemPath, buildMonoSineWav(180));
  });

  test.afterAll(() => {
    try {
      if (tempStemPath && fs.existsSync(tempStemPath)) fs.unlinkSync(tempStemPath);
    } catch {
      // Ignore cleanup error
    }
  });

  test.beforeEach(async ({ page }) => {
    page.on('pageerror', (err) => console.error('[BROWSER PAGEERROR]', err));
    page.on('console', (msg) => {
      if (msg.type() === 'error') console.error('[BROWSER CONSOLE ERR]', msg.text());
    });
    await page.addInitScript(() => {
      (window as unknown as Record<string, unknown>)['__SYNPLER_TEST__'] = true;
    });
    await page.goto('/');
    await expect(page.getByTestId('project-name-btn')).toBeVisible({ timeout: 15_000 });
  });

  test('extracts melody-sine with exact pitches & <=30ms onsets (AC-F8.1, AC-F8.3) and 3-min stem non-blocking (AC-F8.2)', async ({
    page,
  }) => {
    test.setTimeout(90_000);

    const expectedJson = JSON.parse(
      fs.readFileSync(path.join(fixturesDir, 'melody-sine.json'), 'utf8'),
    ) as { notes: Array<{ midi: number; startSec: number }> };

    // 1. Import melody-sine.wav & verify Full-mix warning + accurate extraction
    await page
      .getByTestId('import-file-input')
      .setInputFiles(path.join(fixturesDir, 'melody-sine.wav'));
    await expect(page.getByTestId('lab-asset-card')).toBeVisible({ timeout: 10_000 });

    await page.getByTestId('lab-extract-midi-btn').click();
    await expect(page.getByTestId('midi-fullmix-warning')).toBeVisible();
    await page.getByTestId('midi-continue-btn').click();

    await expect(page.getByTestId('midi-view')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('midi-experimental-badge')).toBeVisible({ timeout: 30_000 });

    const extractedState = await page.evaluate(() =>
      (window as unknown as { __SYNPLER_TEST_API__: MidiTestApi }).__SYNPLER_TEST_API__.getState(),
    );
    const clip = extractedState.midi.clips[extractedState.midi.activeClipId!]!;
    expect(clip.notes.map((n) => n.pitch)).toEqual(expectedJson.notes.map((n) => n.midi));

    for (let i = 0; i < expectedJson.notes.length; i++) {
      const startSec = (clip.notes[i]!.startBeat * 60) / extractedState.bpm;
      expect(Math.abs(startSec - expectedJson.notes[i]!.startSec) * 1000).toBeLessThanOrEqual(30);
    }

    // 2. Import 3-min audio & confirm non-blocking transcription in worker completes <= 60s (AC-F8.2)
    await page.getByTestId('import-file-input').setInputFiles(tempStemPath);
    await expect
      .poll(
        () =>
          page.evaluate(() =>
            Object.values(
              (window as unknown as { __SYNPLER_TEST_API__: MidiTestApi }).__SYNPLER_TEST_API__.getState()
                .assets,
            ).some((a) => a.durationSec > 175),
          ),
        { timeout: 15_000 },
      )
      .toBe(true);

    // Select 3-min asset in Lab and extract MIDI
    const threeMinId = await page.evaluate(() => {
      const assets = Object.values(
        (window as unknown as { __SYNPLER_TEST_API__: MidiTestApi }).__SYNPLER_TEST_API__.getState()
          .assets,
      );
      return assets.find((a) => a.durationSec > 175)!.id;
    });
    await page.getByTestId(`asset-item-${threeMinId}`).getByRole('button').first().click();
    const t0 = Date.now();
    await page.getByTestId('lab-extract-midi-btn').click();
    await page.getByTestId('midi-continue-btn').click();

    // While worker runs in background, main-thread UI remains interactive (e.g. Library search)
    const searchBox = page.getByPlaceholder('Search library...');
    await searchBox.fill('3min');
    await expect(searchBox).toHaveValue('3min');
    await searchBox.fill('');

    await expect
      .poll(
        () =>
          page.evaluate(() =>
            Object.keys(
              (window as unknown as { __SYNPLER_TEST_API__: MidiTestApi }).__SYNPLER_TEST_API__.getState()
                .midi.clips,
            ).length,
          ),
        { timeout: 60_000 },
      )
      .toBe(2);

    const elapsedSec = (Date.now() - t0) / 1000;
    console.log(`[M8] 3-min MIDI transcription completed in ${elapsedSec.toFixed(2)}s`);
    expect(elapsedSec).toBeLessThan(60);
  });

  test('edits piano roll, plays & renders Piano/Synth with parity (AC-F9.1, AC-F9.3), exports .mid (AC-F9.2), and Sends/Updates DAW', async ({
    page,
  }) => {
    test.setTimeout(60_000);

    await page.getByRole('tab', { name: 'MIDI' }).click();
    await page.getByTestId('midi-new-clip-btn').click();
    await expect(page.getByTestId('piano-roll-grid')).toBeVisible();

    // Audition key C4 (MIDI 60)
    await page.getByTestId('piano-key-60').click();

    // Click grid near top row area (MIDI 108) -> adds note & selects it
    const grid = page.getByTestId('piano-roll-grid');
    await grid.click({ position: { x: 10, y: 8 } });
    // Add second note at beat 1 (x = 64 px)
    await grid.click({ position: { x: 64, y: 22 } });

    // Transpose selected note down 1 semitone
    await page.getByTestId('midi-transpose-down-btn').click();

    // Set notes cleanly inside middle register (C4, E4, G4) using edit/grid verify
    let state = await page.evaluate(() =>
      (window as unknown as { __SYNPLER_TEST_API__: MidiTestApi }).__SYNPLER_TEST_API__.getState(),
    );
    expect(state.midi.clips[state.midi.activeClipId!]!.notes).toHaveLength(2);

    // Quantize selection
    await page.getByTestId('midi-quantize-btn').click();

    // 1. Parity & Audible Sound Check on Grand Piano & Synth (AC-F9.1, AC-F9.3)
    for (const inst of ['piano', 'synth'] as const) {
      await page.getByTestId('midi-instrument-select').selectOption(inst);

      const off = await page.evaluate(() =>
        (window as unknown as { __SYNPLER_TEST_API__: MidiTestApi }).__SYNPLER_TEST_API__.renderMidiClipOffline(
          undefined,
          false,
        ),
      );
      const live = await page.evaluate(async () => {
        const api = (window as unknown as { __SYNPLER_TEST_API__: MidiTestApi }).__SYNPLER_TEST_API__;
        await api.playMidiLive();
        await new Promise((r) => setTimeout(r, 900));
        api.stopMidiLive();
        return api.stopTap();
      });

      const offOnset = Math.max(
        0,
        off.left.findIndex((v) => Math.abs(v) > 0.01),
      );
      const liveOnset = Math.max(
        0,
        live.left.findIndex((v) => Math.abs(v) > 0.01),
      );
      const winSamples = Math.floor(0.5 * off.sampleRate);
      const offRms = rmsWindow(off.left, offOnset, offOnset + winSamples);
      const liveRms = rmsWindow(live.left, liveOnset, liveOnset + winSamples);
      expect(offRms).toBeGreaterThan(0.01);
      expect(liveRms).toBeGreaterThan(0.01);
      const diffDb = Math.abs(20 * Math.log10((liveRms + 1e-6) / (offRms + 1e-6)));
      expect(diffDb).toBeLessThan(1.5);
    }

    // 2. Export .mid & verify via @tonejs/midi parser (AC-F9.2)
    const dlPromise = page.waitForEvent('download');
    await page.getByTestId('midi-export-mid-btn').click();
    const dl = await dlPromise;
    expect(dl.suggestedFilename()).toContain('.mid');
    const midBytes = fs.readFileSync((await dl.path())!);
    const parsedMidi = new Midi(midBytes);

    state = await page.evaluate(() =>
      (window as unknown as { __SYNPLER_TEST_API__: MidiTestApi }).__SYNPLER_TEST_API__.getState(),
    );
    const activeClip = state.midi.clips[state.midi.activeClipId!]!;
    const outNotes = parsedMidi.tracks[0]!.notes;
    expect(outNotes).toHaveLength(activeClip.notes.length);
    const ppq = parsedMidi.header.ppq;
    for (let i = 0; i < activeClip.notes.length; i++) {
      expect(outNotes[i]!.midi).toBe(activeClip.notes[i]!.pitch);
      expect(Math.abs(outNotes[i]!.ticks - activeClip.notes[i]!.startBeat * ppq)).toBeLessThanOrEqual(
        1,
      );
    }

    // 3. Send to DAW + Edit + Update in DAW
    await page.getByTestId('midi-send-daw-btn').click();
    await expect(page.getByTestId('midi-update-daw-btn')).toBeVisible({ timeout: 10_000 });
    const oldDawAsset = await page.evaluate(() => {
      const s = (window as unknown as { __SYNPLER_TEST_API__: MidiTestApi }).__SYNPLER_TEST_API__.getState();
      return Object.values(s.daw.clips)[0]!.assetId;
    });

    await grid.click({ position: { x: 128, y: 22 } });
    await page.getByTestId('midi-update-daw-btn').click();
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const s = (window as unknown as { __SYNPLER_TEST_API__: MidiTestApi }).__SYNPLER_TEST_API__.getState();
          return Object.values(s.daw.clips)[0]?.assetId;
        }),
      )
      .not.toBe(oldDawAsset);
  });
});
