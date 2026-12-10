export const STAGED_CAPTURE_DIR = 'staged-captures' as const;
export const STAGED_CAPTURE_STORAGE_KEY = 'synplerStagedCapture' as const;
export const STUDIO_HANDOFF_STORAGE_KEY = 'synplerPendingHandoff' as const;
export const STUDIO_IDB_NAME = 'synpler' as const;
export const STUDIO_IDB_VERSION = 1 as const;

export type RecordingPhase = 'idle' | 'countdown' | 'recording' | 'result';

export interface StagedCaptureResult {
  captureId: string;
  title: string;
  url: string;
  startedAt: string;
  durationSec: number;
  sampleRate: number;
  channels: 1 | 2;
  bytes: number;
  silent: boolean;
  waveformBars: number[];
  bpm?: number;
  bpmConfidence?: number;
  key?: string;
  scale?: 'major' | 'minor';
  keyStrength?: number;
  analysisStatus: 'pending' | 'done' | 'failed';
  analysisNote?: string;
  edited?: boolean;
}

export interface StudioHandoffRequest {
  captureId: string;
  mode: 'new' | 'existing';
  projectId?: string;
  projectName?: string;
  requestedAt: string;
}

export interface StudioProjectSummaryLite {
  id: string;
  name: string;
  updatedAt: string;
  assetCount: number;
}

export interface RawMusicAnalysis {
  peakDb: number;
  rmsDb?: number;
  tonalFraction?: number;
  durationSec: number;
  bpm?: number;
  bpmConfidence?: number;
  beatCount?: number;
  key?: string;
  scale?: 'major' | 'minor';
  keyStrength?: number;
}

export interface SanitizedMusicAnalysis {
  bpm?: number;
  bpmConfidence?: number;
  key?: string;
  scale?: 'major' | 'minor';
  keyStrength?: number;
  bpmNote?: string;
  keyNote?: string;
  note?: string;
}

export interface PcmTonalityMetrics {
  rmsDb: number;
  activeFraction: number;
  tonalFraction: number;
}

/**
 * Computes sustained RMS energy and periodic pitch autocorrelation across sampled frames
 * so drums, clicks, noise, and silence are separated from pitched musical recordings.
 */
export function computePcmTonalityMetrics(
  pcmMono: Float32Array,
  sampleRate: number,
  windowCount = 24,
): PcmTonalityMetrics {
  if (pcmMono.length === 0 || sampleRate <= 0) {
    return { rmsDb: -120, activeFraction: 0, tonalFraction: 0 };
  }

  let rmsSumSq = 0;
  for (let i = 0; i < pcmMono.length; i++) {
    const v = pcmMono[i]!;
    rmsSumSq += v * v;
  }
  const overallRms = Math.sqrt(rmsSumSq / pcmMono.length);
  const rmsDb = overallRms <= 1e-10 ? -120 : Math.round(20 * Math.log10(overallRms) * 100) / 100;

  const frameLen = Math.min(2048, pcmMono.length);
  if (frameLen < 64) {
    return { rmsDb, activeFraction: overallRms > 0.008 ? 1 : 0, tonalFraction: 0 };
  }

  const samples = Math.max(1, Math.min(windowCount, Math.floor(pcmMono.length / frameLen) || 1));
  const step = Math.max(frameLen, Math.floor((pcmMono.length - frameLen) / samples));
  const minLag = Math.max(8, Math.floor(sampleRate / 1200));
  const maxLag = Math.min(frameLen >> 1, Math.floor(sampleRate / 50));

  let checkedFrames = 0;
  let activeFrames = 0;
  let tonalFrames = 0;

  for (let off = 0; off + frameLen <= pcmMono.length && checkedFrames < samples; off += step) {
    checkedFrames++;
    let e = 0;
    for (let j = 0; j < frameLen; j++) {
      const x = pcmMono[off + j]!;
      e += x * x;
    }
    const frameRms = Math.sqrt(e / frameLen);
    if (frameRms <= 0.008) continue;

    activeFrames++;
    let bestCorr = 0;
    for (let lag = minLag; lag <= maxLag; lag++) {
      let dot = 0;
      let normA = 0;
      let normB = 0;
      for (let j = 0; j < frameLen - maxLag; j += 2) {
        const x = pcmMono[off + j]!;
        const y = pcmMono[off + j + lag]!;
        dot += x * y;
        normA += x * x;
        normB += y * y;
      }
      const denom = Math.sqrt(normA * normB);
      if (denom > 1e-8) {
        const corr = dot / denom;
        if (corr > bestCorr) bestCorr = corr;
      }
    }
    if (bestCorr >= 0.55) tonalFrames++;
  }

  return {
    rmsDb,
    activeFraction: checkedFrames > 0 ? activeFrames / checkedFrames : 0,
    tonalFraction: checkedFrames > 0 ? tonalFrames / checkedFrames : 0,
  };
}

/**
 * Gates Essentia BPM and key estimates against silence, short clips, non-tonal percussion,
 * and low confidence so Synpler never presents fabricated musical metadata.
 */
export function sanitizeMusicAnalysis(raw: RawMusicAnalysis): SanitizedMusicAnalysis {
  if (
    !Number.isFinite(raw.peakDb) ||
    raw.peakDb <= -50 ||
    (raw.rmsDb !== undefined && (!Number.isFinite(raw.rmsDb) || raw.rmsDb <= -62))
  ) {
    const msg = 'Audio too quiet to detect BPM or key.';
    return { bpmNote: msg, keyNote: msg, note: msg };
  }

  let bpm: number | undefined;
  let bpmConfidence: number | undefined;
  let bpmNote: string | undefined;
  const hasSteadyBeats = raw.beatCount === undefined || raw.beatCount >= 3;
  if (
    raw.durationSec >= 2.0 &&
    raw.bpm !== undefined &&
    Number.isFinite(raw.bpm) &&
    raw.bpm >= 40 &&
    raw.bpm <= 220 &&
    raw.bpmConfidence !== undefined &&
    Number.isFinite(raw.bpmConfidence) &&
    raw.bpmConfidence >= 0.8 &&
    hasSteadyBeats
  ) {
    bpm = Math.round(raw.bpm * 10) / 10;
    bpmConfidence = Math.round(raw.bpmConfidence * 1000) / 1000;
  } else {
    bpmNote =
      raw.durationSec < 2.0
        ? 'Clip under 2s — too short to detect BPM.'
        : 'No steady beat detected for BPM.';
  }

  let key: string | undefined;
  let scale: 'major' | 'minor' | undefined;
  let keyStrength: number | undefined;
  let keyNote: string | undefined;
  const hasHarmonicContent = raw.tonalFraction === undefined || raw.tonalFraction >= 0.42;
  if (
    raw.durationSec >= 1.0 &&
    hasHarmonicContent &&
    raw.key &&
    raw.keyStrength !== undefined &&
    Number.isFinite(raw.keyStrength) &&
    raw.keyStrength >= 0.58
  ) {
    key = raw.key;
    scale = raw.scale === 'minor' ? 'minor' : 'major';
    keyStrength = Math.round(raw.keyStrength * 1000) / 1000;
  } else if (raw.durationSec < 1.0) {
    keyNote = 'Clip under 1s — too short to detect musical key.';
  } else if (!hasHarmonicContent) {
    keyNote = 'Percussive or unpitched audio — no musical key detected.';
  } else {
    keyNote = 'No clear musical key detected.';
  }

  const notes = [bpmNote, keyNote].filter((n): n is string => Boolean(n));
  return {
    bpm,
    bpmConfidence,
    key,
    scale,
    keyStrength,
    bpmNote,
    keyNote,
    note: notes.length > 0 ? notes.join(' ') : undefined,
  };
}

/**
 * Downsamples stereo/mono PCM audio into normalized [0..1] amplitude bars for lightweight UI rendering.
 */
export function computeWaveformBars(
  left: Float32Array,
  right?: Float32Array,
  barCount = 96,
): number[] {
  const count = Math.max(1, Math.min(256, Math.round(barCount)));
  const len = left.length;
  if (len === 0) return new Array<number>(count).fill(0);

  const out = new Array<number>(count);
  const step = len / count;
  for (let b = 0; b < count; b++) {
    const start = Math.floor(b * step);
    const end = Math.max(start + 1, Math.floor((b + 1) * step));
    const stride = Math.max(1, Math.floor((end - start) / 64));
    let peak = 0;
    for (let i = start; i < end && i < len; i += stride) {
      const al = Math.abs(left[i]!);
      const ar = right && i < right.length ? Math.abs(right[i]!) : 0;
      const m = al > ar ? al : ar;
      if (m > peak) peak = m;
    }
    out[b] = Number(Math.min(1, peak).toFixed(4));
  }
  return out;
}

/**
 * Encodes Float32 stereo (or mono mirrored to stereo) channels into a standard PCM16 WAV byte array.
 */
export function encodePcm16StereoWav(
  left: Float32Array,
  right: Float32Array | undefined,
  sampleRate: number,
): Uint8Array {
  const frames = left.length;
  const channels = 2;
  const dataBytes = frames * channels * 2;
  const out = new Uint8Array(44 + dataBytes);
  const view = new DataView(out.buffer);

  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[off + i] = s.charCodeAt(i);
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);

  const pcm = new Int16Array(out.buffer, 44);
  const rArr = right ?? left;
  for (let i = 0; i < frames; i++) {
    const l = Math.max(-1, Math.min(1, left[i]!));
    const r = Math.max(-1, Math.min(1, rArr[i] ?? left[i]!));
    pcm[i * 2] = l < 0 ? Math.round(l * 32768) : Math.round(l * 32767);
    pcm[i * 2 + 1] = r < 0 ? Math.round(r * 32768) : Math.round(r * 32767);
  }
  return out;
}
