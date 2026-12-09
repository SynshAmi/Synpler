import { Midi } from '@tonejs/midi';
import { describe, expect, it } from 'vitest';
import {
  convertTranscribedSecondsToClip,
  duplicateMidiNotes,
  midiToNoteName,
  quantizeMidiNotes,
  snapBeatValue,
  transposeMidiNotes,
} from '../../src/audio/dsp/midi-editor.js';
import { encodeStandardMidiFile } from '../../src/audio/dsp/midi-file.js';
import type { Note } from '../../src/state/schema.js';

describe('midi editor DSP & @tonejs/midi parity', () => {
  it('formats note names and converts seconds to beats rounding bars up', () => {
    expect(midiToNoteName(60)).toBe('C4');
    expect(midiToNoteName(69)).toBe('A4');
    expect(snapBeatValue(0.37, '1/16')).toBe(0.25);
    expect(snapBeatValue(0.38, '1/16')).toBe(0.5);

    const res = convertTranscribedSecondsToClip(
      [{ pitchMidi: 60, startSec: 0.5, durationSec: 0.5, velocity: 0.8 }],
      120,
      2.5, // 5 beats at 120 BPM => rounds up to 2 bars
    );
    expect(res.lengthBars).toBe(2);
    expect(res.notes[0]?.startBeat).toBe(1);
    expect(res.notes[0]?.durationBeats).toBe(1);
  });

  it('quantizes, transposes, and duplicates selected notes cleanly', () => {
    const notes: Note[] = [
      { id: 'n1', pitch: 60, startBeat: 0.21, durationBeats: 0.42, velocity: 0.8 },
      { id: 'n2', pitch: 64, startBeat: 1.0, durationBeats: 0.5, velocity: 0.7 },
    ];
    const sel = new Set(['n1']);

    const q = quantizeMidiNotes(notes, sel, '1/16', true, 8);
    expect(q[0]?.startBeat).toBe(0.25);
    expect(q[0]?.durationBeats).toBe(0.5);
    expect(q[1]?.startBeat).toBe(1.0);

    const tr = transposeMidiNotes(q, sel, 12);
    expect(tr[0]?.pitch).toBe(72);
    expect(tr[1]?.pitch).toBe(64);

    const dup = duplicateMidiNotes(tr, sel, 8);
    expect(dup.notes).toHaveLength(3);
    expect(dup.duplicatedIds).toHaveLength(1);
  });

  it('round-trips exported .mid bytes through @tonejs/midi accurately (AC-F9.2)', () => {
    const bpm = 128;
    const input = [
      { pitch: 60, startBeat: 0, durationBeats: 1, velocity: 100 },
      { pitch: 64, startBeat: 1.25, durationBeats: 0.75, velocity: 82 },
      { pitch: 67, startBeat: 2.5, durationBeats: 1.5, velocity: 120 },
    ];
    const bytes = encodeStandardMidiFile(input, bpm, 480);
    const parsed = new Midi(bytes);

    expect(Math.round(parsed.header.tempos[0]!.bpm)).toBe(bpm);
    const outNotes = parsed.tracks[0]!.notes;
    expect(outNotes).toHaveLength(3);

    const ticksPerBeat = parsed.header.ppq;
    for (let i = 0; i < input.length; i++) {
      const exp = input[i]!;
      const got = outNotes[i]!;
      expect(got.midi).toBe(exp.pitch);
      expect(Math.abs(got.ticks - exp.startBeat * ticksPerBeat)).toBeLessThanOrEqual(1);
      expect(Math.abs(got.durationTicks - exp.durationBeats * ticksPerBeat)).toBeLessThanOrEqual(1);
      expect(Math.abs(Math.round(got.velocity * 127) - exp.velocity)).toBeLessThanOrEqual(1);
    }
  });
});
