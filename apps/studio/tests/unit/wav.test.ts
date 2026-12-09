import { describe, expect, it } from 'vitest';
import { decodeWav, encodeWav } from '../../src/audio/dsp/wav.js';

describe('WAV codec', () => {
  it('round-trips 16-bit stereo PCM within quantization tolerance', () => {
    const sr = 48000;
    const len = 1024;
    const l = new Float32Array(len);
    const r = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      l[i] = Math.sin((2 * Math.PI * 440 * i) / sr) * 0.8;
      r[i] = Math.cos((2 * Math.PI * 220 * i) / sr) * 0.6;
    }

    const encoded = encodeWav([l, r], sr, 16);
    const decoded = decodeWav(encoded);
    expect(decoded.sampleRate).toBe(sr);
    expect(decoded.bitDepth).toBe(16);
    expect(decoded.channels).toHaveLength(2);
    for (let i = 0; i < len; i++) {
      expect(Math.abs(decoded.channels[0]![i]! - l[i]!)).toBeLessThan(1e-4);
      expect(Math.abs(decoded.channels[1]![i]! - r[i]!)).toBeLessThan(1e-4);
    }
  });

  it('round-trips 24-bit stereo PCM with higher precision', () => {
    const sr = 48000;
    const l = new Float32Array([0, 0.25, -0.5, 0.999, -0.999]);
    const r = new Float32Array([0.1, -0.1, 0.5, -0.25, 0]);
    const encoded = encodeWav([l, r], sr, 24);
    const decoded = decodeWav(encoded);
    expect(decoded.bitDepth).toBe(24);
    for (let i = 0; i < l.length; i++) {
      expect(Math.abs(decoded.channels[0]![i]! - l[i]!)).toBeLessThan(1e-6);
      expect(Math.abs(decoded.channels[1]![i]! - r[i]!)).toBeLessThan(1e-6);
    }
  });
});
