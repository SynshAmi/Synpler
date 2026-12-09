import { describe, expect, it } from 'vitest';
import { computePeaks, deserializePeaks, serializePeaks } from '../../src/audio/dsp/peaks.js';

describe('peaks computation and serialization', () => {
  it('computes min/max per bucket and round-trips binary format', () => {
    const ch0 = new Float32Array([0, 0.5, -0.5, 0.25, 1.0, -1.0, 0.1, -0.1]);
    const ch1 = new Float32Array([0.1, 0.2, -0.2, 0.3, -0.8, 0.9, 0, 0]);
    const peaks = computePeaks([ch0, ch1], 4);
    expect(peaks.bucketCount).toBe(2);
    expect(peaks.channels).toBe(2);

    const bytes = serializePeaks(peaks);
    const restored = deserializePeaks(bytes);
    expect(restored.framesPerPeak).toBe(4);
    expect(restored.channels).toBe(2);
    expect(restored.bucketCount).toBe(2);
    expect(Array.from(restored.data)).toEqual(Array.from(peaks.data));
  });
});
