import { describe, expect, it } from 'vitest';
import {
  computeRecordedPatternBeat,
  quantizeBeat,
  seededUnitFloat,
} from '../../src/audio/dsp/quantize.js';

describe('quantize, swing, latency compensation, and seeded random', () => {
  it('returns raw beat unchanged when quantize is off', () => {
    expect(quantizeBeat(1.372, 'off', 65)).toBe(1.372);
  });

  it('snaps to grid and applies MPC swing on odd steps', () => {
    expect(quantizeBeat(0.24, '1/16', 50)).toBe(0.25);
    expect(quantizeBeat(0.52, '1/16', 75)).toBe(0.5); // step 2 (even) unshifted
    // step 1 (odd) shifted by ((75-50)/50) * 0.25 = +0.125 -> 0.375
    expect(quantizeBeat(0.24, '1/16', 75)).toBe(0.375);
  });

  it('clamps pre-downbeat hits within 100ms to beat 0 and compensates latency', () => {
    const beat0 = computeRecordedPatternBeat({
      hitAudioTimeSec: 1.98,
      downbeatAudioTimeSec: 2.0,
      outputLatencySec: 0.02,
      baseLatencySec: 0.01,
      userLatencyOffsetMs: 0,
      bpm: 120,
      patternLengthBeats: 8,
    });
    expect(beat0).toBe(0);

    const exactBeat1 = computeRecordedPatternBeat({
      hitAudioTimeSec: 2.55,
      downbeatAudioTimeSec: 2.0,
      outputLatencySec: 0.03,
      baseLatencySec: 0.01,
      userLatencyOffsetMs: 10,
      bpm: 120,
      patternLengthBeats: 8,
    });
    expect(exactBeat1).toBeCloseTo(1.0, 4);
  });

  it('produces deterministic seeded floats per event ID', () => {
    const a = seededUnitFloat('evt-123');
    const b = seededUnitFloat('evt-123');
    const c = seededUnitFloat('evt-124');
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThan(1);
  });
});
