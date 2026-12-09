import { describe, expect, it } from 'vitest';
import { encodeStandardMidiFile } from '../../src/audio/dsp/midi-file.js';

describe('Standard MIDI File encoder', () => {
  it('writes valid MThd + MTrk binary with tempo and note events', () => {
    const bytes = encodeStandardMidiFile(
      [
        { pitch: 36, startBeat: 0, durationBeats: 0.5, velocity: 127 },
        { pitch: 37, startBeat: 1, durationBeats: 0.25, velocity: 100 },
      ],
      120,
    );
    expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe('MThd');
    expect(String.fromCharCode(...bytes.subarray(14, 18))).toBe('MTrk');
    expect(bytes.byteLength).toBeGreaterThan(30);
    // Contains note-on 0x90 36 127 and note-on 0x90 37 100
    const arr = Array.from(bytes);
    const has36 = arr.some((b, i) => b === 0x90 && arr[i + 1] === 36 && arr[i + 2] === 127);
    const has37 = arr.some((b, i) => b === 0x90 && arr[i + 1] === 37 && arr[i + 2] === 100);
    expect(has36).toBe(true);
    expect(has37).toBe(true);
  });
});
