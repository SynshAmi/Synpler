import { dbToGain } from './time.js';
import type { FxChain, Project } from '../../state/schema.js';
import { secToBeats } from './time.js';

export type DawSnapGrid = 'bar' | 'beat' | '1/8' | '1/16' | 'off';

const SNAP_STEPS: Record<Exclude<DawSnapGrid, 'off'>, number> = {
  bar: 4.0,
  beat: 1.0,
  '1/8': 0.5,
  '1/16': 0.25,
};

export function snapDawBeat(beat: number, snap: DawSnapGrid): number {
  const safe = Math.max(0, beat);
  if (snap === 'off') return Math.round(safe * 1000) / 1000;
  const step = SNAP_STEPS[snap];
  return Math.round((Math.round(safe / step) * step) * 1000) / 1000;
}

export function computeDawLoopSelection(params: {
  anchorBeatRaw: number;
  currentBeatRaw: number;
  snap: DawSnapGrid;
  loopSnapEnabled: boolean;
}): { startBeat: number; endBeat: number } {
  const { anchorBeatRaw, currentBeatRaw, snap, loopSnapEnabled } = params;
  if (!loopSnapEnabled) {
    const a = snapDawBeat(anchorBeatRaw, 'off');
    const c = snapDawBeat(currentBeatRaw, 'off');
    const startBeat = Math.min(a, c);
    const rawEnd = Math.max(a, c);
    return {
      startBeat,
      endBeat: rawEnd - startBeat < 0.25 ? Math.round((startBeat + 0.25) * 1000) / 1000 : rawEnd,
    };
  }
  const effectiveSnap: Exclude<DawSnapGrid, 'off'> = snap === 'off' ? 'beat' : snap;
  const step = SNAP_STEPS[effectiveSnap];
  const a = snapDawBeat(anchorBeatRaw, effectiveSnap);
  const c = snapDawBeat(currentBeatRaw, effectiveSnap);
  const startBeat = Math.min(a, c);
  const endBeat = Math.max(a, c);
  return {
    startBeat,
    endBeat: endBeat <= startBeat ? Math.round((startBeat + step) * 1000) / 1000 : endBeat,
  };
}

export function mapPlayedBeatsToTimelineBeat(params: {
  startOriginBeat: number;
  playedBeats: number;
  loopActive: boolean;
  loopStart: number;
  loopEnd: number;
}): number {
  const { startOriginBeat, playedBeats, loopActive, loopStart, loopEnd } = params;
  const safePlayed = Math.max(0, playedBeats);
  if (!loopActive || loopEnd <= loopStart || startOriginBeat >= loopEnd) {
    return startOriginBeat + safePlayed;
  }
  const preLoopSpan = loopEnd - startOriginBeat;
  if (safePlayed < preLoopSpan) {
    return startOriginBeat + safePlayed;
  }
  const loopLen = loopEnd - loopStart;
  return loopStart + ((safePlayed - preLoopSpan) % loopLen);
}

export interface LoopPlaybackSegment {
  fromBeat: number;
  untilBeat: number;
  playedStartOffset: number;
}

export function sliceLoopPlaybackSegments(params: {
  startOriginBeat: number;
  fromPlayedBeat: number;
  untilPlayedBeat: number;
  loopActive: boolean;
  loopStart: number;
  loopEnd: number;
}): LoopPlaybackSegment[] {
  const { startOriginBeat, fromPlayedBeat, untilPlayedBeat, loopActive, loopStart, loopEnd } = params;
  if (untilPlayedBeat <= fromPlayedBeat) return [];

  if (!loopActive || loopEnd <= loopStart || startOriginBeat >= loopEnd) {
    return [
      {
        fromBeat: startOriginBeat + fromPlayedBeat,
        untilBeat: startOriginBeat + untilPlayedBeat,
        playedStartOffset: fromPlayedBeat,
      },
    ];
  }

  const out: LoopPlaybackSegment[] = [];
  const loopLen = loopEnd - loopStart;
  const preLoopSpan = loopEnd - startOriginBeat;
  let cursor = fromPlayedBeat;

  while (cursor < untilPlayedBeat - 1e-9) {
    if (cursor < preLoopSpan - 1e-9) {
      const segEndPlayed = Math.min(untilPlayedBeat, preLoopSpan);
      out.push({
        fromBeat: startOriginBeat + cursor,
        untilBeat: startOriginBeat + segEndPlayed,
        playedStartOffset: cursor,
      });
      cursor = segEndPlayed;
    } else {
      const loopOffset = (cursor - preLoopSpan) % loopLen;
      const remainingInIter = loopLen - loopOffset;
      const segEndPlayed = Math.min(untilPlayedBeat, cursor + remainingInIter);
      const fromBeat = loopStart + loopOffset;
      const untilBeat = fromBeat + (segEndPlayed - cursor);
      out.push({
        fromBeat,
        untilBeat,
        playedStartOffset: cursor,
      });
      cursor = segEndPlayed;
    }
  }
  return out;
}

export function computeSnappedClipTrimLeft(params: {
  origStartBeat: number;
  origSourceStartSec: number;
  origSourceEndSec: number;
  dxBeats: number;
  bpm: number;
  snap: DawSnapGrid;
  loop?: boolean;
  minClipSec?: number;
}): { startBeat: number; sourceStartSec: number } {
  const {
    origStartBeat,
    origSourceStartSec,
    origSourceEndSec,
    dxBeats,
    bpm,
    snap,
    loop = false,
    minClipSec = 0.05,
  } = params;
  const maxLeftBeats = (origSourceStartSec * bpm) / 60;
  const minAllowedStartBeat = Math.max(0, origStartBeat - maxLeftBeats);
  const maxAllowedStartBeat = loop
    ? Math.max(minAllowedStartBeat, origStartBeat + 64)
    : Math.max(
        minAllowedStartBeat,
        origStartBeat + (Math.max(0, origSourceEndSec - origSourceStartSec - minClipSec) * bpm) / 60,
      );

  const snappedTarget = snapDawBeat(origStartBeat + dxBeats, snap);
  const startBeat =
    Math.round(Math.max(minAllowedStartBeat, Math.min(maxAllowedStartBeat, snappedTarget)) * 1000) /
    1000;
  const deltaSec = ((startBeat - origStartBeat) * 60) / bpm;
  const maxSourceStart = Math.max(0, origSourceEndSec - minClipSec);
  const sourceStartSec = Math.max(0, Math.min(maxSourceStart, origSourceStartSec + deltaSec));
  return { startBeat, sourceStartSec };
}

export function computeSnappedClipTrimRight(params: {
  origStartBeat: number;
  origSourceStartSec: number;
  origSourceEndSec: number;
  origLoopLengthBeats: number;
  assetDurationSec?: number;
  dxBeats: number;
  bpm: number;
  snap: DawSnapGrid;
  loop: boolean;
  minClipSec?: number;
}): { loopLengthBeats?: number; sourceEndSec?: number } {
  const {
    origStartBeat,
    origSourceStartSec,
    origSourceEndSec,
    origLoopLengthBeats,
    assetDurationSec,
    dxBeats,
    bpm,
    snap,
    loop,
    minClipSec = 0.05,
  } = params;

  if (loop) {
    const rawEndBeat = origStartBeat + origLoopLengthBeats + dxBeats;
    const snappedEndBeat = snapDawBeat(rawEndBeat, snap);
    const minLoopBeats = snap === 'bar' ? 4 : snap === 'beat' ? 1 : 0.25;
    const loopLengthBeats =
      Math.round(Math.max(minLoopBeats, snappedEndBeat - origStartBeat) * 1000) / 1000;
    return { loopLengthBeats };
  }

  const origDurBeats = (Math.max(minClipSec, origSourceEndSec - origSourceStartSec) * bpm) / 60;
  const rawEndBeat = origStartBeat + origDurBeats + dxBeats;
  const minEndBeat = origStartBeat + (minClipSec * bpm) / 60;
  const maxSec = assetDurationSec ?? origSourceEndSec;
  const maxDurBeats = (Math.max(minClipSec, maxSec - origSourceStartSec) * bpm) / 60;
  const maxEndBeat = origStartBeat + maxDurBeats;

  let snappedEndBeat = snapDawBeat(rawEndBeat, snap);
  if (snappedEndBeat < minEndBeat) {
    if (snap === 'off') {
      snappedEndBeat = minEndBeat;
    } else {
      const step = SNAP_STEPS[snap];
      snappedEndBeat = Math.min(maxEndBeat, Math.ceil(minEndBeat / step) * step);
    }
  }
  const clampedEndBeat = Math.max(minEndBeat, Math.min(maxEndBeat, snappedEndBeat));
  const nextDurSec = ((clampedEndBeat - origStartBeat) * 60) / bpm;
  const sourceEndSec = Math.max(
    origSourceStartSec + minClipSec,
    Math.min(maxSec, origSourceStartSec + nextDurSec),
  );
  return { sourceEndSec };
}

export interface FxPreset {
  id: string;
  name: string;
  fx: FxChain;
}

export const FX_PRESETS: readonly FxPreset[] = [
  {
    id: 'lofi',
    name: 'Lo-fi',
    fx: {
      filter: { enabled: true, type: 'lowpass', freq: 2400, q: 1.4 },
      eq: { enabled: true, lowDb: 3, midDb: 1, highDb: -6, lowFreq: 200, highFreq: 3500 },
      delay: { enabled: false, time: '1/8', feedback: 0.2, mix: 0.15 },
      reverb: { enabled: true, decaySec: 1.2, preDelaySec: 0.02, mix: 0.22 },
    },
  },
  {
    id: 'telephone',
    name: 'Telephone',
    fx: {
      filter: { enabled: true, type: 'bandpass', freq: 1200, q: 2.2 },
      eq: { enabled: true, lowDb: -12, midDb: 5, highDb: -10, lowFreq: 300, highFreq: 3000 },
      delay: { enabled: false, time: '1/16', feedback: 0.1, mix: 0.1 },
      reverb: { enabled: false, decaySec: 0.6, preDelaySec: 0.01, mix: 0.1 },
    },
  },
  {
    id: 'underwater',
    name: 'Underwater',
    fx: {
      filter: { enabled: true, type: 'lowpass', freq: 480, q: 2.8 },
      eq: { enabled: true, lowDb: 4, midDb: -3, highDb: -12, lowFreq: 220, highFreq: 2800 },
      delay: { enabled: true, time: '1/8d', feedback: 0.35, mix: 0.2 },
      reverb: { enabled: true, decaySec: 3.0, preDelaySec: 0.03, mix: 0.45 },
    },
  },
  {
    id: 'dub-delay',
    name: 'Dub delay',
    fx: {
      filter: { enabled: true, type: 'highpass', freq: 220, q: 0.9 },
      eq: { enabled: false, lowDb: 0, midDb: 0, highDb: 0, lowFreq: 250, highFreq: 4000 },
      delay: { enabled: true, time: '1/8d', feedback: 0.62, mix: 0.45 },
      reverb: { enabled: true, decaySec: 2.2, preDelaySec: 0.02, mix: 0.25 },
    },
  },
  {
    id: 'big-room',
    name: 'Big room',
    fx: {
      filter: { enabled: false, type: 'lowpass', freq: 18000, q: 0.7 },
      eq: { enabled: true, lowDb: 2, midDb: -2, highDb: 3, lowFreq: 180, highFreq: 5000 },
      delay: { enabled: false, time: '1/4', feedback: 0.2, mix: 0.15 },
      reverb: { enabled: true, decaySec: 4.5, preDelaySec: 0.035, mix: 0.5 },
    },
  },
  {
    id: 'warm',
    name: 'Warm',
    fx: {
      filter: { enabled: true, type: 'lowpass', freq: 6500, q: 0.7 },
      eq: { enabled: true, lowDb: 3.5, midDb: 1, highDb: -2.5, lowFreq: 240, highFreq: 4200 },
      delay: { enabled: false, time: '1/8', feedback: 0.15, mix: 0.1 },
      reverb: { enabled: true, decaySec: 0.9, preDelaySec: 0.012, mix: 0.14 },
    },
  },
];

export function findArrangementEndBeat(project: Project): number {
  let maxEnd = 0;
  for (const clip of Object.values(project.daw.clips)) {
    const durBeats =
      clip.loop && clip.loopLengthBeats !== undefined
        ? clip.loopLengthBeats
        : secToBeats(Math.max(0, clip.sourceEndSec - clip.sourceStartSec), project.bpm);
    maxEnd = Math.max(maxEnd, clip.startBeat + durBeats);
  }
  return maxEnd > 0 ? maxEnd : 8;
}

export function trimRenderTailFrames(
  channels: readonly Float32Array[],
  minFrames: number,
  thresholdDb = -80,
): number {
  const total = channels[0]?.length ?? 0;
  const floor = dbToGain(thresholdDb);
  const clampedMin = Math.max(1, Math.min(total, minLengthSafe(minFrames, total)));

  let lastActive = clampedMin - 1;
  for (let i = total - 1; i >= clampedMin; i--) {
    let over = false;
    for (let ch = 0; ch < channels.length; ch++) {
      if (Math.abs(channels[ch]?.[i] ?? 0) >= floor) {
        over = true;
        break;
      }
    }
    if (over) {
      lastActive = i;
      break;
    }
  }
  return Math.min(total, lastActive + 1);
}

function minLengthSafe(minFrames: number, total: number): number {
  return Math.max(1, Math.min(total, Math.round(minFrames)));
}

export function computeTempoMatchRatio(
  assetBpm: number | undefined,
  projectBpm: number,
): { ok: true; ratio: number } | { ok: false; reason: string } {
  if (!assetBpm || !Number.isFinite(assetBpm) || assetBpm <= 0) {
    return {
      ok: false,
      reason: 'Asset has no BPM estimate or override. Set a BPM in Audio Lab first.',
    };
  }
  const ratio = projectBpm / assetBpm;
  if (ratio < 0.5 || ratio > 2.0) {
    return {
      ok: false,
      reason: `Tempo ratio (${ratio.toFixed(2)}×) is outside the 0.5×–2.0× limit. Adjust BPM or halve/double the source BPM in Lab.`,
    };
  }
  return { ok: true, ratio };
}
