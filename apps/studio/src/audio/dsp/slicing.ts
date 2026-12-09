import { beatsToSec } from './time.js';

export interface TimeSlice {
  startSec: number;
  endSec: number;
}

export function findNearestZeroCrossing(
  monoPcm: Float32Array,
  sampleRate: number,
  targetSec: number,
  windowMs = 5,
): number {
  if (monoPcm.length < 2 || sampleRate <= 0) return targetSec;
  const targetIdx = Math.max(0, Math.min(monoPcm.length - 1, Math.round(targetSec * sampleRate)));
  const radius = Math.max(1, Math.round((windowMs / 1000) * sampleRate));
  const lo = Math.max(0, targetIdx - radius);
  const hi = Math.min(monoPcm.length - 2, targetIdx + radius);

  let bestIdx = -1;
  let bestDist = Infinity;

  for (let i = lo; i <= hi; i++) {
    const a = monoPcm[i]!;
    const b = monoPcm[i + 1]!;
    const crosses = (a <= 0 && b > 0) || (a >= 0 && b < 0);
    if (!crosses) continue;
    // Choose the endpoint closer to zero
    const candidate = Math.abs(a) <= Math.abs(b) ? i : i + 1;
    const dist = Math.abs(candidate - targetIdx);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = candidate;
    }
  }

  return bestIdx >= 0 ? bestIdx / sampleRate : targetSec;
}

export function snapRegionBoundaries(
  monoPcm: Float32Array | undefined,
  sampleRate: number,
  startSec: number,
  endSec: number,
  enabled: boolean,
): TimeSlice {
  if (!enabled || !monoPcm || monoPcm.length < 2) {
    return { startSec, endSec };
  }
  const snappedStart = findNearestZeroCrossing(monoPcm, sampleRate, startSec);
  const snappedEnd = findNearestZeroCrossing(monoPcm, sampleRate, endSec);
  if (snappedEnd - snappedStart < 0.005) {
    return { startSec, endSec };
  }
  return { startSec: snappedStart, endSec: snappedEnd };
}

export function chopEqualDivisions(
  durationSec: number,
  count: 2 | 4 | 8 | 16 | 32,
  range?: TimeSlice,
  monoPcm?: Float32Array,
  sampleRate = 48000,
  snapZeroCrossing = true,
): TimeSlice[] {
  const start = Math.max(0, range?.startSec ?? 0);
  const end = Math.min(durationSec, range?.endSec ?? durationSec);
  const span = end - start;
  if (span <= 0.005) return [];

  const step = span / count;
  const cuts: number[] = [];
  for (let i = 0; i <= count; i++) {
    const raw = i === count ? end : start + i * step;
    cuts.push(
      snapZeroCrossing && monoPcm && i > 0 && i < count
        ? findNearestZeroCrossing(monoPcm, sampleRate, raw)
        : raw,
    );
  }

  const slices: TimeSlice[] = [];
  for (let i = 0; i < count; i++) {
    const s = cuts[i]!;
    const e = cuts[i + 1]!;
    if (e - s >= 0.005) {
      slices.push({ startSec: s, endSec: e });
    }
  }
  return slices;
}

export function chopBeatGrid(
  durationSec: number,
  bpm: number,
  firstDownbeatSec: number,
  subdivisionBeats: 0.25 | 1 | 2 | 4,
  range?: TimeSlice,
  monoPcm?: Float32Array,
  sampleRate = 48000,
  snapZeroCrossing = true,
  maxSlices = 64,
): TimeSlice[] {
  if (!Number.isFinite(bpm) || bpm <= 0) return [];
  const start = Math.max(0, range?.startSec ?? 0);
  const end = Math.min(durationSec, range?.endSec ?? durationSec);
  if (end - start <= 0.01) return [];

  const stepSec = beatsToSec(subdivisionBeats, bpm);
  if (stepSec <= 0.005) return [];

  const firstIdx = Math.ceil((start - firstDownbeatSec - 1e-6) / stepSec);
  const cuts: number[] = [];
  for (let k = firstIdx; ; k++) {
    const t = firstDownbeatSec + k * stepSec;
    if (t > end + 1e-6) break;
    if (t >= start - 1e-6) {
      const clamped = Math.max(start, Math.min(end, t));
      cuts.push(clamped);
    }
    if (cuts.length >= maxSlices + 1) break;
  }

  if (cuts.length === 0 || cuts[0]! - start > 0.02) {
    cuts.unshift(start);
  }
  if (cuts.length < maxSlices + 1 && end - cuts[cuts.length - 1]! > 0.02) {
    cuts.push(end);
  }

  const snappedCuts = cuts.map((c, idx) =>
    snapZeroCrossing && monoPcm && idx > 0 && idx < cuts.length - 1
      ? findNearestZeroCrossing(monoPcm, sampleRate, c)
      : c,
  );

  const slices: TimeSlice[] = [];
  for (let i = 0; i < snappedCuts.length - 1 && slices.length < maxSlices; i++) {
    const s = snappedCuts[i]!;
    const e = snappedCuts[i + 1]!;
    if (e - s >= 0.01) {
      slices.push({ startSec: s, endSec: e });
    }
  }
  return slices;
}

export function chopFromOnsets(
  onsetsSec: readonly number[],
  durationSec: number,
  range?: TimeSlice,
  minLengthSec = 0.05,
  maxSlices = 64,
  monoPcm?: Float32Array,
  sampleRate = 48000,
  snapZeroCrossing = true,
): TimeSlice[] {
  const start = Math.max(0, range?.startSec ?? 0);
  const end = Math.min(durationSec, range?.endSec ?? durationSec);
  if (end - start < minLengthSec) return [];

  const filtered = onsetsSec
    .filter((t) => t >= start && t < end - minLengthSec * 0.5)
    .sort((a, b) => a - b);

  const cuts: number[] = [];
  for (const t of filtered) {
    if (cuts.length === 0) {
      cuts.push(t);
    } else if (t - cuts[cuts.length - 1]! >= minLengthSec) {
      cuts.push(t);
    }
    if (cuts.length >= maxSlices) break;
  }

  if (cuts.length === 0) {
    cuts.push(start);
  }

  const snappedStarts = cuts.map((c) =>
    snapZeroCrossing && monoPcm ? findNearestZeroCrossing(monoPcm, sampleRate, c) : c,
  );

  const slices: TimeSlice[] = [];
  for (let i = 0; i < snappedStarts.length; i++) {
    const s = snappedStarts[i]!;
    const rawEnd = i + 1 < snappedStarts.length ? snappedStarts[i + 1]! : end;
    if (rawEnd - s >= minLengthSec) {
      slices.push({ startSec: s, endSec: rawEnd });
    }
  }
  return slices.slice(0, maxSlices);
}
