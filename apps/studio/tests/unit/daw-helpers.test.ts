import { describe, expect, it } from 'vitest';
import {
  FX_PRESETS,
  computeTempoMatchRatio,
  snapDawBeat,
  trimRenderTailFrames,
} from '../../src/audio/dsp/daw-helpers.js';

describe('M5 DAW helpers', () => {
  it('snaps beats accurately to bar, beat, 1/8, 1/16, and off', () => {
    expect(snapDawBeat(3.7, 'bar')).toBe(4);
    expect(snapDawBeat(1.62, 'beat')).toBe(2);
    expect(snapDawBeat(1.38, '1/8')).toBe(1.5);
    expect(snapDawBeat(1.36, '1/16')).toBe(1.25);
    expect(snapDawBeat(1.3812, 'off')).toBe(1.381);
  });

  it('trims silent tail below -80 dBFS back to minimum frames', () => {
    const sr = 48000;
    const minFrames = sr * 2;
    const total = sr * 5;
    const ch = new Float32Array(total);
    // Reverb tail active until 2.5s (-40 dBFS = 0.01)
    for (let i = 0; i < sr * 2.5; i++) ch[i] = 0.01;
    // Ultra-quiet floor (-100 dBFS) after 2.5s
    for (let i = sr * 2.5; i < total; i++) ch[i] = 0.00001;

    const trimmed = trimRenderTailFrames([ch], minFrames, -80);
    expect(trimmed).toBe(sr * 2.5);
  });

  it('validates tempo-match ratio within 0.5x..2.0x', () => {
    expect(computeTempoMatchRatio(undefined, 120).ok).toBe(false);
    expect(computeTempoMatchRatio(50, 120).ok).toBe(false);
    expect(computeTempoMatchRatio(250, 120).ok).toBe(false);
    const valid = computeTempoMatchRatio(100, 120);
    expect(valid.ok).toBe(true);
    if (valid.ok) expect(valid.ratio).toBeCloseTo(1.2, 4);
  });

  it('defines all 6 required FX presets', () => {
    expect(FX_PRESETS.map((p) => p.name)).toEqual([
      'Lo-fi',
      'Telephone',
      'Underwater',
      'Dub delay',
      'Big room',
      'Warm',
    ]);
  });
});
