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
  note?: string;
}

/**
 * Gates Essentia BPM and key estimates against silence, short clips, and low confidence
 * so Synpler never presents fabricated musical metadata.
 */
export function sanitizeMusicAnalysis(raw: RawMusicAnalysis): SanitizedMusicAnalysis {
  if (!Number.isFinite(raw.peakDb) || raw.peakDb <= -50) {
    return { note: 'Audio too quiet to detect BPM or key.' };
  }

  let bpm: number | undefined;
  let bpmConfidence: number | undefined;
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
  }

  let key: string | undefined;
  let scale: 'major' | 'minor' | undefined;
  let keyStrength: number | undefined;
  if (
    raw.durationSec >= 1.0 &&
    raw.key &&
    raw.keyStrength !== undefined &&
    Number.isFinite(raw.keyStrength) &&
    raw.keyStrength >= 0.6
  ) {
    key = raw.key;
    scale = raw.scale === 'minor' ? 'minor' : 'major';
    keyStrength = Math.round(raw.keyStrength * 1000) / 1000;
  }

  const notes: string[] = [];
  if (bpm === undefined) {
    notes.push(
      raw.durationSec < 2.0
        ? 'Clip under 2s — too short to detect BPM.'
        : 'No steady beat detected for BPM.',
    );
  }
  if (key === undefined) {
    notes.push('No clear musical key detected.');
  }

  return {
    bpm,
    bpmConfidence,
    key,
    scale,
    keyStrength,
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
