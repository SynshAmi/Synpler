import type { BuiltinVoice, DrumKitId, SeqRow } from '../../state/schema.js';

export interface DrumKitPreset {
  id: DrumKitId;
  label: string;
  description: string;
  slots: Array<{
    name: string;
    voice: BuiltinVoice;
    tune: number;
    decay: number;
    gainDb: number;
  }>;
}

export const DRUM_KITS: DrumKitPreset[] = [
  {
    id: 'acoustic',
    label: 'Acoustic Studio Kit',
    description: 'Natural punchy acoustic drums with crisp snare and room hats',
    slots: [
      { name: 'Acoustic Kick', voice: 'kick', tune: 1, decay: 1.0, gainDb: 0 },
      { name: 'Acoustic Snare', voice: 'snare', tune: 0, decay: 1.05, gainDb: 0 },
      { name: 'Closed Hat', voice: 'hatClosed', tune: 0, decay: 0.9, gainDb: -3 },
      { name: 'Open Hat', voice: 'hatOpen', tune: 0, decay: 1.1, gainDb: -3 },
      { name: 'Low Tom', voice: 'tomLow', tune: 0, decay: 1.0, gainDb: -1 },
      { name: 'High Tom', voice: 'tomHigh', tune: 0, decay: 0.95, gainDb: -1 },
      { name: 'Rimshot', voice: 'rim', tune: 0, decay: 0.9, gainDb: -2 },
      { name: 'Hand Clap', voice: 'clap', tune: 0, decay: 1.0, gainDb: -2 },
    ],
  },
  {
    id: 'electronic',
    label: 'Electronic 808 / 909',
    description: 'Deep sub 808 kick, snappy synth snare, crisp metallic hats',
    slots: [
      { name: '808 Sub Kick', voice: 'kick', tune: -4, decay: 1.6, gainDb: 1 },
      { name: '909 Snare', voice: 'snare', tune: 3, decay: 0.85, gainDb: 0 },
      { name: 'Tight Hat', voice: 'hatClosed', tune: 4, decay: 0.55, gainDb: -2 },
      { name: 'Sizzle Hat', voice: 'hatOpen', tune: 3, decay: 1.35, gainDb: -3 },
      { name: '808 Clap', voice: 'clap', tune: 2, decay: 1.1, gainDb: -1 },
      { name: 'Synth Tom Low', voice: 'tomLow', tune: -3, decay: 1.25, gainDb: -1 },
      { name: 'Synth Tom High', voice: 'tomHigh', tune: 3, decay: 1.0, gainDb: -1 },
      { name: 'Rim Click', voice: 'rim', tune: 5, decay: 0.65, gainDb: -2 },
    ],
  },
  {
    id: 'hiphop',
    label: 'Hip-Hop Boom Bap',
    description: 'Warm low-tuned kick, dusty snare, tight hats & perc',
    slots: [
      { name: 'Boom Kick', voice: 'kick', tune: -2, decay: 1.35, gainDb: 1 },
      { name: 'Dusty Snare', voice: 'snare', tune: -3, decay: 1.15, gainDb: 0 },
      { name: 'Snap Clap', voice: 'clap', tune: -2, decay: 0.9, gainDb: -2 },
      { name: 'Closed Hat', voice: 'hatClosed', tune: -2, decay: 0.65, gainDb: -3 },
      { name: 'Open Hat', voice: 'hatOpen', tune: -2, decay: 1.0, gainDb: -4 },
      { name: 'Perc Rim', voice: 'rim', tune: -3, decay: 0.8, gainDb: -2 },
      { name: 'Low Tom', voice: 'tomLow', tune: -4, decay: 1.1, gainDb: -2 },
      { name: 'High Perc', voice: 'tomHigh', tune: 4, decay: 0.7, gainDb: -3 },
    ],
  },
  {
    id: 'percussion',
    label: 'Percussion Ensemble',
    description: 'Tuned congas, woodblock, shakers & hand percussion',
    slots: [
      { name: 'Surdo / Low Hit', voice: 'kick', tune: 3, decay: 0.8, gainDb: -1 },
      { name: 'Conga Low', voice: 'tomLow', tune: 4, decay: 1.1, gainDb: 0 },
      { name: 'Conga High', voice: 'tomHigh', tune: 5, decay: 0.95, gainDb: 0 },
      { name: 'Woodblock', voice: 'rim', tune: 7, decay: 0.6, gainDb: -1 },
      { name: 'Shaker Closed', voice: 'hatClosed', tune: -5, decay: 0.75, gainDb: -3 },
      { name: 'Shaker Open', voice: 'hatOpen', tune: -4, decay: 0.9, gainDb: -4 },
      { name: 'Hand Clap', voice: 'clap', tune: 1, decay: 0.85, gainDb: -2 },
      { name: 'Tabla Accent', voice: 'snare', tune: 6, decay: 0.7, gainDb: -3 },
    ],
  },
  {
    id: 'empty',
    label: 'Empty / Custom Kit',
    description: 'Blank 4-slot starter kit ready for importing your own drum samples',
    slots: [
      { name: 'Custom Slot 1', voice: 'kick', tune: 0, decay: 1.0, gainDb: 0 },
      { name: 'Custom Slot 2', voice: 'snare', tune: 0, decay: 1.0, gainDb: 0 },
      { name: 'Custom Slot 3', voice: 'hatClosed', tune: 0, decay: 1.0, gainDb: -2 },
      { name: 'Custom Slot 4', voice: 'clap', tune: 0, decay: 1.0, gainDb: -2 },
    ],
  },
];

export function buildKitRows(
  kitId: DrumKitId,
  stepCount = 16,
  existingRows?: SeqRow[],
  makeId: () => string = () => `${kitId}-${Math.random().toString(36).slice(2, 9)}`,
): SeqRow[] {
  const kit = DRUM_KITS.find((k) => k.id === kitId) ?? DRUM_KITS[0]!;
  return kit.slots.map((slot, idx) => {
    const prev = kitId === 'empty' ? undefined : existingRows?.[idx];
    const steps: (0 | 1 | 2)[] = prev
      ? prev.steps.slice(0, stepCount).concat(Array(Math.max(0, stepCount - prev.steps.length)).fill(0) as (0 | 1 | 2)[])
      : (Array(stepCount).fill(0) as (0 | 1 | 2)[]);
    return {
      id: prev?.id ?? makeId(),
      name: slot.name,
      source: {
        kind: 'builtin',
        voice: slot.voice,
        tune: slot.tune,
        decay: slot.decay,
      },
      steps,
      gainDb: slot.gainDb,
      pan: 0,
      mute: prev?.mute ?? false,
      solo: prev?.solo ?? false,
    };
  });
}
