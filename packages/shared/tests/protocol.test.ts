import { describe, expect, it } from 'vitest';
import {
  PROTOCOL_NAMESPACE,
  PROTOCOL_VERSION,
  computeWaveformBars,
  createEnvelope,
  encodePcm16StereoWav,
  isProtocolEnvelope,
  sanitizeMusicAnalysis,
} from '../src/index.js';

describe('protocol guards', () => {
  it('creates and validates synpler v1 envelopes', () => {
    const msg = createEnvelope('studio', 'READY', { appVersion: '0.1.0', projectOpen: true }, 'req-1');
    expect(msg.ns).toBe(PROTOCOL_NAMESPACE);
    expect(msg.v).toBe(PROTOCOL_VERSION);
    expect(isProtocolEnvelope(msg)).toBe(true);
  });

  it('rejects wrong namespace, version, sender, or message type', () => {
    expect(
      isProtocolEnvelope({
        ns: 'samplelab',
        v: 1,
        from: 'studio',
        type: 'READY',
        payload: { appVersion: '0.1.0', projectOpen: false },
      }),
    ).toBe(false);

    expect(
      isProtocolEnvelope({
        ns: 'synpler',
        v: 2,
        from: 'studio',
        type: 'READY',
        payload: {},
      }),
    ).toBe(false);

    expect(
      isProtocolEnvelope({
        ns: 'synpler',
        v: 1,
        from: 'other',
        type: 'READY',
        payload: {},
      }),
    ).toBe(false);

    expect(
      isProtocolEnvelope({
        ns: 'synpler',
        v: 1,
        from: 'ext',
        type: 'UNKNOWN_TYPE',
        payload: {},
      }),
    ).toBe(false);

    const handoff = createEnvelope('ext', 'HANDOFF_IMPORT', {
      captureId: 'cap-1',
      mode: 'new',
      requestedAt: '2026-12-10T00:00:00.000Z',
    });
    expect(isProtocolEnvelope(handoff)).toBe(true);
  });
});

describe('staged capture helpers', () => {
  it('gates silent or low-confidence BPM/key results without fabricating values', () => {
    const silent = sanitizeMusicAnalysis({
      peakDb: -120,
      durationSec: 5,
      bpm: 84.7,
      bpmConfidence: 0,
      key: 'A',
      scale: 'minor',
      keyStrength: -1,
    });
    expect(silent.bpm).toBeUndefined();
    expect(silent.key).toBeUndefined();
    expect(silent.note).toContain('too quiet');

    const clicks = sanitizeMusicAnalysis({
      peakDb: -6,
      durationSec: 12,
      bpm: 120.04,
      bpmConfidence: 3.89,
      beatCount: 24,
      key: 'C#',
      scale: 'minor',
      keyStrength: 0.514,
    });
    expect(clicks.bpm).toBe(120);
    expect(clicks.key).toBeUndefined();
    expect(clicks.note).toContain('key');

    const musical = sanitizeMusicAnalysis({
      peakDb: -3,
      durationSec: 8,
      bpm: 99.9,
      bpmConfidence: 3.5,
      beatCount: 14,
      key: 'C',
      scale: 'major',
      keyStrength: 0.94,
    });
    expect(musical.bpm).toBe(99.9);
    expect(musical.key).toBe('C');
    expect(musical.scale).toBe('major');
    expect(musical.note).toBeUndefined();
  });

  it('encodes PCM16 stereo WAV and downsampled waveform bars', () => {
    const left = new Float32Array([0, 0.5, -0.5, 0.25]);
    const right = new Float32Array([0, -0.25, 0.75, 0]);
    const wav = encodePcm16StereoWav(left, right, 48000);
    expect(wav.byteLength).toBe(44 + 4 * 2 * 2);
    expect(String.fromCharCode(...wav.slice(0, 4))).toBe('RIFF');
    expect(String.fromCharCode(...wav.slice(8, 12))).toBe('WAVE');

    const bars = computeWaveformBars(left, right, 4);
    expect(bars).toEqual([0, 0.5, 0.75, 0.25]);
  });
});
