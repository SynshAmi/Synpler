export type QuantizeGrid = 'off' | '1/4' | '1/8' | '1/16' | '1/32';

const GRID_BEATS: Record<Exclude<QuantizeGrid, 'off'>, number> = {
  '1/4': 1.0,
  '1/8': 0.5,
  '1/16': 0.25,
  '1/32': 0.125,
};

export function quantizeBeat(
  rawBeat: number,
  grid: QuantizeGrid,
  swingPct = 50,
  patternLengthBeats?: number,
): number {
  if (grid === 'off') return rawBeat;

  const stepBeats = GRID_BEATS[grid];
  const stepIndex = Math.round(rawBeat / stepBeats);
  const isOddStep = Math.abs(stepIndex) % 2 === 1;
  const swingClamped = Math.max(50, Math.min(75, swingPct));
  const swingShift = isOddStep ? ((swingClamped - 50) / 50) * stepBeats : 0;

  let quantized = stepIndex * stepBeats + swingShift;
  if (quantized < 0) quantized = 0;
  if (patternLengthBeats !== undefined && quantized >= patternLengthBeats) {
    quantized = quantized % patternLengthBeats;
  }
  return Math.round(quantized * 10000) / 10000;
}

export function computeRecordedPatternBeat(params: {
  hitAudioTimeSec: number;
  downbeatAudioTimeSec: number;
  outputLatencySec: number;
  baseLatencySec: number;
  userLatencyOffsetMs: number;
  bpm: number;
  patternLengthBeats: number;
}): number {
  const compensatedSec =
    params.hitAudioTimeSec -
    (params.outputLatencySec + params.baseLatencySec) -
    params.userLatencyOffsetMs / 1000;

  const relSec = compensatedSec - params.downbeatAudioTimeSec;
  // Hits up to 100 ms before the first downbeat count as beat 0
  if (relSec < 0 && relSec >= -0.1) {
    return 0;
  }

  const rawBeat = (relSec * params.bpm) / 60;
  const len = params.patternLengthBeats;
  const wrapped = ((rawBeat % len) + len) % len;
  return Math.round(wrapped * 10000) / 10000;
}

export function seededUnitFloat(seed: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
