import { nanoid } from 'nanoid';
import { z } from 'zod';

export const SCHEMA_VERSION = 1 as const;
export const MAX_BPM = 240;
export const MIN_BPM = 40;
export const MAX_ASSET_DURATION_SEC = 600;
export const MAX_TRACKS = 32;
export const MAX_SEQ_ROWS = 16;

export type AssetKind =
  | 'capture'
  | 'import'
  | 'crop'
  | 'stem'
  | 'render'
  | 'resample'
  | 'tempo-match';

export type SourceRef =
  | { kind: 'samplerPattern'; id: string }
  | { kind: 'sequence'; id: string }
  | { kind: 'midiClip'; id: string };

export interface Analysis {
  status: 'pending' | 'done' | 'failed';
  error?: string;
  peakDb?: number;
  loudnessLufs?: number;
  bpm?: number;
  bpmConfidence?: number;
  bpmConfidenceLevel?: 'low' | 'medium' | 'high';
  beatsSec?: number[];
  firstDownbeatSec?: number;
  key?: string;
  scale?: 'major' | 'minor';
  keyStrength?: number;
  bpmNote?: string;
  keyNote?: string;
  onsetsSec?: number[];
  analyzerVersion: string;
}

export interface Asset {
  id: string;
  name: string;
  kind: AssetKind;
  file: { name: string; mime: string; bytes: number };
  durationSec: number;
  sampleRate: number;
  channels: 1 | 2;
  inbox: boolean;
  createdAt: string;
  origin?: {
    parentAssetId?: string;
    stemType?: 'vocals' | 'drums' | 'bass' | 'other' | 'guitar' | 'piano';
    stemModel?: 'htdemucs' | 'htdemucs_6s';
    sourceRef?: SourceRef;
    capture?: { title: string; url: string; startedAt: string; silent: boolean };
    tempoMatch?: { fromBpm: number; toBpm: number };
    region?: { startSec: number; endSec: number };
  };
  analysis?: Analysis;
  overrides?: { bpm?: number; key?: string; scale?: 'major' | 'minor' };
}

export type PadBank = 'A' | 'B' | 'C' | 'D';
export type PadNum = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16;
export type PadId = `${PadBank}${PadNum}`;

export const PAD_BANKS: readonly PadBank[] = ['A', 'B', 'C', 'D'];
export const PAD_IDS: readonly PadId[] = PAD_BANKS.flatMap((bank) =>
  Array.from({ length: 16 }, (_, idx) => `${bank}${idx + 1}` as PadId),
);

export interface Slice {
  id: string;
  assetId: string;
  startSec: number;
  endSec: number;
  name?: string;
}

export interface Pad {
  id: PadId;
  name?: string;
  region?: { assetId: string; startSec: number; endSec: number };
  random?: { assetId: string };
  gainDb: number;
  pan: number;
  attackMs: number;
  releaseMs: number;
  reverse: boolean;
  mode: 'oneshot' | 'gate' | 'loop';
  poly: boolean;
  chokeGroup: number;
  pitchMode: 'classic' | 'independent';
  semitones: number;
  cents: number;
  speed: number;
}

export interface PadEvent {
  id: string;
  padId: PadId;
  startBeat: number;
  durationBeats?: number;
}

export interface SamplerPattern {
  id: string;
  name: string;
  lengthBars: 1 | 2 | 4 | 8;
  events: PadEvent[];
  quantize: 'off' | '1/4' | '1/8' | '1/16' | '1/32';
  swing: number;
}

export interface SamplerState {
  sourceAssetId?: string;
  slicesByAsset: Record<string, Slice[]>;
  pads: Record<PadId, Pad>;
  patterns: Record<string, SamplerPattern>;
  activePatternId?: string;
  snapToZero: boolean;
  playbackMode?: 'poly' | 'mono';
}

export type BuiltinVoice =
  | 'kick'
  | 'snare'
  | 'clap'
  | 'hatClosed'
  | 'hatOpen'
  | 'tomLow'
  | 'tomHigh'
  | 'rim';

export type RowSource =
  | { kind: 'builtin'; voice: BuiltinVoice; tune: number; decay: number }
  | { kind: 'pad'; padId: PadId }
  | { kind: 'asset'; assetId: string; startSec: number; endSec: number };

export interface SeqRow {
  id: string;
  name: string;
  source: RowSource;
  steps: (0 | 1 | 2)[];
  gainDb: number;
  pan: number;
  mute: boolean;
  solo: boolean;
}

export type DrumKitId = 'acoustic' | 'electronic' | 'hiphop' | 'percussion' | 'empty';

export interface Sequence {
  id: string;
  name: string;
  swing: number;
  lengthBars?: number;
  kitId?: DrumKitId;
  rows: SeqRow[];
}

export interface SequencerState {
  sequences: Record<string, Sequence>;
  activeSequenceId?: string;
}

export interface Note {
  id: string;
  pitch: number;
  startBeat: number;
  durationBeats: number;
  velocity: number;
}

export const BUILTIN_INSTRUMENTS = [
  { id: 'piano', label: 'Grand Piano', category: 'Keys' },
  { id: 'epiano', label: 'Electric Piano', category: 'Keys' },
  { id: 'organ', label: 'Tonewheel Organ', category: 'Keys' },
  { id: 'synth', label: 'Analog Synth', category: 'Synths & Bass' },
  { id: 'bass', label: 'Sub & Analog Bass', category: 'Synths & Bass' },
  { id: 'lead', label: 'Bright Lead', category: 'Synths & Bass' },
  { id: 'pad', label: 'Warm Pad', category: 'Pads & Atmosphere' },
  { id: 'ambient', label: 'Atmospheric Wash', category: 'Pads & Atmosphere' },
  { id: 'pluck', label: 'Crisp Pluck', category: 'Plucks & Mallets' },
  { id: 'marimba', label: 'Warm Marimba', category: 'Plucks & Mallets' },
  { id: 'strings', label: 'Ensemble Strings', category: 'Strings' },
  { id: 'sampler', label: 'Sampler Pads (MIDI)', category: 'Sampler' },
] as const;

export type InstrumentId = (typeof BUILTIN_INSTRUMENTS)[number]['id'];

export interface MidiClip {
  id: string;
  name: string;
  lengthBars: number;
  instrument: InstrumentId;
  gainDb: number;
  notes: Note[];
  sourceAssetId?: string;
  experimental: boolean;
  transcription?: {
    onsetThreshold: number;
    frameThreshold: number;
    minNoteMs: number;
    minHz?: number;
    maxHz?: number;
  };
}

export interface MidiState {
  clips: Record<string, MidiClip>;
  activeClipId?: string;
}

export interface FxChain {
  filter: { enabled: boolean; type: 'lowpass' | 'highpass' | 'bandpass'; freq: number; q: number };
  eq: { enabled: boolean; lowDb: number; midDb: number; highDb: number; lowFreq: number; highFreq: number };
  delay: { enabled: boolean; time: '1/4' | '1/8' | '1/8d' | '1/16'; feedback: number; mix: number };
  reverb: { enabled: boolean; decaySec: number; preDelaySec: number; mix: number };
}

export interface AutomationLane {
  param: 'gain' | 'pan' | 'filterFreq';
  points: { beat: number; value: number }[];
}

export type TrackKind = 'audio' | 'instrument' | 'sequencer' | 'sampler';
export type TrackInstrument = InstrumentId;

export const PROJECT_KEY_ROOTS = [
  'C',
  'C#',
  'D',
  'Eb',
  'E',
  'F',
  'F#',
  'G',
  'Ab',
  'A',
  'Bb',
  'B',
] as const;

export const PROJECT_TIME_SIGS: ReadonlyArray<[number, number]> = [
  [4, 4],
  [3, 4],
  [6, 8],
];

export interface Track {
  id: string;
  name: string;
  color: string;
  kind?: TrackKind;
  instrument?: TrackInstrument;
  midiClipId?: string;
  sequenceId?: string;
  samplerSourceAssetId?: string;
  gainDb: number;
  pan: number;
  mute: boolean;
  solo: boolean;
  fx: FxChain;
  automation: AutomationLane[];
}

export interface Clip {
  id: string;
  trackId: string;
  assetId: string;
  startBeat: number;
  sourceStartSec: number;
  sourceEndSec: number;
  loop: boolean;
  loopLengthBeats?: number;
  gainDb: number;
  fadeInSec: number;
  fadeOutSec: number;
  reverse: boolean;
}

export interface PatternClip {
  id: string;
  trackId: string;
  kind: 'midi' | 'sequence';
  refId: string;
  startBeat: number;
  durationBeats: number;
  loop: boolean;
  offsetBeats?: number;
  gainDb: number;
}

export interface DawState {
  trackOrder: string[];
  tracks: Record<string, Track>;
  clips: Record<string, Clip>;
  patternClips?: Record<string, PatternClip>;
  loopRegion: { enabled: boolean; startBeat: number; endBeat: number };
  masterGainDb: number;
}

export interface Project {
  schemaVersion: 1;
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  bpm: number;
  key?: string;
  scale?: 'major' | 'minor';
  timeSig?: [number, number];
  assets: Record<string, Asset>;
  sampler: SamplerState;
  sequencer: SequencerState;
  midi: MidiState;
  daw: DawState;
}

export const TRACK_COLORS = [
  '#3b82f6',
  '#10b981',
  '#f59e0b',
  '#ef4444',
  '#8b5cf6',
  '#ec4899',
  '#06b6d4',
  '#84cc16',
] as const;

export function createDefaultPad(id: PadId): Pad {
  return {
    id,
    gainDb: 0,
    pan: 0,
    attackMs: 2,
    releaseMs: 10,
    reverse: false,
    mode: 'oneshot',
    poly: false,
    chokeGroup: 0,
    pitchMode: 'classic',
    semitones: 0,
    cents: 0,
    speed: 1,
  };
}

export function createAllPads(): Record<PadId, Pad> {
  const pads = {} as Record<PadId, Pad>;
  for (const id of PAD_IDS) {
    pads[id] = createDefaultPad(id);
  }
  return pads;
}

export function createDefaultFxChain(): FxChain {
  return {
    filter: { enabled: false, type: 'lowpass', freq: 1800, q: 1 },
    eq: { enabled: false, lowDb: 0, midDb: 0, highDb: 0, lowFreq: 250, highFreq: 2500 },
    delay: { enabled: false, time: '1/8', feedback: 0.35, mix: 0.25 },
    reverb: { enabled: false, decaySec: 1.5, preDelaySec: 0.02, mix: 0.25 },
  };
}

export function createDefaultTrack(name = 'Track 1', color: string = TRACK_COLORS[0]): Track {
  return {
    id: nanoid(),
    name,
    color,
    gainDb: 0,
    pan: 0,
    mute: false,
    solo: false,
    fx: createDefaultFxChain(),
    automation: [],
  };
}

export function createDefaultSequence(name = 'Pattern 1'): Sequence {
  const defaultKit: Array<{ name: string; voice: BuiltinVoice }> = [
    { name: 'Kick', voice: 'kick' },
    { name: 'Snare', voice: 'snare' },
    { name: 'Clap', voice: 'clap' },
    { name: 'Closed Hat', voice: 'hatClosed' },
    { name: 'Open Hat', voice: 'hatOpen' },
    { name: 'Low Tom', voice: 'tomLow' },
    { name: 'High Tom', voice: 'tomHigh' },
    { name: 'Rim', voice: 'rim' },
  ];
  return {
    id: nanoid(),
    name,
    swing: 50,
    rows: defaultKit.map((item) => ({
      id: nanoid(),
      name: item.name,
      source: { kind: 'builtin', voice: item.voice, tune: 0, decay: 1 },
      steps: Array.from({ length: 16 }, () => 0 as const),
      gainDb: 0,
      pan: 0,
      mute: false,
      solo: false,
    })),
  };
}

export function createDefaultSamplerPattern(name = 'Pattern 1'): SamplerPattern {
  return {
    id: nanoid(),
    name,
    lengthBars: 2,
    events: [],
    quantize: 'off',
    swing: 50,
  };
}

export function createDefaultProject(name = 'Untitled Project', bpm = 120): Project {
  const now = new Date().toISOString();
  const pattern = createDefaultSamplerPattern('Pattern 1');
  const seq = createDefaultSequence('Sequence 1');
  const track = createDefaultTrack('Track 1', TRACK_COLORS[0]);
  return {
    schemaVersion: SCHEMA_VERSION,
    id: nanoid(),
    name,
    createdAt: now,
    updatedAt: now,
    bpm,
    assets: {},
    sampler: {
      slicesByAsset: {},
      pads: createAllPads(),
      patterns: { [pattern.id]: pattern },
      activePatternId: pattern.id,
      snapToZero: true,
      playbackMode: 'poly',
    },
    sequencer: {
      sequences: { [seq.id]: seq },
      activeSequenceId: seq.id,
    },
    midi: {
      clips: {},
    },
    daw: {
      trackOrder: [track.id],
      tracks: { [track.id]: track },
      clips: {},
      loopRegion: { enabled: false, startBeat: 0, endBeat: 16 },
      masterGainDb: 0,
    },
  };
}

// ---------- Zod validation ----------

const PadIdSchema = z.string().regex(/^[ABCD](?:[1-9]|1[0-6])$/) as z.ZodType<PadId>;

const SourceRefSchema: z.ZodType<SourceRef> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('samplerPattern'), id: z.string() }),
  z.object({ kind: z.literal('sequence'), id: z.string() }),
  z.object({ kind: z.literal('midiClip'), id: z.string() }),
]);

const AnalysisSchema: z.ZodType<Analysis> = z.object({
  status: z.enum(['pending', 'done', 'failed']),
  error: z.string().optional(),
  peakDb: z.number().optional(),
  loudnessLufs: z.number().optional(),
  bpm: z.number().optional(),
  bpmConfidence: z.number().optional(),
  bpmConfidenceLevel: z.enum(['low', 'medium', 'high']).optional(),
  beatsSec: z.array(z.number()).optional(),
  firstDownbeatSec: z.number().optional(),
  key: z.string().optional(),
  scale: z.enum(['major', 'minor']).optional(),
  keyStrength: z.number().optional(),
  bpmNote: z.string().optional(),
  keyNote: z.string().optional(),
  onsetsSec: z.array(z.number()).optional(),
  analyzerVersion: z.string(),
});

const AssetSchema: z.ZodType<Asset> = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  kind: z.enum(['capture', 'import', 'crop', 'stem', 'render', 'resample', 'tempo-match']),
  file: z.object({
    name: z.string().min(1),
    mime: z.string(),
    bytes: z.number().nonnegative(),
  }),
  durationSec: z.number().nonnegative(),
  sampleRate: z.number().positive(),
  channels: z.union([z.literal(1), z.literal(2)]),
  inbox: z.boolean(),
  createdAt: z.string(),
  origin: z
    .object({
      parentAssetId: z.string().optional(),
      stemType: z.enum(['vocals', 'drums', 'bass', 'other', 'guitar', 'piano']).optional(),
      stemModel: z.enum(['htdemucs', 'htdemucs_6s']).optional(),
      sourceRef: SourceRefSchema.optional(),
      capture: z
        .object({
          title: z.string(),
          url: z.string(),
          startedAt: z.string(),
          silent: z.boolean(),
        })
        .optional(),
      tempoMatch: z.object({ fromBpm: z.number(), toBpm: z.number() }).optional(),
      region: z.object({ startSec: z.number(), endSec: z.number() }).optional(),
    })
    .optional(),
  analysis: AnalysisSchema.optional(),
  overrides: z
    .object({
      bpm: z.number().min(MIN_BPM).max(MAX_BPM).optional(),
      key: z.string().optional(),
      scale: z.enum(['major', 'minor']).optional(),
    })
    .optional(),
});

const SliceSchema: z.ZodType<Slice> = z.object({
  id: z.string().min(1),
  assetId: z.string().min(1),
  startSec: z.number().nonnegative(),
  endSec: z.number().nonnegative(),
  name: z.string().optional(),
});

const PadSchema: z.ZodType<Pad> = z.object({
  id: PadIdSchema,
  name: z.string().optional(),
  region: z
    .object({ assetId: z.string(), startSec: z.number().nonnegative(), endSec: z.number().nonnegative() })
    .optional(),
  random: z.object({ assetId: z.string() }).optional(),
  gainDb: z.number(),
  pan: z.number().min(-1).max(1),
  attackMs: z.number().min(0).max(500),
  releaseMs: z.number().min(0).max(2000),
  reverse: z.boolean(),
  mode: z.enum(['oneshot', 'gate', 'loop']),
  poly: z.boolean(),
  chokeGroup: z.number().int().min(0).max(8),
  pitchMode: z.enum(['classic', 'independent']),
  semitones: z.number().min(-24).max(24),
  cents: z.number().min(-50).max(50),
  speed: z.number().min(0.25).max(4),
});

const PadEventSchema: z.ZodType<PadEvent> = z.object({
  id: z.string().min(1),
  padId: PadIdSchema,
  startBeat: z.number().nonnegative(),
  durationBeats: z.number().nonnegative().optional(),
});

const SamplerPatternSchema: z.ZodType<SamplerPattern> = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  lengthBars: z.union([z.literal(1), z.literal(2), z.literal(4), z.literal(8)]),
  events: z.array(PadEventSchema),
  quantize: z.enum(['off', '1/4', '1/8', '1/16', '1/32']),
  swing: z.number().min(50).max(75),
});

const BuiltinVoiceSchema: z.ZodType<BuiltinVoice> = z.enum([
  'kick',
  'snare',
  'clap',
  'hatClosed',
  'hatOpen',
  'tomLow',
  'tomHigh',
  'rim',
]);

const RowSourceSchema: z.ZodType<RowSource> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('builtin'), voice: BuiltinVoiceSchema, tune: z.number(), decay: z.number() }),
  z.object({ kind: z.literal('pad'), padId: PadIdSchema }),
  z.object({
    kind: z.literal('asset'),
    assetId: z.string(),
    startSec: z.number().nonnegative(),
    endSec: z.number().nonnegative(),
  }),
]);

const SeqRowSchema: z.ZodType<SeqRow> = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  source: RowSourceSchema,
  steps: z.array(z.union([z.literal(0), z.literal(1), z.literal(2)])).min(16),
  gainDb: z.number(),
  pan: z.number().min(-1).max(1),
  mute: z.boolean(),
  solo: z.boolean(),
});

const DrumKitIdSchema: z.ZodType<DrumKitId> = z.enum([
  'acoustic',
  'electronic',
  'hiphop',
  'percussion',
  'empty',
]);

const SequenceSchema: z.ZodType<Sequence> = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  swing: z.number().min(50).max(75),
  lengthBars: z.number().int().min(1).max(64).optional(),
  kitId: DrumKitIdSchema.optional(),
  rows: z.array(SeqRowSchema),
});

const NoteSchema: z.ZodType<Note> = z.object({
  id: z.string().min(1),
  pitch: z.number().int().min(0).max(127),
  startBeat: z.number().nonnegative(),
  durationBeats: z.number().positive(),
  velocity: z.number().min(0).max(1),
});

const InstrumentIdSchema: z.ZodType<InstrumentId> = z.enum([
  'piano',
  'epiano',
  'organ',
  'synth',
  'bass',
  'lead',
  'pad',
  'ambient',
  'pluck',
  'marimba',
  'strings',
  'sampler',
]);

const MidiClipSchema: z.ZodType<MidiClip> = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  lengthBars: z.number().int().min(1).max(64),
  instrument: InstrumentIdSchema,
  gainDb: z.number(),
  notes: z.array(NoteSchema),
  sourceAssetId: z.string().optional(),
  experimental: z.boolean(),
  transcription: z
    .object({
      onsetThreshold: z.number(),
      frameThreshold: z.number(),
      minNoteMs: z.number(),
      minHz: z.number().optional(),
      maxHz: z.number().optional(),
    })
    .optional(),
});

const FxChainSchema: z.ZodType<FxChain> = z.object({
  filter: z.object({
    enabled: z.boolean(),
    type: z.enum(['lowpass', 'highpass', 'bandpass']),
    freq: z.number().min(20).max(20000),
    q: z.number().min(0.1).max(20),
  }),
  eq: z.object({
    enabled: z.boolean(),
    lowDb: z.number().min(-12).max(12),
    midDb: z.number().min(-12).max(12),
    highDb: z.number().min(-12).max(12),
    lowFreq: z.number().positive(),
    highFreq: z.number().positive(),
  }),
  delay: z.object({
    enabled: z.boolean(),
    time: z.enum(['1/4', '1/8', '1/8d', '1/16']),
    feedback: z.number().min(0).max(0.9),
    mix: z.number().min(0).max(1),
  }),
  reverb: z.object({
    enabled: z.boolean(),
    decaySec: z.number().min(0.2).max(10),
    preDelaySec: z.number().min(0).max(0.1),
    mix: z.number().min(0).max(1),
  }),
});

const AutomationLaneSchema: z.ZodType<AutomationLane> = z.object({
  param: z.enum(['gain', 'pan', 'filterFreq']),
  points: z.array(z.object({ beat: z.number().nonnegative(), value: z.number() })),
});

const TrackSchema: z.ZodType<Track> = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  color: z.string().min(1),
  kind: z.enum(['audio', 'instrument', 'sequencer', 'sampler']).optional(),
  instrument: InstrumentIdSchema.optional(),
  midiClipId: z.string().min(1).optional(),
  sequenceId: z.string().min(1).optional(),
  samplerSourceAssetId: z.string().min(1).optional(),
  gainDb: z.number(),
  pan: z.number().min(-1).max(1),
  mute: z.boolean(),
  solo: z.boolean(),
  fx: FxChainSchema,
  automation: z.array(AutomationLaneSchema),
});

const PatternClipSchema: z.ZodType<PatternClip> = z.object({
  id: z.string().min(1),
  trackId: z.string().min(1),
  kind: z.enum(['midi', 'sequence']),
  refId: z.string().min(1),
  startBeat: z.number().nonnegative(),
  durationBeats: z.number().positive(),
  loop: z.boolean(),
  offsetBeats: z.number().nonnegative().optional(),
  gainDb: z.number(),
});

const ClipSchema: z.ZodType<Clip> = z.object({
  id: z.string().min(1),
  trackId: z.string().min(1),
  assetId: z.string().min(1),
  startBeat: z.number().nonnegative(),
  sourceStartSec: z.number().nonnegative(),
  sourceEndSec: z.number().nonnegative(),
  loop: z.boolean(),
  loopLengthBeats: z.number().positive().optional(),
  gainDb: z.number(),
  fadeInSec: z.number().min(0.005),
  fadeOutSec: z.number().min(0.005),
  reverse: z.boolean(),
});

export const ProjectSchema: z.ZodType<Project> = z.object({
  schemaVersion: z.literal(1),
  id: z.string().min(1),
  name: z.string().min(1),
  createdAt: z.string(),
  updatedAt: z.string(),
  bpm: z.number().min(MIN_BPM).max(MAX_BPM),
  key: z.string().min(1).optional(),
  scale: z.enum(['major', 'minor']).optional(),
  timeSig: z.tuple([z.number().int().min(1).max(12), z.number().int().min(2).max(16)]).optional(),
  assets: z.record(z.string(), AssetSchema),
  sampler: z.object({
    sourceAssetId: z.string().optional(),
    slicesByAsset: z.record(z.string(), z.array(SliceSchema)),
    pads: z.record(PadIdSchema, PadSchema) as z.ZodType<Record<PadId, Pad>>,
    patterns: z.record(z.string(), SamplerPatternSchema),
    activePatternId: z.string().optional(),
    snapToZero: z.boolean(),
    playbackMode: z.enum(['poly', 'mono']).optional(),
  }),
  sequencer: z.object({
    sequences: z.record(z.string(), SequenceSchema),
    activeSequenceId: z.string().optional(),
  }),
  midi: z.object({
    clips: z.record(z.string(), MidiClipSchema),
    activeClipId: z.string().optional(),
  }),
  daw: z.object({
    trackOrder: z.array(z.string()),
    tracks: z.record(z.string(), TrackSchema),
    clips: z.record(z.string(), ClipSchema),
    patternClips: z.record(z.string(), PatternClipSchema).optional(),
    loopRegion: z.object({
      enabled: z.boolean(),
      startBeat: z.number().nonnegative(),
      endBeat: z.number().nonnegative(),
    }),
    masterGainDb: z.number(),
  }),
});
