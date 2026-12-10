import { quantizeBeat, seededUnitFloat } from '../dsp/quantize.js';
import { beatsToSec, dbToGain } from '../dsp/time.js';
import { bufferCache } from './buffer-cache.js';
import { ensureAudioContextRunning, getAudioContext } from './context.js';
import { createMasterChain } from './master.js';
import {
  getCachedStretchVariant,
  getOrRenderStretchVariant,
} from './variants.js';
import type {
  Asset,
  Pad,
  PadId,
  SamplerPattern,
  Slice,
} from '../../state/schema.js';

interface ResolvedPadRegion {
  asset: Asset;
  startSec: number;
  endSec: number;
}

export interface LiveVoice {
  id: number;
  padId: PadId;
  chokeGroup: number;
  mode: Pad['mode'];
  source: AudioBufferSourceNode;
  envGain: GainNode;
  panNode: StereoPannerNode;
  stopping: boolean;
  fadeOut: (when: number, fadeSec: number) => void;
}

const activeVoices = new Set<LiveVoice>();
let voiceCounter = 0;
let stopEpoch = 0;
const soundingListeners = new Set<(sounding: Set<PadId>) => void>();

function notifySounding(): void {
  const active = new Set<PadId>();
  for (const v of activeVoices) {
    if (!v.stopping) active.add(v.padId);
  }
  for (const fn of soundingListeners) fn(active);
}

export function onSamplerSoundingChange(fn: (sounding: Set<PadId>) => void): () => void {
  soundingListeners.add(fn);
  return () => soundingListeners.delete(fn);
}

export function getActiveSamplerVoiceCount(): number {
  let count = 0;
  for (const v of activeVoices) {
    if (!v.stopping) count++;
  }
  return count;
}

export function getSamplerStopEpoch(): number {
  return stopEpoch;
}

export function stopAllSamplerVoices(fadeSec = 0.008): void {
  stopEpoch++;
  const ctx = getAudioContext();
  const now = ctx.currentTime;
  for (const v of Array.from(activeVoices)) {
    v.fadeOut(now, fadeSec);
  }
  notifySounding();
}

export function resolvePadSourceRegion(
  pad: Pad,
  assets: Record<string, Asset>,
  slicesByAsset: Record<string, Slice[]>,
  seedKey?: string,
): ResolvedPadRegion | null {
  if (pad.region) {
    const asset = assets[pad.region.assetId];
    if (!asset) return null;
    const startSec = Math.max(0, Math.min(asset.durationSec - 0.002, pad.region.startSec));
    const endSec = Math.max(startSec + 0.002, Math.min(asset.durationSec, pad.region.endSec));
    return { asset, startSec, endSec };
  }

  if (pad.random) {
    const asset = assets[pad.random.assetId];
    if (!asset) return null;
    const slices = slicesByAsset[asset.id];
    if (slices && slices.length > 0) {
      const r = seedKey ? seededUnitFloat(seedKey) : Math.random();
      const chosen = slices[Math.min(slices.length - 1, Math.floor(r * slices.length))]!;
      return {
        asset,
        startSec: Math.max(0, chosen.startSec),
        endSec: Math.min(asset.durationSec, chosen.endSec),
      };
    }
    return { asset, startSec: 0, endSec: asset.durationSec };
  }

  return null;
}

export function scheduleSingleVoice(params: {
  ctx: BaseAudioContext;
  destination: AudioNode;
  buffer: AudioBuffer;
  pad: Pad;
  regionStartSec: number;
  regionEndSec: number;
  usesVariantBuffer: boolean;
  when: number;
  gateDurationSec?: number;
  registerLive?: boolean;
  gainMultiplier?: number;
}): LiveVoice | null {
  const {
    ctx,
    destination,
    buffer,
    pad,
    usesVariantBuffer,
    when,
    gateDurationSec,
    registerLive,
    gainMultiplier = 1,
  } = params;

  const targetGain = dbToGain(pad.gainDb) * gainMultiplier;
  const src = ctx.createBufferSource();
  src.buffer = buffer;

  const envGain = ctx.createGain();
  const panNode = ctx.createStereoPanner();
  panNode.pan.value = Math.max(-1, Math.min(1, pad.pan));

  src.connect(envGain);
  envGain.connect(panNode);
  panNode.connect(destination);

  // Determine source offsets (note: reversed buffers & stretched variants start at 0..variantDur)
  let offsetSec = 0;
  let regionDurSec = buffer.duration;
  if (!usesVariantBuffer) {
    if (pad.reverse) {
      offsetSec = Math.max(0, buffer.duration - params.regionEndSec);
      regionDurSec = Math.max(0.005, params.regionEndSec - params.regionStartSec);
    } else {
      offsetSec = Math.max(0, params.regionStartSec);
      regionDurSec = Math.max(0.005, params.regionEndSec - params.regionStartSec);
    }
  }

  const totalSemitones = pad.semitones + pad.cents / 100;
  const playbackRate =
    !usesVariantBuffer && pad.pitchMode === 'classic'
      ? Math.max(0.125, Math.min(8, Math.pow(2, totalSemitones / 12)))
      : 1.0;
  src.playbackRate.setValueAtTime(playbackRate, when);

  const outputRegionDurSec = regionDurSec / playbackRate;
  let attackSec = Math.max(0.002, pad.attackMs / 1000);
  let releaseSec = Math.max(0.01, pad.releaseMs / 1000);

  if (pad.mode === 'loop') {
    src.loop = true;
    src.loopStart = offsetSec;
    src.loopEnd = Math.min(buffer.duration, offsetSec + regionDurSec);
  }

  // Compute planned active play duration (if finite)
  let plannedDurSec: number | undefined;
  if (pad.mode === 'oneshot') {
    plannedDurSec =
      gateDurationSec !== undefined
        ? Math.min(outputRegionDurSec, Math.max(0.01, gateDurationSec))
        : outputRegionDurSec;
  } else if (gateDurationSec !== undefined) {
    plannedDurSec =
      pad.mode === 'gate'
        ? Math.min(outputRegionDurSec, Math.max(0.01, gateDurationSec))
        : Math.max(0.02, gateDurationSec);
  }

  // Ramp cleanly from 0 -> targetGain
  if (plannedDurSec !== undefined && attackSec + releaseSec > plannedDurSec * 0.92) {
    const scale = (plannedDurSec * 0.92) / (attackSec + releaseSec);
    attackSec = Math.max(0.001, attackSec * scale);
    releaseSec = Math.max(0.002, releaseSec * scale);
  }

  envGain.gain.setValueAtTime(0, when);
  envGain.gain.linearRampToValueAtTime(targetGain, when + attackSec);

  let scheduledStopAt: number | undefined;
  if (plannedDurSec !== undefined) {
    const stopAt = when + plannedDurSec;
    const relStart = Math.max(when + attackSec, stopAt - releaseSec);
    envGain.gain.setValueAtTime(targetGain, relStart);
    envGain.gain.linearRampToValueAtTime(0, stopAt);
    scheduledStopAt = stopAt;
  }

  if (pad.mode === 'loop') {
    src.start(when, offsetSec);
  } else {
    src.start(when, offsetSec, regionDurSec);
  }
  if (scheduledStopAt !== undefined) {
    src.stop(scheduledStopAt + 0.004);
  }

  const voice: LiveVoice = {
    id: ++voiceCounter,
    padId: pad.id,
    chokeGroup: pad.chokeGroup,
    mode: pad.mode,
    source: src,
    envGain,
    panNode,
    stopping: false,
    fadeOut: (fadeWhen: number, fadeSec: number) => {
      if (voice.stopping) return;
      voice.stopping = true;
      const g = envGain.gain;
      g.cancelScheduledValues(fadeWhen);
      g.setValueAtTime(g.value, fadeWhen);
      g.linearRampToValueAtTime(0, fadeWhen + Math.max(0.003, fadeSec));
      try {
        src.stop(fadeWhen + Math.max(0.003, fadeSec) + 0.004);
      } catch {
        // Ignore
      }
    },
  };

  if (registerLive) {
    activeVoices.add(voice);
    src.onended = () => {
      activeVoices.delete(voice);
      src.disconnect();
      envGain.disconnect();
      panNode.disconnect();
      notifySounding();
    };
    notifySounding();
  }

  return voice;
}

export async function triggerLivePad(params: {
  projectId: string;
  pad: Pad;
  assets: Record<string, Asset>;
  slicesByAsset: Record<string, Slice[]>;
  destination: AudioNode;
  when?: number;
  seedKey?: string;
  expectedEpoch?: number;
  playbackMode?: 'poly' | 'mono';
  gainMultiplier?: number;
  gateDurationSec?: number;
}): Promise<void> {
  const { projectId, pad, assets, slicesByAsset, destination, seedKey } = params;
  const playbackMode = params.playbackMode ?? 'poly';
  const myEpoch = params.expectedEpoch ?? stopEpoch;
  if (myEpoch !== stopEpoch) return;
  const ctx = await ensureAudioContextRunning();
  if (myEpoch !== stopEpoch) return;
  const when = params.when ?? ctx.currentTime;

  // Toggle off latched Loop pad if already sounding on manual trigger
  if (!seedKey && pad.mode === 'loop') {
    const existingLoop = Array.from(activeVoices).filter(
      (v) => v.padId === pad.id && v.mode === 'loop' && !v.stopping,
    );
    if (existingLoop.length > 0) {
      for (const v of existingLoop) v.fadeOut(when, Math.max(0.01, pad.releaseMs / 1000));
      notifySounding();
      return;
    }
  }

  const resolved = resolvePadSourceRegion(pad, assets, slicesByAsset, seedKey);
  if (!resolved) return;

  // Enforce global mono mode, same-pad mono retrigger, and choke groups cleanly BEFORE starting new voice
  let stoppedAny = false;
  for (const v of Array.from(activeVoices)) {
    if (v.stopping) continue;
    if (playbackMode === 'mono' || (!pad.poly && v.padId === pad.id)) {
      v.fadeOut(when, 0.005);
      stoppedAny = true;
    } else if (pad.chokeGroup > 0 && v.chokeGroup === pad.chokeGroup) {
      v.fadeOut(when, 0.01);
      stoppedAny = true;
    }
  }
  if (stoppedAny) {
    notifySounding();
  }

  let buffer: AudioBuffer;
  let usesVariant = false;
  if (pad.pitchMode === 'independent') {
    const variantParams = {
      projectId,
      asset: resolved.asset,
      startSec: resolved.startSec,
      endSec: resolved.endSec,
      reverse: pad.reverse,
      semitones: pad.semitones,
      cents: pad.cents,
      speed: pad.speed,
    };
    const cached = getCachedStretchVariant(variantParams);
    if (cached) {
      buffer = cached;
      usesVariant = true;
    } else {
      buffer = await bufferCache.getBufferWithReverse(projectId, resolved.asset, pad.reverse);
    }
  } else {
    buffer = await bufferCache.getBufferWithReverse(projectId, resolved.asset, pad.reverse);
  }
  if (myEpoch !== stopEpoch) return;

  scheduleSingleVoice({
    ctx,
    destination,
    buffer,
    pad,
    regionStartSec: resolved.startSec,
    regionEndSec: resolved.endSec,
    usesVariantBuffer: usesVariant,
    when: Math.max(when, ctx.currentTime),
    gateDurationSec: params.gateDurationSec,
    registerLive: true,
    gainMultiplier: params.gainMultiplier,
  });
}

export function releaseLivePad(padId: PadId, releaseMs: number): void {
  const ctx = getAudioContext();
  const now = ctx.currentTime;
  const relSec = Math.max(0.01, releaseMs / 1000);
  let changed = false;
  for (const v of Array.from(activeVoices)) {
    if (!v.stopping && v.padId === padId && v.mode === 'gate') {
      v.fadeOut(now, relSec);
      changed = true;
    }
  }
  if (changed) notifySounding();
}

export async function renderSinglePadOffline(params: {
  projectId: string;
  pad: Pad;
  assets: Record<string, Asset>;
  slicesByAsset: Record<string, Slice[]>;
  masterGainDb?: number;
  gateDurationSec?: number;
}): Promise<AudioBuffer | null> {
  const { projectId, pad, assets, slicesByAsset } = params;
  const resolved = resolvePadSourceRegion(pad, assets, slicesByAsset, `pad-${pad.id}`);
  if (!resolved) return null;

  let buffer: AudioBuffer;
  let usesVariant = false;
  if (pad.pitchMode === 'independent') {
    buffer = await getOrRenderStretchVariant({
      projectId,
      asset: resolved.asset,
      startSec: resolved.startSec,
      endSec: resolved.endSec,
      reverse: pad.reverse,
      semitones: pad.semitones,
      cents: pad.cents,
      speed: pad.speed,
    });
    usesVariant = true;
  } else {
    buffer = await bufferCache.getBufferWithReverse(projectId, resolved.asset, pad.reverse);
  }

  const totalSemitones = pad.semitones + pad.cents / 100;
  const rate =
    !usesVariant && pad.pitchMode === 'classic'
      ? Math.max(0.125, Math.min(8, Math.pow(2, totalSemitones / 12)))
      : 1.0;

  const rawDur = usesVariant
    ? buffer.duration
    : Math.max(0.005, resolved.endSec - resolved.startSec) / rate;
  const targetDur =
    pad.mode === 'oneshot'
      ? rawDur
      : Math.max(0.02, params.gateDurationSec ?? rawDur);

  const sr = buffer.sampleRate;
  const offline = new OfflineAudioContext(2, Math.max(64, Math.ceil(targetDur * sr)), sr);
  const master = createMasterChain(
    offline,
    undefined,
    params.masterGainDb ?? 0,
    offline.destination,
  );

  const offlineDur =
    pad.mode === 'oneshot' && targetDur > 0.03
      ? Math.max(0.02, targetDur - 0.008)
      : targetDur;

  scheduleSingleVoice({
    ctx: offline,
    destination: master.moduleBus,
    buffer,
    pad,
    regionStartSec: resolved.startSec,
    regionEndSec: resolved.endSec,
    usesVariantBuffer: usesVariant,
    when: 0,
    gateDurationSec: offlineDur,
    registerLive: false,
  });

  const out = await offline.startRendering();
  master.dispose();
  return out;
}

export async function renderSamplerPatternOffline(params: {
  projectId: string;
  pattern: SamplerPattern;
  bpm: number;
  pads: Record<PadId, Pad>;
  assets: Record<string, Asset>;
  slicesByAsset: Record<string, Slice[]>;
  masterGainDb?: number;
  seamlessSecondPass?: boolean;
  playbackMode?: 'poly' | 'mono';
}): Promise<AudioBuffer> {
  const { projectId, pattern, bpm, pads, assets, slicesByAsset } = params;
  const playbackMode = params.playbackMode ?? 'poly';
  const sr = 48000;
  const patternBeats = pattern.lengthBars * 4;
  const patternDurSec = beatsToSec(patternBeats, bpm);
  const passes = params.seamlessSecondPass ? 2 : 1;
  const totalRenderSec = patternDurSec * passes;
  const totalFrames = Math.max(64, Math.ceil(totalRenderSec * sr));

  // Pre-resolve buffers (including independent stretch variants)
  const eventBuffers = new Map<
    string,
    { buffer: AudioBuffer; usesVariant: boolean; region: ResolvedPadRegion }
  >();

  for (const ev of pattern.events) {
    const pad = pads[ev.padId];
    if (!pad) continue;
    const resolved = resolvePadSourceRegion(pad, assets, slicesByAsset, ev.id);
    if (!resolved) continue;

    let buffer: AudioBuffer;
    let usesVariant = false;
    if (pad.pitchMode === 'independent') {
      buffer = await getOrRenderStretchVariant({
        projectId,
        asset: resolved.asset,
        startSec: resolved.startSec,
        endSec: resolved.endSec,
        reverse: pad.reverse,
        semitones: pad.semitones,
        cents: pad.cents,
        speed: pad.speed,
      });
      usesVariant = true;
    } else {
      buffer = await bufferCache.getBufferWithReverse(projectId, resolved.asset, pad.reverse);
    }
    eventBuffers.set(ev.id, { buffer, usesVariant, region: resolved });
  }

  const offline = new OfflineAudioContext(2, totalFrames, sr);
  const master = createMasterChain(
    offline,
    undefined,
    params.masterGainDb ?? 0,
    offline.destination,
  );

  // Track active voices across scheduled events to enforce mono/choke cleanly offline
  const scheduledVoices: LiveVoice[] = [];

  for (let pass = 0; pass < passes; pass++) {
    const passBeatOffset = pass * patternBeats;
    const sortedEvents = pattern.events
      .map((ev) => ({
        ev,
        qBeat: quantizeBeat(ev.startBeat, pattern.quantize, pattern.swing, patternBeats),
      }))
      .sort((a, b) => a.qBeat - b.qBeat);

    for (const { ev, qBeat } of sortedEvents) {
      const pad = pads[ev.padId];
      const info = eventBuffers.get(ev.id);
      if (!pad || !info) continue;

      const when = beatsToSec(passBeatOffset + qBeat, bpm);
      for (const prev of scheduledVoices) {
        if (prev.stopping) continue;
        if (playbackMode === 'mono' || (!pad.poly && prev.padId === pad.id)) {
          prev.fadeOut(when, 0.005);
        } else if (pad.chokeGroup > 0 && prev.chokeGroup === pad.chokeGroup) {
          prev.fadeOut(when, 0.01);
        }
      }

      const gateDurSec =
        ev.durationBeats !== undefined
          ? beatsToSec(ev.durationBeats, bpm)
          : pad.mode !== 'oneshot'
            ? beatsToSec(0.5, bpm)
            : undefined;

      const v = scheduleSingleVoice({
        ctx: offline,
        destination: master.moduleBus,
        buffer: info.buffer,
        pad,
        regionStartSec: info.region.startSec,
        regionEndSec: info.region.endSec,
        usesVariantBuffer: info.usesVariant,
        when,
        gateDurationSec: gateDurSec,
        registerLive: false,
      });
      if (v) scheduledVoices.push(v);
    }
  }

  const fullRendered = await offline.startRendering();
  master.dispose();

  if (!params.seamlessSecondPass) {
    return fullRendered;
  }

  // Keep only the second pass so release tails from end of pass 1 wrap into start of loop
  const passFrames = Math.round(patternDurSec * sr);
  const sliceFrames = Math.min(passFrames, fullRendered.length - passFrames);
  const outCtx = new OfflineAudioContext(2, Math.max(64, sliceFrames), sr);
  const trimmed = outCtx.createBuffer(2, Math.max(64, sliceFrames), sr);
  for (let ch = 0; ch < 2; ch++) {
    const srcArr = fullRendered.getChannelData(ch);
    trimmed.copyToChannel(srcArr.subarray(passFrames, passFrames + sliceFrames), ch);
  }
  return trimmed;
}
