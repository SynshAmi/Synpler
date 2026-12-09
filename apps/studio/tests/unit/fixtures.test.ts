import { describe, expect, it } from 'vitest';
import {
  generateClickTrack,
  generateDrumLoop,
  generateMelody,
  generateSine,
} from '../fixtures/generate.js';

function readWavHeader(buf: Buffer) {
  return {
    riff: buf.toString('ascii', 0, 4),
    wave: buf.toString('ascii', 8, 12),
    channels: buf.readUInt16LE(22),
    sampleRate: buf.readUInt32LE(24),
    bitsPerSample: buf.readUInt16LE(34),
    dataBytes: buf.readUInt32LE(40),
  };
}

describe('fixture generator', () => {
  it('generates 48 kHz stereo PCM16 WAV headers', () => {
    const wav = generateSine(440, 2);
    const h = readWavHeader(wav);
    expect(h.riff).toBe('RIFF');
    expect(h.wave).toBe('WAVE');
    expect(h.channels).toBe(2);
    expect(h.sampleRate).toBe(48000);
    expect(h.bitsPerSample).toBe(16);
    expect(h.dataBytes).toBe(2 * 48000 * 2 * 2);
  });

  it('emits drum loop hits and melody notes within bounds', () => {
    const loop = generateDrumLoop(100, 4);
    expect(loop.hits.length).toBe(32);
    expect(readWavHeader(loop.wav).sampleRate).toBe(48000);

    const click = generateClickTrack(120, 4);
    expect(readWavHeader(click).dataBytes).toBe(8 * 48000 * 2 * 2);

    const melody = generateMelody();
    expect(melody.notes.length).toBe(8);
  });
});
