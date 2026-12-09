import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { compareParityBuffers } from './helpers/parity.js';

const fixturesDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../fixtures/generated',
);

test('live DAW playback matches offline render across FX, automation, loops, and master limiter', async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>)['__SYNPLER_TEST__'] = true;
  });
  await page.goto('/');
  await page.getByTestId('import-btn').waitFor();

  // Import deterministic drum loop fixture
  await page.getByTestId('import-file-input').setInputFiles(
    path.join(fixturesDir, 'drum-loop-100bpm.wav'),
  );
  await page.getByTestId('lab-asset-card').waitFor();

  const scenarios = [
    {
      name: 'looped-4beats',
      beats: 4,
      lastEventSec: 1.9,
      seed: {
        clip: { startBeat: 0, sourceStartSec: 0, sourceEndSec: 0.5, loop: true, loopLengthBeats: 4 },
      },
    },
    {
      name: 'single-clip',
      beats: 4,
      lastEventSec: 1.5,
      seed: { clip: { startBeat: 0, sourceStartSec: 0, sourceEndSec: 1.5, loop: false } },
    },
    {
      name: 'trimmed-faded',
      beats: 3,
      lastEventSec: 1.0,
      seed: {
        clip: { startBeat: 0, sourceStartSec: 0.25, sourceEndSec: 1.25, fadeInSec: 0.03, fadeOutSec: 0.04 },
      },
    },
    {
      name: 'all-effects+automation',
      beats: 4,
      lastEventSec: 1.5,
      tailSec: 0.8,
      seed: {
        clip: { startBeat: 0, sourceStartSec: 0, sourceEndSec: 1.5, loop: false },
        fx: {
          filter: { enabled: true, type: 'lowpass' as const, freq: 800, q: 1.5 },
          eq: { enabled: true, lowDb: 4, midDb: -3, highDb: 3, lowFreq: 250, highFreq: 2500 },
          delay: { enabled: true, time: '1/8' as const, feedback: 0.35, mix: 0.35 },
          reverb: { enabled: true, decaySec: 1.0, preDelaySec: 0.02, mix: 0.35 },
        },
        automation: [
          {
            param: 'gain' as const,
            points: [
              { beat: 0, value: -6 },
              { beat: 2, value: 0 },
            ],
          },
          {
            param: 'pan' as const,
            points: [
              { beat: 0, value: -0.7 },
              { beat: 2, value: 0.7 },
            ],
          },
          {
            param: 'filterFreq' as const,
            points: [
              { beat: 0, value: 400 },
              { beat: 2, value: 3500 },
            ],
          },
        ],
      },
    },
    {
      name: 'master-limiter+12dB',
      beats: 3,
      lastEventSec: 1.5,
      seed: {
        clip: { startBeat: 0, sourceStartSec: 0, sourceEndSec: 1.5, loop: false },
        masterGainDb: 12,
      },
    },
  ];

  for (const sc of scenarios) {
    await page.evaluate((s) => {
      const api = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>)[
        '__SYNPLER_TEST_API__'
      ]!;
      return api['seedClipForParityTest']!(s.seed);
    }, sc);

    const offline = await page.evaluate(
      ({ beats, tailSec }) => {
        const api = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>)[
          '__SYNPLER_TEST_API__'
        ]!;
        return api['renderDawOffline']!(0, beats, tailSec) as Promise<{
          left: number[];
          right: number[];
          sampleRate: number;
        }>;
      },
      { beats: sc.beats, tailSec: sc.tailSec ?? 0 },
    );

    const durationMs = ((sc.beats * 60) / 120 + (sc.tailSec ?? 0)) * 1000 + 250;

    const live = await page.evaluate(async (ms) => {
      const api = (window as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>)[
        '__SYNPLER_TEST_API__'
      ]!;
      await api['playDawLive']!();
      await new Promise((r) => setTimeout(r, ms));
      api['stopDawLive']!();
      return (await api['stopTap']!()) as { left: number[]; right: number[]; sampleRate: number };
    }, durationMs);

    const result = compareParityBuffers(sc.name, live, offline, sc.lastEventSec);
    expect(result.passed, JSON.stringify(result)).toBe(true);
  }
});
