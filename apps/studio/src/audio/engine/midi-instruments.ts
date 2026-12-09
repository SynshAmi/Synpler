import { dbToGain } from '../dsp/time.js';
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
  instrument: 'piano' | 'synth';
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

  // Polyphonic subtractive Synth (sawtooth + triangle + lowpass filter + ADSR)
  const freq = 440 * Math.pow(2, (pitch - 69) / 12);
  const osc1 = ctx.createOscillator();
  const osc2 = ctx.createOscillator();
  osc1.type = 'sawtooth';
  osc2.type = 'triangle';
  osc1.frequency.setValueAtTime(freq, when);
  osc2.frequency.setValueAtTime(freq, when);
  osc1.detune.setValueAtTime(6, when);
  osc2.detune.setValueAtTime(-6, when);

  const mix1 = ctx.createGain();
  const mix2 = ctx.createGain();
  mix1.gain.setValueAtTime(0.42, when);
  mix2.gain.setValueAtTime(0.58, when);

  const lpf = ctx.createBiquadFilter();
  lpf.type = 'lowpass';
  lpf.frequency.setValueAtTime(Math.min(18000, Math.max(300, freq * 3 + clampedVel * 2800)), when);
  lpf.Q.setValueAtTime(0.8, when);

  const amp = ctx.createGain();
  const atk = Math.min(0.01, dur * 0.25);
  const dec = Math.min(0.12, dur * 0.5);
  const peakGain = level * 0.45;
  const sustainGain = peakGain * 0.65;
  const rel = 0.14;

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
  instrument: 'piano' | 'synth',
  pitch: number,
  gainDb: number,
  destination: AudioNode,
): Promise<void> {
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
