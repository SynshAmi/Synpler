export interface ParityResult {
  scenario: string;
  passed: boolean;
  lagMs: number;
  maxWindowRmsDiffDb: number;
  maxOnsetDiffMs: number;
  tailDiffDb: number;
  livePeakDbfs: number;
  offlinePeakDbfs: number;
  notes?: string;
}

function toDb(linear: number): number {
  return linear <= 1e-12 ? -120 : 20 * Math.log10(linear);
}

function monoMix(left: number[], right: number[]): Float32Array {
  const n = Math.min(left.length, right.length);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = 0.5 * ((left[i] ?? 0) + (right[i] ?? 0));
  }
  return out;
}

function alignByCrossCorrelation(
  ref: Float32Array,
  target: Float32Array,
  sampleRate: number,
  windowMs = 500,
): { offsetSamples: number; alignedRef: Float32Array; alignedTarget: Float32Array } {
  const winLen = Math.min(Math.floor((windowMs / 1000) * sampleRate), ref.length, target.length);
  const maxLag = Math.floor(0.25 * sampleRate);
  let bestLag = 0;
  let bestScore = -Infinity;

  let refEnergy = 0;
  for (let i = 0; i < winLen; i++) {
    const r = ref[i] ?? 0;
    refEnergy += r * r;
  }

  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let corr = 0;
    let tgtEnergy = 0;
    for (let i = 0; i < winLen; i++) {
      const j = i + lag;
      if (j >= 0 && j < target.length) {
        const t = target[j] ?? 0;
        corr += (ref[i] ?? 0) * t;
        tgtEnergy += t * t;
      }
    }
    const score = corr / (Math.sqrt(refEnergy * tgtEnergy) + 1e-12);
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  const refStart = Math.max(0, -bestLag);
  const tgtStart = Math.max(0, bestLag);
  const len = Math.min(ref.length - refStart, target.length - tgtStart);
  return {
    offsetSamples: bestLag,
    alignedRef: ref.subarray(refStart, refStart + len),
    alignedTarget: target.subarray(tgtStart, tgtStart + len),
  };
}

function detectOnsets(signal: Float32Array, sampleRate: number): number[] {
  const hop = Math.floor(0.002 * sampleRate);
  const win = Math.floor(0.01 * sampleRate);
  const energies: number[] = [];
  for (let i = 0; i + win <= signal.length; i += hop) {
    let e = 0;
    for (let k = 0; k < win; k++) {
      const s = signal[i + k] ?? 0;
      e += s * s;
    }
    energies.push(e / win);
  }
  const onsetsSec: number[] = [];
  let prev = 0;
  let cooldownUntil = -1;
  for (let idx = 0; idx < energies.length; idx++) {
    const e = energies[idx] ?? 0;
    const flux = e - prev;
    if (flux > 0.005 && e > 0.008 && idx > cooldownUntil) {
      onsetsSec.push((idx * hop) / sampleRate);
      cooldownUntil = idx + Math.floor(0.05 / 0.002);
    }
    prev = e;
  }
  return onsetsSec;
}

export function compareParityBuffers(
  scenario: string,
  live: { left: number[]; right: number[]; sampleRate: number },
  offline: { left: number[]; right: number[]; sampleRate: number },
  lastEventSec: number,
): ParityResult {
  const sr = offline.sampleRate;
  const liveMono = monoMix(live.left, live.right);
  const offMono = monoMix(offline.left, offline.right);

  const { offsetSamples, alignedRef: offAligned, alignedTarget: liveAligned } =
    alignByCrossCorrelation(offMono, liveMono, sr, 500);

  const len = Math.min(offAligned.length, liveAligned.length);
  const winSamples = Math.floor(0.05 * sr);

  let maxWindowRmsDiffDb = 0;
  let worstWindowInfo = '';
  for (let i = 0; i + winSamples <= len; i += winSamples) {
    let eOff = 0;
    let eLive = 0;
    for (let k = 0; k < winSamples; k++) {
      const a = offAligned[i + k] ?? 0;
      const b = liveAligned[i + k] ?? 0;
      eOff += a * a;
      eLive += b * b;
    }
    const dbOff = toDb(Math.sqrt(eOff / winSamples));
    const dbLive = toDb(Math.sqrt(eLive / winSamples));
    if (dbOff > -50 || dbLive > -50) {
      const diff = Math.abs(dbOff - dbLive);
      if (diff > maxWindowRmsDiffDb) {
        maxWindowRmsDiffDb = diff;
        worstWindowInfo = `@${(i / sr).toFixed(3)}s off=${dbOff.toFixed(2)} live=${dbLive.toFixed(2)}`;
      }
    }
  }

  let livePeak = 0;
  for (let i = 0; i < live.left.length; i++) {
    livePeak = Math.max(livePeak, Math.abs(live.left[i] ?? 0), Math.abs(live.right[i] ?? 0));
  }
  let offPeak = 0;
  for (let i = 0; i < offline.left.length; i++) {
    offPeak = Math.max(offPeak, Math.abs(offline.left[i] ?? 0), Math.abs(offline.right[i] ?? 0));
  }
  const livePeakDbfs = toDb(livePeak);
  const offlinePeakDbfs = toDb(offPeak);

  const offOnsets = detectOnsets(offAligned, sr);
  const liveOnsets = detectOnsets(liveAligned, sr);
  let maxOnsetDiffMs = 0;
  if (offOnsets.length === liveOnsets.length) {
    for (let i = 0; i < offOnsets.length; i++) {
      const diff = Math.abs((offOnsets[i]! - liveOnsets[i]!) * 1000);
      if (diff > maxOnsetDiffMs) maxOnsetDiffMs = diff;
    }
  } else {
    maxOnsetDiffMs = 999;
  }

  const tailStart = Math.min(len, Math.floor((lastEventSec + 0.05) * sr));
  let tailOff = 0;
  let tailLive = 0;
  const tailSamples = Math.max(1, len - tailStart);
  for (let i = tailStart; i < len; i++) {
    const a = offAligned[i] ?? 0;
    const b = liveAligned[i] ?? 0;
    tailOff += a * a;
    tailLive += b * b;
  }
  const tailDbOff = toDb(Math.sqrt(tailOff / tailSamples));
  const tailDbLive = toDb(Math.sqrt(tailLive / tailSamples));
  const tailDiffDb = tailDbOff > -75 || tailDbLive > -75 ? Math.abs(tailDbOff - tailDbLive) : 0;

  const passed =
    maxWindowRmsDiffDb <= 1.0 &&
    maxOnsetDiffMs <= 5.0 &&
    tailDiffDb <= 2.0 &&
    livePeakDbfs <= -0.29 &&
    offlinePeakDbfs <= -0.29 &&
    !(offlinePeakDbfs > -50 && livePeakDbfs <= -60);

  return {
    scenario,
    passed,
    lagMs: Number(((offsetSamples / sr) * 1000).toFixed(2)),
    maxWindowRmsDiffDb: Number(maxWindowRmsDiffDb.toFixed(3)),
    maxOnsetDiffMs: Number(maxOnsetDiffMs.toFixed(2)),
    tailDiffDb: Number(tailDiffDb.toFixed(3)),
    livePeakDbfs: Number(livePeakDbfs.toFixed(2)),
    offlinePeakDbfs: Number(offlinePeakDbfs.toFixed(2)),
    notes:
      offOnsets.length !== liveOnsets.length
        ? `onset count off=${offOnsets.length} live=${liveOnsets.length}; ${worstWindowInfo}`
        : worstWindowInfo || undefined,
  };
}
