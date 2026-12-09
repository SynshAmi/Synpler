import { describe, expect, it } from 'vitest';
import {
  chopBeatGrid,
  chopEqualDivisions,
  chopFromOnsets,
  findNearestZeroCrossing,
  snapRegionBoundaries,
} from '../../src/audio/dsp/slicing.js';

describe('Sampler slicing & zero-crossing DSP', () => {
  it('snaps boundaries to nearest zero crossings within ±5 ms', () => {
    const sr = 48000;
    const pcm = new Float32Array(sr); // 1 s of 200 Hz sine (period 5ms = 240 samples, zero crossing every 2.5ms)
    for (let i = 0; i < sr; i++) {
      pcm[i] = Math.sin(2 * Math.PI * 200 * (i / sr));
    }
    const targetSec = 0.251; // slightly off zero crossing
    const snapped = findNearestZeroCrossing(pcm, sr, targetSec, 5);
    expect(Math.abs(snapped - targetSec)).toBeLessThanOrEqual(0.005);
    const idx = Math.round(snapped * sr);
    expect(Math.abs(pcm[idx]!)).toBeLessThan(0.05);

    // Unchanged when DC offset removes all zero crossings
    const dc = new Float32Array(sr).fill(0.5);
    expect(findNearestZeroCrossing(dc, sr, 0.3, 5)).toBe(0.3);

    const reg = snapRegionBoundaries(pcm, sr, 0.101, 0.501, true);
    expect(reg.endSec).toBeGreaterThan(reg.startSec);
  });

  it('produces exact equal divisions across full asset or range', () => {
    const full = chopEqualDivisions(4.0, 4, undefined, undefined, 48000, false);
    expect(full).toHaveLength(4);
    expect(full[0]).toEqual({ startSec: 0, endSec: 1 });
    expect(full[3]).toEqual({ startSec: 3, endSec: 4 });

    const sub = chopEqualDivisions(10.0, 2, { startSec: 2, endSec: 6 }, undefined, 48000, false);
    expect(sub).toEqual([
      { startSec: 2, endSec: 4 },
      { startSec: 4, endSec: 6 },
    ]);
  });

  it('produces exact beat-grid slices relative to BPM and first downbeat', () => {
    // 120 BPM => 0.5 s/beat, downbeat at 0.25 s, 1-beat slices over 2.25 s => 4 slices
    const slices = chopBeatGrid(2.25, 120, 0.25, 1, undefined, undefined, 48000, false);
    expect(slices[0]!.startSec).toBeCloseTo(0);
    expect(slices[0]!.endSec).toBeCloseTo(0.25);
    expect(slices[1]!.startSec).toBeCloseTo(0.25);
    expect(slices[1]!.endSec).toBeCloseTo(0.75);
  });

  it('enforces 50ms minimum length and 64-slice limit on onset chopping', () => {
    const onsets = [0.0, 0.02, 0.5, 0.51, 1.0, 1.5];
    const slices = chopFromOnsets(onsets, 2.0, undefined, 0.05, 64, undefined, 48000, false);
    expect(slices.map((s) => s.startSec)).toEqual([0.0, 0.5, 1.0, 1.5]);

    const many = Array.from({ length: 100 }, (_, i) => i * 0.1);
    const capped = chopFromOnsets(many, 12.0, undefined, 0.05, 64, undefined, 48000, false);
    expect(capped).toHaveLength(64);
  });
});
