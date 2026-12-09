import type { BuiltinVoice, SeqRow, Sequence } from '../../state/schema.js';
import type { SmfNoteEvent } from './midi-file.js';

export const SEQ_STEP_COUNT = 16;
export const SEQ_STEP_BEATS = 0.25;
export const SEQ_LENGTH_BEATS = 4;

export const BUILTIN_VOICE_LABELS: Record<BuiltinVoice, string> = {
  kick: 'Kick',
  snare: 'Snare',
  clap: 'Clap',
  hatClosed: 'Closed Hat',
  hatOpen: 'Open Hat',
  tomLow: 'Low Tom',
  tomHigh: 'High Tom',
  rim: 'Rim',
};

// General MIDI Percussion Map (Channel 10 / standard GM drum note numbers)
export const BUILTIN_DRUM_GM_NOTES: Record<BuiltinVoice, number> = {
  kick: 36,
  rim: 37,
  snare: 38,
  clap: 39,
  hatClosed: 42,
  tomLow: 45,
  hatOpen: 46,
  tomHigh: 50,
};

/**
 * Exact 1/16 beat position for 0-based step index [0..15] with per-sequence swing [50..75]%.
 * Even 1-based steps (indices 1, 3, 5, ...) shift forward linearly from 0 at 50% to +0.125 beats at 75%.
 */
export function stepStartBeat(stepIndex: number, swingPct: number): number {
  const idx = ((stepIndex % SEQ_STEP_COUNT) + SEQ_STEP_COUNT) % SEQ_STEP_COUNT;
  const clampedSwing = Math.max(50, Math.min(75, swingPct));
  const isSwungStep = idx % 2 === 1;
  const swingShift = isSwungStep ? ((clampedSwing - 50) / 50) * SEQ_STEP_BEATS : 0;
  return Math.round((idx * SEQ_STEP_BEATS + swingShift) * 100000) / 100000;
}

export function stepVelocityGain(step: 0 | 1 | 2): number {
  if (step === 2) return 1.0;
  if (step === 1) return 0.75;
  return 0;
}

export function computeAudibleSeqRowIds(rows: readonly SeqRow[]): Set<string> {
  const anySolo = rows.some((r) => r.solo);
  const audible = new Set<string>();
  for (const r of rows) {
    if (!r.mute && (!anySolo || r.solo)) {
      audible.add(r.id);
    }
  }
  return audible;
}

export function rowMidiNote(row: SeqRow, nonBuiltinIndex: number): number {
  if (row.source.kind === 'builtin') {
    return BUILTIN_DRUM_GM_NOTES[row.source.voice];
  }
  return Math.min(127, 36 + Math.max(0, nonBuiltinIndex));
}

export function sequenceToMidiNotes(sequence: Sequence): SmfNoteEvent[] {
  const events: SmfNoteEvent[] = [];
  let customIdx = 0;

  for (const row of sequence.rows) {
    const pitch = rowMidiNote(row, row.source.kind === 'builtin' ? 0 : customIdx++);
    for (let stepIdx = 0; stepIdx < SEQ_STEP_COUNT; stepIdx++) {
      const val = row.steps[stepIdx] ?? 0;
      if (val === 0) continue;
      events.push({
        pitch,
        startBeat: stepStartBeat(stepIdx, sequence.swing),
        durationBeats: 0.2,
        velocity: val === 2 ? 127 : 95,
      });
    }
  }

  events.sort((a, b) => a.startBeat - b.startBeat || a.pitch - b.pitch);
  return events;
}
