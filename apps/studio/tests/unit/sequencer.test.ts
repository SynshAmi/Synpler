import { describe, expect, it } from 'vitest';
import {
  BUILTIN_DRUM_GM_NOTES,
  computeAudibleSeqRowIds,
  rowMidiNote,
  sequenceToMidiNotes,
  stepStartBeat,
  stepVelocityGain,
} from '../../src/audio/dsp/sequencer-helpers.js';
import { createDefaultSequence } from '../../src/state/schema.js';

describe('sequencer DSP helpers', () => {
  it('computes exact 1/16 positions and shifts odd indices (1-based even steps) for swing', () => {
    expect(stepStartBeat(0, 50)).toBe(0);
    expect(stepStartBeat(1, 50)).toBe(0.25);
    expect(stepStartBeat(2, 50)).toBe(0.5);

    // 75% swing shifts odd index +0.125 beats
    expect(stepStartBeat(0, 75)).toBe(0);
    expect(stepStartBeat(1, 75)).toBe(0.375);
    expect(stepStartBeat(3, 75)).toBe(0.875);
    expect(stepStartBeat(4, 75)).toBe(1.0);
  });

  it('maps step states 0, 1, 2 to exact velocity gains', () => {
    expect(stepVelocityGain(0)).toBe(0);
    expect(stepVelocityGain(1)).toBe(0.75);
    expect(stepVelocityGain(2)).toBe(1.0);
  });

  it('respects solo and mute precedence consistently', () => {
    const seq = createDefaultSequence();
    const r0 = seq.rows[0]!;
    const r1 = seq.rows[1]!;
    const r2 = seq.rows[2]!;

    expect(computeAudibleSeqRowIds(seq.rows).size).toBe(seq.rows.length);

    r0.mute = true;
    const mutedSet = computeAudibleSeqRowIds(seq.rows);
    expect(mutedSet.has(r0.id)).toBe(false);
    expect(mutedSet.has(r1.id)).toBe(true);

    r1.solo = true;
    r2.solo = true;
    r2.mute = true;
    const soloSet = computeAudibleSeqRowIds(seq.rows);
    expect(soloSet.has(r1.id)).toBe(true);
    expect(soloSet.has(r2.id)).toBe(false);
    expect(soloSet.size).toBe(1);
  });

  it('assigns GM drum notes to builtin rows and 36+ to custom rows in MIDI export', () => {
    const seq = createDefaultSequence();
    seq.rows[0]!.steps[0] = 2; // Kick accent
    seq.rows[1]!.steps[4] = 1; // Snare normal
    seq.rows.push({
      id: 'custom-1',
      name: 'Break Chop',
      source: { kind: 'pad', padId: 'A1' },
      steps: [0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      gainDb: 0,
      pan: 0,
      mute: false,
      solo: false,
    });

    expect(rowMidiNote(seq.rows[0]!, 0)).toBe(BUILTIN_DRUM_GM_NOTES.kick);
    expect(rowMidiNote(seq.rows[seq.rows.length - 1]!, 0)).toBe(36);

    const midiNotes = sequenceToMidiNotes(seq);
    expect(midiNotes).toEqual([
      { pitch: 36, startBeat: 0, durationBeats: 0.2, velocity: 127 },
      { pitch: 36, startBeat: 0.5, durationBeats: 0.2, velocity: 95 },
      { pitch: 38, startBeat: 1, durationBeats: 0.2, velocity: 95 },
    ]);
  });
});
