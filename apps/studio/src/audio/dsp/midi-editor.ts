import { nanoid } from 'nanoid';
import { PAD_IDS, type Note, type PadId } from '../../state/schema.js';
import type { QuantizeGrid } from './quantize.js';
import { secToBeats } from './time.js';

export const PAD_MIDI_BASE = 36;

export function padIdToMidiPitch(padId: PadId): number {
  const idx = PAD_IDS.indexOf(padId);
  return PAD_MIDI_BASE + (idx >= 0 ? idx : 0);
}

export function midiPitchToPadId(pitch: number): PadId | null {
  const idx = Math.round(pitch) - PAD_MIDI_BASE;
  return idx >= 0 && idx < PAD_IDS.length ? PAD_IDS[idx]! : null;
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

export const MIDI_SNAP_BEATS: Record<Exclude<QuantizeGrid, 'off'>, number> = {
  '1/4': 1.0,
  '1/8': 0.5,
  '1/16': 0.25,
  '1/32': 0.125,
};

export function midiToNoteName(midi: number): string {
  const m = Math.max(0, Math.min(127, Math.round(midi)));
  const octave = Math.floor(m / 12) - 1;
  return `${NOTE_NAMES[m % 12]}${octave}`;
}

export function snapBeatValue(beat: number, snap: QuantizeGrid): number {
  const safe = Math.max(0, beat);
  if (snap === 'off') return Math.round(safe * 10000) / 10000;
  const step = MIDI_SNAP_BEATS[snap];
  return Math.round(Math.round(safe / step) * step * 10000) / 10000;
}

export interface RawTranscribedNote {
  pitchMidi: number;
  startSec: number;
  durationSec: number;
  velocity: number;
}

export function convertTranscribedSecondsToClip(
  extracted: readonly RawTranscribedNote[],
  bpm: number,
  sourceDurationSec: number,
): { notes: Note[]; lengthBars: number } {
  const notes: Note[] = extracted
    .map((n) => ({
      id: nanoid(),
      pitch: Math.max(0, Math.min(127, Math.round(n.pitchMidi))),
      startBeat: Math.max(0, Math.round(secToBeats(n.startSec, bpm) * 10000) / 10000),
      durationBeats: Math.max(
        0.0625,
        Math.round(secToBeats(n.durationSec, bpm) * 10000) / 10000,
      ),
      velocity: Math.max(0.05, Math.min(1, n.velocity)),
    }))
    .sort((a, b) => a.startBeat - b.startBeat || a.pitch - b.pitch);

  const sourceBeats = secToBeats(Math.max(0, sourceDurationSec), bpm);
  const maxNoteEnd = notes.reduce(
    (max, n) => Math.max(max, n.startBeat + n.durationBeats),
    0,
  );
  const totalBeats = Math.max(4, sourceBeats, maxNoteEnd);
  const lengthBars = Math.max(1, Math.min(64, Math.ceil(totalBeats / 4)));

  return { notes, lengthBars };
}

export function quantizeMidiNotes(
  notes: readonly Note[],
  selectedIds: Set<string>,
  snap: Exclude<QuantizeGrid, 'off'>,
  quantizeEnds: boolean,
  clipLengthBeats: number,
): Note[] {
  const step = MIDI_SNAP_BEATS[snap];
  return notes.map((n) => {
    if (selectedIds.size > 0 && !selectedIds.has(n.id)) return n;
    const start = Math.min(
      Math.max(0, clipLengthBeats - step),
      snapBeatValue(n.startBeat, snap),
    );
    let dur = n.durationBeats;
    if (quantizeEnds) {
      const snappedEnd = Math.max(start + step, snapBeatValue(n.startBeat + n.durationBeats, snap));
      dur = Math.max(step, Math.min(clipLengthBeats - start, snappedEnd - start));
    }
    return { ...n, startBeat: start, durationBeats: dur };
  });
}

export function transposeMidiNotes(
  notes: readonly Note[],
  selectedIds: Set<string>,
  semitones: number,
): Note[] {
  return notes.map((n) => {
    if (selectedIds.size > 0 && !selectedIds.has(n.id)) return n;
    return {
      ...n,
      pitch: Math.max(0, Math.min(127, n.pitch + semitones)),
    };
  });
}

export function duplicateMidiNotes(
  notes: readonly Note[],
  selectedIds: Set<string>,
  clipLengthBeats: number,
): { notes: Note[]; duplicatedIds: string[] } {
  const targets = selectedIds.size > 0 ? notes.filter((n) => selectedIds.has(n.id)) : [];
  if (targets.length === 0) return { notes: [...notes], duplicatedIds: [] };

  const minStart = targets.reduce((m, n) => Math.min(m, n.startBeat), Infinity);
  const maxEnd = targets.reduce((m, n) => Math.max(m, n.startBeat + n.durationBeats), 0);
  const span = Math.max(0.25, maxEnd - minStart);
  const shift = minStart + span + 0.01 <= clipLengthBeats ? span : 0.25;

  const created: Note[] = [];
  const duplicatedIds: string[] = [];
  for (const n of targets) {
    const id = nanoid();
    const nextStart = Math.max(0, Math.min(clipLengthBeats - 0.0625, n.startBeat + shift));
    created.push({
      ...n,
      id,
      startBeat: Math.round(nextStart * 10000) / 10000,
    });
    duplicatedIds.push(id);
  }
  return {
    notes: [...notes, ...created].sort((a, b) => a.startBeat - b.startBeat || a.pitch - b.pitch),
    duplicatedIds,
  };
}
