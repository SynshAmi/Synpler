import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SAMPLE_RATE = 48000;
const GENERATED_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  'generated',
);

export function encodeWavPcm16(channels: Float32Array[], sampleRate = SAMPLE_RATE): Buffer {
  const numChannels = channels.length;
  const numFrames = channels[0]?.length ?? 0;
  const bytesPerSample = 2;
  const dataSize = numFrames * numChannels * bytesPerSample;
  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * numChannels * bytesPerSample, 28);
  buffer.writeUInt16LE(numChannels * bytesPerSample, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const sample = Math.max(-1, Math.min(1, channels[ch]?.[i] ?? 0));
      const int16 = sample < 0 ? Math.round(sample * 32768) : Math.round(sample * 32767);
      buffer.writeInt16LE(int16, offset);
      offset += 2;
    }
  }
  return buffer;
}

function makeStereo(lengthFrames: number): [Float32Array, Float32Array] {
  return [new Float32Array(lengthFrames), new Float32Array(lengthFrames)];
}

function addMono(channels: [Float32Array, Float32Array], index: number, val: number): void {
  if (index < 0 || index >= channels[0].length) return;
  channels[0][index] = (channels[0][index] ?? 0) + val;
  channels[1][index] = (channels[1][index] ?? 0) + val;
}

function addClick(
  channels: [Float32Array, Float32Array],
  startFrame: number,
  freqHz: number,
  amp = 0.7,
): void {
  const len = Math.floor(0.025 * SAMPLE_RATE);
  for (let i = 0; i < len; i++) {
    const t = i / SAMPLE_RATE;
    const env = Math.exp(-t * 140);
    const s = Math.sin(2 * Math.PI * freqHz * t) * env * amp;
    addMono(channels, startFrame + i, s);
  }
}

export function generateClickTrack(bpm: number, bars = 16): Buffer {
  const beats = bars * 4;
  const secPerBeat = 60 / bpm;
  const totalFrames = Math.ceil(beats * secPerBeat * SAMPLE_RATE);
  const channels = makeStereo(totalFrames);

  for (let beat = 0; beat < beats; beat++) {
    const frame = Math.round(beat * secPerBeat * SAMPLE_RATE);
    const isDownbeat = beat % 4 === 0;
    addClick(channels, frame, isDownbeat ? 1500 : 1000, isDownbeat ? 0.8 : 0.55);
  }
  return encodeWavPcm16(channels);
}

export interface DrumHit {
  timeSec: number;
  kind: 'kick' | 'snare' | 'hat';
}

export function generateDrumLoop(bpm = 100, bars = 4): { wav: Buffer; hits: DrumHit[] } {
  const secPerBeat = 60 / bpm;
  const totalBeats = bars * 4;
  const totalFrames = Math.ceil(totalBeats * secPerBeat * SAMPLE_RATE);
  const channels = makeStereo(totalFrames);
  const hits: DrumHit[] = [];

  // Deterministic PRNG for snare/hat noise
  let seed = 0x12345678;
  const rand = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff - 0.5;
  };

  const addKick = (startFrame: number) => {
    const len = Math.floor(0.18 * SAMPLE_RATE);
    for (let i = 0; i < len; i++) {
      const t = i / SAMPLE_RATE;
      const freq = 50 + 110 * Math.exp(-t * 35);
      const env = Math.exp(-t * 14);
      addMono(channels, startFrame + i, Math.sin(2 * Math.PI * freq * t) * env * 0.85);
    }
  };

  const addSnare = (startFrame: number) => {
    const len = Math.floor(0.15 * SAMPLE_RATE);
    for (let i = 0; i < len; i++) {
      const t = i / SAMPLE_RATE;
      const env = Math.exp(-t * 22);
      const body = Math.sin(2 * Math.PI * 190 * t) * 0.4;
      const noise = rand() * 0.8;
      addMono(channels, startFrame + i, (body + noise) * env * 0.7);
    }
  };

  const addHat = (startFrame: number) => {
    const len = Math.floor(0.05 * SAMPLE_RATE);
    for (let i = 0; i < len; i++) {
      const t = i / SAMPLE_RATE;
      const env = Math.exp(-t * 75);
      const metallic = Math.sin(2 * Math.PI * 6200 * t) * 0.3 + rand() * 0.7;
      addMono(channels, startFrame + i, metallic * env * 0.35);
    }
  };

  for (let bar = 0; bar < bars; bar++) {
    for (let step = 0; step < 8; step++) {
      const beatPos = bar * 4 + step * 0.5;
      const timeSec = beatPos * secPerBeat;
      const frame = Math.round(timeSec * SAMPLE_RATE);
      if (step === 0 || step === 4 || step === 5) {
        addKick(frame);
        hits.push({ timeSec, kind: 'kick' });
      } else if (step === 2 || step === 6) {
        addSnare(frame);
        hits.push({ timeSec, kind: 'snare' });
      } else {
        addHat(frame);
        hits.push({ timeSec, kind: 'hat' });
      }
    }
  }

  return { wav: encodeWavPcm16(channels), hits };
}

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function generateChordProgression(chordsMidi: number[][], secPerChord = 2): Buffer {
  const totalFrames = Math.ceil(chordsMidi.length * secPerChord * SAMPLE_RATE);
  const channels = makeStereo(totalFrames);

  chordsMidi.forEach((chord, idx) => {
    const startFrame = Math.round(idx * secPerChord * SAMPLE_RATE);
    const lenFrames = Math.round(secPerChord * SAMPLE_RATE);
    for (let i = 0; i < lenFrames; i++) {
      const t = i / SAMPLE_RATE;
      const fadeIn = Math.min(1, t / 0.02);
      const fadeOut = Math.min(1, (secPerChord - t) / 0.04);
      const env = fadeIn * fadeOut;
      let sum = 0;
      for (const note of chord) {
        sum += Math.sin(2 * Math.PI * midiToHz(note) * t);
      }
      addMono(channels, startFrame + i, (sum / chord.length) * env * 0.5);
    }
  });

  return encodeWavPcm16(channels);
}

export function generateSine(freqHz = 440, durationSec = 4, amp = 0.5): Buffer {
  const totalFrames = Math.ceil(durationSec * SAMPLE_RATE);
  const channels = makeStereo(totalFrames);
  for (let i = 0; i < totalFrames; i++) {
    const t = i / SAMPLE_RATE;
    const env = Math.min(1, t / 0.01) * Math.min(1, (durationSec - t) / 0.01);
    addMono(channels, i, Math.sin(2 * Math.PI * freqHz * t) * amp * env);
  }
  return encodeWavPcm16(channels);
}

export interface MelodyNote {
  midi: number;
  startSec: number;
  durationSec: number;
}

export function generateMelody(): { wav: Buffer; notes: MelodyNote[] } {
  const notes: MelodyNote[] = [
    { midi: 60, startSec: 0.0, durationSec: 0.45 }, // C4
    { midi: 62, startSec: 0.5, durationSec: 0.45 }, // D4
    { midi: 64, startSec: 1.0, durationSec: 0.45 }, // E4
    { midi: 67, startSec: 1.5, durationSec: 0.45 }, // G4
    { midi: 69, startSec: 2.0, durationSec: 0.45 }, // A4
    { midi: 67, startSec: 2.5, durationSec: 0.45 }, // G4
    { midi: 64, startSec: 3.0, durationSec: 0.45 }, // E4
    { midi: 60, startSec: 3.5, durationSec: 0.9 },  // C4
  ];
  const totalSec = 4.6;
  const channels = makeStereo(Math.ceil(totalSec * SAMPLE_RATE));

  for (const n of notes) {
    const startFrame = Math.round(n.startSec * SAMPLE_RATE);
    const lenFrames = Math.round(n.durationSec * SAMPLE_RATE);
    const hz = midiToHz(n.midi);
    for (let i = 0; i < lenFrames; i++) {
      const t = i / SAMPLE_RATE;
      const env = Math.min(1, t / 0.01) * Math.min(1, (n.durationSec - t) / 0.02);
      addMono(channels, startFrame + i, Math.sin(2 * Math.PI * hz * t) * 0.6 * env);
    }
  }
  return { wav: encodeWavPcm16(channels), notes };
}

export function generateSilence(durationSec = 5): Buffer {
  return encodeWavPcm16(makeStereo(Math.ceil(durationSec * SAMPLE_RATE)));
}

export function generateLongPerfFile(durationSec = 600): Buffer {
  const totalFrames = Math.ceil(durationSec * SAMPLE_RATE);
  const channels = makeStereo(totalFrames);
  let seed = 0xdeadbeef;
  for (let i = 0; i < totalFrames; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const noise = (seed / 0xffffffff - 0.5) * 0.05;
    channels[0][i] = noise;
    channels[1][i] = noise;
  }
  const secPerBeat = 0.5; // 120 BPM
  for (let t = 0; t < durationSec; t += secPerBeat) {
    addClick(channels, Math.round(t * SAMPLE_RATE), 1000, 0.5);
  }
  return encodeWavPcm16(channels);
}

export function generateAllFixtures(includeLong = false): void {
  fs.mkdirSync(GENERATED_DIR, { recursive: true });

  for (const bpm of [90, 120, 140]) {
    fs.writeFileSync(path.join(GENERATED_DIR, `click-${bpm}bpm.wav`), generateClickTrack(bpm, 16));
  }

  const drumLoop = generateDrumLoop(100, 4);
  fs.writeFileSync(path.join(GENERATED_DIR, 'drum-loop-100bpm.wav'), drumLoop.wav);
  fs.writeFileSync(
    path.join(GENERATED_DIR, 'drum-loop-100bpm.json'),
    JSON.stringify({ bpm: 100, bars: 4, hits: drumLoop.hits }, null, 2),
  );

  // C major: I (C) - IV (F) - V (G) - I (C)
  fs.writeFileSync(
    path.join(GENERATED_DIR, 'chords-c-major.wav'),
    generateChordProgression([
      [60, 64, 67],
      [65, 69, 72],
      [67, 71, 74],
      [60, 64, 67],
    ]),
  );

  // A minor: i (Am) - iv (Dm) - v (Em) - i (Am)
  fs.writeFileSync(
    path.join(GENERATED_DIR, 'chords-a-minor.wav'),
    generateChordProgression([
      [57, 60, 64],
      [62, 65, 69],
      [64, 67, 71],
      [57, 60, 64],
    ]),
  );

  fs.writeFileSync(path.join(GENERATED_DIR, 'sine-440hz-4s.wav'), generateSine(440, 4));

  const melody = generateMelody();
  fs.writeFileSync(path.join(GENERATED_DIR, 'melody-sine.wav'), melody.wav);
  fs.writeFileSync(
    path.join(GENERATED_DIR, 'melody-sine.json'),
    JSON.stringify({ notes: melody.notes }, null, 2),
  );

  fs.writeFileSync(path.join(GENERATED_DIR, 'silence-5s.wav'), generateSilence(5));

  if (includeLong) {
    fs.writeFileSync(path.join(GENERATED_DIR, 'long-10min.wav'), generateLongPerfFile(600));
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const includeLong = process.argv.includes('--with-long');
  generateAllFixtures(includeLong);
  console.log(`Generated fixtures in ${GENERATED_DIR}${includeLong ? ' (including 10-min)' : ''}`);
}
