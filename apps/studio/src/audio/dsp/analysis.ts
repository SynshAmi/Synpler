export type BpmConfidenceLevel = 'low' | 'medium' | 'high';

const PITCH_ALIASES: Record<string, string> = {
  C: 'C',
  'B#': 'C',
  'C#': 'C#',
  Db: 'C#',
  D: 'D',
  'D#': 'Eb',
  Eb: 'Eb',
  E: 'E',
  Fb: 'E',
  F: 'F',
  'E#': 'F',
  'F#': 'F#',
  Gb: 'F#',
  G: 'G',
  'G#': 'Ab',
  Ab: 'Ab',
  A: 'A',
  'A#': 'Bb',
  Bb: 'Bb',
  B: 'B',
  Cb: 'B',
};

const CAMELOT_MAJOR: Record<string, string> = {
  C: '8B',
  G: '9B',
  D: '10B',
  A: '11B',
  E: '12B',
  B: '1B',
  'F#': '2B',
  'C#': '3B',
  Ab: '4B',
  Eb: '5B',
  Bb: '6B',
  F: '7B',
};

const CAMELOT_MINOR: Record<string, string> = {
  A: '8A',
  E: '9A',
  B: '10A',
  'F#': '11A',
  'C#': '12A',
  Ab: '1A',
  Eb: '2A',
  Bb: '3A',
  F: '4A',
  C: '5A',
  G: '6A',
  D: '7A',
};

export const CHROMATIC_KEYS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'] as const;

export function toCamelotCode(key: string, scale: 'major' | 'minor'): string | undefined {
  const trimmed = key.trim();
  if (!trimmed) return undefined;
  const normalized = PITCH_ALIASES[trimmed[0]!.toUpperCase() + trimmed.slice(1)];
  if (!normalized) return undefined;
  return scale === 'major' ? CAMELOT_MAJOR[normalized] : CAMELOT_MINOR[normalized];
}

export function bpmConfidenceLevel(confidence: number): BpmConfidenceLevel {
  if (!Number.isFinite(confidence) || confidence < 1.0) return 'low';
  if (confidence < 2.2) return 'medium';
  return 'high';
}

export function computeSamplePeakDbfs(pcm: Float32Array): number {
  let maxAbs = 0;
  for (let i = 0; i < pcm.length; i++) {
    const a = Math.abs(pcm[i]!);
    if (a > maxAbs) maxAbs = a;
  }
  if (maxAbs <= 1e-10) return -120;
  return Math.round(20 * Math.log10(maxAbs) * 100) / 100;
}

export function mergeMonoFromChannels(channels: readonly Float32Array[]): Float32Array {
  if (channels.length === 0) return new Float32Array(0);
  const first = channels[0]!;
  if (channels.length === 1) return first.slice();
  const len = first.length;
  const out = new Float32Array(len);
  const inv = 1 / channels.length;
  for (let i = 0; i < len; i++) {
    let sum = 0;
    for (let c = 0; c < channels.length; c++) {
      sum += channels[c]![i] ?? 0;
    }
    out[i] = sum * inv;
  }
  return out;
}

export function resampleMonoLinear(
  input: Float32Array,
  fromRate: number,
  toRate: number,
): Float32Array {
  if (fromRate === toRate || input.length === 0) {
    return input.slice();
  }
  const outLength = Math.max(1, Math.round((input.length * toRate) / fromRate));
  const out = new Float32Array(outLength);
  const step = fromRate / toRate;
  const maxIdx = input.length - 1;

  for (let i = 0; i < outLength; i++) {
    const pos = i * step;
    const idx = Math.floor(pos);
    if (idx >= maxIdx) {
      out[i] = input[maxIdx]!;
    } else {
      const frac = pos - idx;
      const a = input[idx]!;
      const b = input[idx + 1]!;
      out[i] = a + (b - a) * frac;
    }
  }
  return out;
}

export function sensitivityToSuperFluxParams(sensitivity: number): {
  ratioThreshold: number;
  threshold: number;
} {
  const s = Math.max(0, Math.min(1, sensitivity));
  // Higher sensitivity -> lower thresholds so quieter transients still trigger.
  const threshold = Number((0.12 - s * 0.1).toFixed(4));
  const ratioThreshold = Number((24 - s * 18).toFixed(2));
  return { ratioThreshold, threshold };
}
