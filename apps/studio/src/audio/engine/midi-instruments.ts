import { dbToGain } from '../dsp/time.js';
import type { InstrumentId } from '../../state/schema.js';
import { ensureAudioContextRunning } from './context.js';

export const MAX_MIDI_VOICES = 32;

const SALAMANDER_SAMPLES: ReadonlyArray<{ midi: number; file: string }> = [
  { midi: 21, file: 'A0.mp3' },
  { midi: 24, file: 'C1.mp3' },
  { midi: 30, file: 'Fs1.mp3' },
  { midi: 36, file: 'C2.mp3' },
  { midi: 42, file: 'Fs2.mp3' },
  { midi: 48, file: 'C3.mp3' },
  { midi: 54, file: 'Fs3.mp3' },
  { midi: 60, file: 'C4.mp3' },
  { midi: 66, file: 'Fs4.mp3' },
  { midi: 69, file: 'A4.mp3' },
  { midi: 72, file: 'C5.mp3' },
  { midi: 78, file: 'Fs5.mp3' },
  { midi: 84, file: 'C6.mp3' },
  { midi: 90, file: 'Fs6.mp3' },
  { midi: 96, file: 'C7.mp3' },
];

const decodedSampleCache = new Map<string, AudioBuffer>();
let loadingPromise: Promise<Map<number, AudioBuffer>> | null = null;

export async function loadPianoSampleBuffers(
  ctx: BaseAudioContext,
): Promise<Map<number, AudioBuffer>> {
  if (decodedSampleCache.size === SALAMANDER_SAMPLES.length) {
    const out = new Map<number, AudioBuffer>();
    for (const s of SALAMANDER_SAMPLES) {
      const buf = decodedSampleCache.get(s.file);
      if (buf) out.set(s.midi, buf);
    }
    return out;
  }

  if (!loadingPromise) {
    loadingPromise = (async () => {
      const map = new Map<number, AudioBuffer>();
      await Promise.all(
        SALAMANDER_SAMPLES.map(async (sample) => {
          try {
            const res = await fetch(`/instruments/piano/${sample.file}`);
            if (!res.ok) return;
            const arr = await res.arrayBuffer();
            const buf = await ctx.decodeAudioData(arr);
            decodedSampleCache.set(sample.file, buf);
            map.set(sample.midi, buf);
          } catch {
            // Skip unavailable sample cleanly
          }
        }),
      );
      return map;
    })().finally(() => {
      loadingPromise = null;
    });
  }

  return loadingPromise;
}

function findNearestPianoSample(
  pitch: number,
  buffers: Map<number, AudioBuffer>,
): { refMidi: number; buffer: AudioBuffer } | null {
  let bestMidi = -1;
  let bestDist = Infinity;
  for (const midi of buffers.keys()) {
    const dist = Math.abs(midi - pitch);
    if (dist < bestDist) {
      bestDist = dist;
      bestMidi = midi;
    }
  }
  if (bestMidi < 0) return null;
  const buf = buffers.get(bestMidi);
  return buf ? { refMidi: bestMidi, buffer: buf } : null;
}

export interface MidiLiveVoice {
  stopAt: (when: number) => void;
}

function registerAndStealVoice(
  activeVoices: MidiLiveVoice[] | undefined,
  voice: MidiLiveVoice,
  when: number,
): void {
  if (!activeVoices) return;
  while (activeVoices.length >= MAX_MIDI_VOICES) {
    const oldest = activeVoices.shift();
    oldest?.stopAt(when);
  }
  activeVoices.push(voice);
}

export function scheduleMidiNote(params: {
  ctx: BaseAudioContext;
  destination: AudioNode;
  instrument: InstrumentId;
  pitch: number;
  velocity: number;
  gainDb: number;
  when: number;
  durationSec: number;
  pianoBuffers?: Map<number, AudioBuffer>;
  activeVoices?: MidiLiveVoice[];
}): void {
  const {
    ctx,
    destination,
    instrument,
    pitch,
    velocity,
    gainDb,
    when,
    durationSec,
    pianoBuffers,
    activeVoices,
  } = params;

  const clampedVel = Math.max(0.05, Math.min(1, velocity));
  const dur = Math.max(0.03, durationSec);
  const level = clampedVel * dbToGain(gainDb);

  if (instrument === 'piano' && pianoBuffers && pianoBuffers.size > 0) {
    const nearest = findNearestPianoSample(pitch, pianoBuffers);
    if (nearest) {
      const src = ctx.createBufferSource();
      src.buffer = nearest.buffer;
      src.playbackRate.setValueAtTime(Math.pow(2, (pitch - nearest.refMidi) / 12), when);

      const amp = ctx.createGain();
      const releaseSec = 0.16;
      amp.gain.setValueAtTime(0, when);
      amp.gain.linearRampToValueAtTime(level * 0.9, when + 0.004);
      amp.gain.setValueAtTime(level * 0.9, when + dur);
      amp.gain.linearRampToValueAtTime(0, when + dur + releaseSec);

      src.connect(amp);
      amp.connect(destination);
      src.start(when);
      src.stop(when + dur + releaseSec + 0.02);

      registerAndStealVoice(
        activeVoices,
        {
          stopAt: (fadeWhen) => {
            try {
              amp.gain.cancelScheduledValues(fadeWhen);
              amp.gain.setValueAtTime(level * 0.4, fadeWhen);
              amp.gain.linearRampToValueAtTime(0, fadeWhen + 0.006);
              src.stop(fadeWhen + 0.01);
            } catch {
              // Already stopped
            }
          },
        },
        when,
      );
      return;
    }
  }

  interface SynthPreset {
    w1: OscillatorType;
    w2: OscillatorType;
    detune: number;
    ratio2: number;
    mix1: number;
    mix2: number;
    lpfBase: number;
    lpfPeak: number;
    q: number;
    atk: number;
    dec: number;
    sustain: number;
    rel: number;
    levelScale: number;
  }

  const freq = 440 * Math.pow(2, (pitch - 69) / 12);
  const presets: Record<Exclude<InstrumentId, 'sampler'>, SynthPreset> = {
    piano: {
      w1: 'triangle',
      w2: 'sine',
      detune: 3,
      ratio2: 2,
      mix1: 0.72,
      mix2: 0.25,
      lpfBase: freq * 4,
      lpfPeak: Math.min(14000, freq * 6 + clampedVel * 2200),
      q: 0.6,
      atk: 0.004,
      dec: 0.28,
      sustain: 0.35,
      rel: 0.22,
      levelScale: 0.52,
    },
    epiano: {
      w1: 'sine',
      w2: 'triangle',
      detune: 2,
      ratio2: 4,
      mix1: 0.8,
      mix2: 0.22,
      lpfBase: Math.max(500, freq * 3.5),
      lpfPeak: Math.min(9000, freq * 7 + clampedVel * 2000),
      q: 0.7,
      atk: 0.005,
      dec: 0.22,
      sustain: 0.48,
      rel: 0.26,
      levelScale: 0.56,
    },
    organ: {
      w1: 'sine',
      w2: 'triangle',
      detune: 4,
      ratio2: 2,
      mix1: 0.65,
      mix2: 0.35,
      lpfBase: 4800,
      lpfPeak: 5400,
      q: 0.5,
      atk: 0.008,
      dec: 0.04,
      sustain: 0.92,
      rel: 0.06,
      levelScale: 0.46,
    },
    synth: {
      w1: 'sawtooth',
      w2: 'triangle',
      detune: 6,
      ratio2: 1,
      mix1: 0.42,
      mix2: 0.58,
      lpfBase: Math.max(300, freq * 2.5),
      lpfPeak: Math.min(18000, Math.max(300, freq * 3 + clampedVel * 2800)),
      q: 0.8,
      atk: 0.01,
      dec: 0.12,
      sustain: 0.65,
      rel: 0.14,
      levelScale: 0.45,
    },
    bass: {
      w1: 'sawtooth',
      w2: 'sine',
      detune: 4,
      ratio2: 0.5,
      mix1: 0.48,
      mix2: 0.72,
      lpfBase: Math.max(180, freq * 1.6),
      lpfPeak: Math.min(3400, freq * 4.5 + clampedVel * 1200),
      q: 1.4,
      atk: 0.004,
      dec: 0.14,
      sustain: 0.55,
      rel: 0.09,
      levelScale: 0.55,
    },
    lead: {
      w1: 'sawtooth',
      w2: 'square',
      detune: 9,
      ratio2: 1,
      mix1: 0.55,
      mix2: 0.38,
      lpfBase: Math.max(600, freq * 3),
      lpfPeak: Math.min(16000, freq * 6 + clampedVel * 3200),
      q: 1.6,
      atk: 0.012,
      dec: 0.1,
      sustain: 0.78,
      rel: 0.16,
      levelScale: 0.4,
    },
    pad: {
      w1: 'sawtooth',
      w2: 'triangle',
      detune: 11,
      ratio2: 1,
      mix1: 0.46,
      mix2: 0.54,
      lpfBase: 1100,
      lpfPeak: 2200 + clampedVel * 900,
      q: 0.7,
      atk: Math.min(0.24, Math.max(0.05, dur * 0.45)),
      dec: 0.2,
      sustain: 0.78,
      rel: 0.45,
      levelScale: 0.38,
    },
    ambient: {
      w1: 'sine',
      w2: 'triangle',
      detune: 8,
      ratio2: 1.5,
      mix1: 0.62,
      mix2: 0.38,
      lpfBase: 900,
      lpfPeak: 2600 + clampedVel * 1000,
      q: 0.6,
      atk: Math.min(0.35, Math.max(0.08, dur * 0.5)),
      dec: 0.25,
      sustain: 0.72,
      rel: 0.6,
      levelScale: 0.4,
    },
    pluck: {
      w1: 'triangle',
      w2: 'sawtooth',
      detune: 5,
      ratio2: 1,
      mix1: 0.55,
      mix2: 0.45,
      lpfBase: Math.max(300, freq * 1.4),
      lpfPeak: Math.min(12000, freq * 8 + clampedVel * 2500),
      q: 1.1,
      atk: 0.002,
      dec: Math.min(0.22, dur * 0.8),
      sustain: 0.12,
      rel: 0.14,
      levelScale: 0.5,
    },
    marimba: {
      w1: 'sine',
      w2: 'sine',
      detune: 0,
      ratio2: 4,
      mix1: 0.84,
      mix2: 0.22,
      lpfBase: Math.max(500, freq * 2.5),
      lpfPeak: Math.min(8000, freq * 6),
      q: 0.5,
      atk: 0.002,
      dec: Math.min(0.24, dur * 0.85),
      sustain: 0.08,
      rel: 0.12,
      levelScale: 0.58,
    },
    strings: {
      w1: 'sawtooth',
      w2: 'sawtooth',
      detune: 12,
      ratio2: 1,
      mix1: 0.5,
      mix2: 0.5,
      lpfBase: 1600,
      lpfPeak: 3000 + clampedVel * 1200,
      q: 0.65,
      atk: Math.min(0.16, Math.max(0.03, dur * 0.35)),
      dec: 0.15,
      sustain: 0.82,
      rel: 0.34,
      levelScale: 0.36,
    },
  };

  if (instrument === 'sampler') return;
  const p = presets[instrument] ?? presets.synth;

  const osc1 = ctx.createOscillator();
  const osc2 = ctx.createOscillator();
  osc1.type = p.w1;
  osc2.type = p.w2;
  osc1.frequency.setValueAtTime(freq, when);
  osc2.frequency.setValueAtTime(freq * p.ratio2, when);
  osc1.detune.setValueAtTime(p.detune, when);
  osc2.detune.setValueAtTime(-p.detune, when);

  const mix1 = ctx.createGain();
  const mix2 = ctx.createGain();
  mix1.gain.setValueAtTime(p.mix1, when);
  mix2.gain.setValueAtTime(p.mix2, when);

  const lpf = ctx.createBiquadFilter();
  lpf.type = 'lowpass';
  lpf.frequency.setValueAtTime(p.lpfPeak, when);
  lpf.frequency.exponentialRampToValueAtTime(Math.max(80, p.lpfBase), when + Math.max(0.04, p.dec));
  lpf.Q.setValueAtTime(p.q, when);

  const amp = ctx.createGain();
  const atk = Math.min(p.atk, dur * 0.45);
  const dec = Math.min(p.dec, Math.max(0.02, dur - atk));
  const peakGain = level * p.levelScale;
  const sustainGain = peakGain * p.sustain;
  const rel = p.rel;

  amp.gain.setValueAtTime(0, when);
  amp.gain.linearRampToValueAtTime(peakGain, when + atk);
  amp.gain.linearRampToValueAtTime(sustainGain, when + atk + dec);
  amp.gain.setValueAtTime(sustainGain, when + dur);
  amp.gain.linearRampToValueAtTime(0, when + dur + rel);

  osc1.connect(mix1);
  osc2.connect(mix2);
  mix1.connect(lpf);
  mix2.connect(lpf);
  lpf.connect(amp);
  amp.connect(destination);

  osc1.start(when);
  osc2.start(when);
  osc1.stop(when + dur + rel + 0.02);
  osc2.stop(when + dur + rel + 0.02);

  registerAndStealVoice(
    activeVoices,
    {
      stopAt: (fadeWhen) => {
        try {
          amp.gain.cancelScheduledValues(fadeWhen);
          amp.gain.setValueAtTime(sustainGain, fadeWhen);
          amp.gain.linearRampToValueAtTime(0, fadeWhen + 0.006);
          osc1.stop(fadeWhen + 0.01);
          osc2.stop(fadeWhen + 0.01);
        } catch {
          // Already stopped
        }
      },
    },
    when,
  );
}

const auditionVoices: MidiLiveVoice[] = [];

export async function auditionMidiKey(
  instrument: InstrumentId,
  pitch: number,
  gainDb: number,
  destination: AudioNode,
): Promise<void> {
  if (instrument === 'sampler') return;
  const ctx = await ensureAudioContextRunning();
  const pianoBuffers =
    instrument === 'piano' ? await loadPianoSampleBuffers(ctx) : undefined;
  scheduleMidiNote({
    ctx,
    destination,
    instrument,
    pitch,
    velocity: 0.85,
    gainDb,
    when: ctx.currentTime + 0.005,
    durationSec: 0.35,
    pianoBuffers,
    activeVoices: auditionVoices,
  });
}
