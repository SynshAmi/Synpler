import type {
  Asset,
  Pad,
  PadId,
  Sequence,
  Slice,
} from '../../state/schema.js';
import {
  SEQ_LENGTH_BEATS,
  SEQ_STEP_COUNT,
  computeAudibleSeqRowIds,
  stepStartBeat,
  stepVelocityGain,
} from '../dsp/sequencer-helpers.js';
import { beatsToSec, dbToGain } from '../dsp/time.js';
import { bufferCache } from './buffer-cache.js';
import { triggerBuiltinDrumVoice } from './drum-synth.js';
import { createMasterChain } from './master.js';
import {
  resolvePadSourceRegion,
  scheduleSingleVoice,
  type LiveVoice,
} from './sampler-engine.js';
import { getOrRenderStretchVariant } from './variants.js';

export interface OpenHatHandle {
  triggeredAt: number;
  choke: (atWhen: number) => void;
}

export interface PreparedSeqBuffers {
  padBuffers: Map<
    PadId,
    { buffer: AudioBuffer; usesVariant: boolean; regionStartSec: number; regionEndSec: number }
  >;
  assetBuffers: Map<string, AudioBuffer>;
}

export async function prewarmSequenceBuffers(params: {
  projectId: string;
  sequence: Sequence;
  pads: Record<PadId, Pad>;
  assets: Record<string, Asset>;
  slicesByAsset: Record<string, Slice[]>;
}): Promise<PreparedSeqBuffers> {
  const padBuffers: PreparedSeqBuffers['padBuffers'] = new Map();
  const assetBuffers: PreparedSeqBuffers['assetBuffers'] = new Map();

  for (const row of params.sequence.rows) {
    if (row.source.kind === 'pad') {
      const pad = params.pads[row.source.padId];
      if (!pad || padBuffers.has(pad.id)) continue;
      const resolved = resolvePadSourceRegion(pad, params.assets, params.slicesByAsset, row.id);
      if (!resolved) continue;
      let buffer: AudioBuffer;
      let usesVariant = false;
      if (pad.pitchMode === 'independent') {
        buffer = await getOrRenderStretchVariant({
          projectId: params.projectId,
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
        buffer = await bufferCache.getBufferWithReverse(
          params.projectId,
          resolved.asset,
          pad.reverse,
        );
      }
      padBuffers.set(pad.id, {
        buffer,
        usesVariant,
        regionStartSec: resolved.startSec,
        regionEndSec: resolved.endSec,
      });
    } else if (row.source.kind === 'asset') {
      const aid = row.source.assetId;
      if (assetBuffers.has(aid)) continue;
      const asset = params.assets[aid];
      if (!asset) continue;
      const buf = await bufferCache.getBuffer(params.projectId, asset);
      assetBuffers.set(aid, buf);
    }
  }

  return { padBuffers, assetBuffers };
}

function scheduleAssetRegionHit(params: {
  ctx: BaseAudioContext;
  destination: AudioNode;
  buffer: AudioBuffer;
  startSec: number;
  endSec: number;
  velocityGain: number;
  rowGainDb: number;
  pan: number;
  when: number;
}): void {
  const { ctx, destination, buffer, startSec, endSec, velocityGain, rowGainDb, pan, when } = params;
  const safeStart = Math.max(0, Math.min(buffer.duration - 0.005, startSec));
  const safeEnd = Math.max(safeStart + 0.005, Math.min(buffer.duration, endSec));
  const dur = safeEnd - safeStart;
  const gain = velocityGain * dbToGain(rowGainDb);

  const src = ctx.createBufferSource();
  src.buffer = buffer;

  const env = ctx.createGain();
  const fade = Math.min(0.003, dur * 0.25);
  env.gain.setValueAtTime(0, when);
  env.gain.linearRampToValueAtTime(gain, when + fade);
  env.gain.setValueAtTime(gain, when + dur - fade);
  env.gain.linearRampToValueAtTime(0, when + dur);

  const panner = ctx.createStereoPanner();
  panner.pan.setValueAtTime(Math.max(-1, Math.min(1, pan)), when);

  src.connect(env);
  env.connect(panner);
  panner.connect(destination);

  src.start(when, safeStart, dur);
  src.stop(when + dur + 0.005);
}

export function scheduleSequenceStep(params: {
  ctx: BaseAudioContext;
  destination: AudioNode;
  sequence: Sequence;
  stepIndex: number;
  when: number;
  bpm: number;
  pads: Record<PadId, Pad>;
  prepared: PreparedSeqBuffers;
  activeOpenHats: OpenHatHandle[];
  activePadVoices: LiveVoice[];
  registerLive?: boolean;
}): void {
  const {
    ctx,
    destination,
    sequence,
    stepIndex,
    when,
    bpm,
    pads,
    prepared,
    activeOpenHats,
    activePadVoices,
    registerLive,
  } = params;

  const audibleIds = computeAudibleSeqRowIds(sequence.rows);

  for (const row of sequence.rows) {
    if (!audibleIds.has(row.id)) continue;
    const stepVal = row.steps[stepIndex] ?? 0;
    if (stepVal === 0) continue;
    const vel = stepVelocityGain(stepVal);

    if (row.source.kind === 'builtin') {
      if (row.source.voice === 'hatClosed') {
        for (const oh of activeOpenHats) {
          oh.choke(when);
        }
        activeOpenHats.length = 0;
      }

      const handle = triggerBuiltinDrumVoice({
        ctx,
        destination,
        voice: row.source.voice,
        tune: row.source.tune,
        decay: row.source.decay,
        velocityGain: vel,
        rowGainDb: row.gainDb,
        pan: row.pan,
        when,
      });
      if (handle.choke) {
        activeOpenHats.push({ triggeredAt: when, choke: handle.choke });
      }
    } else if (row.source.kind === 'pad') {
      const pad = pads[row.source.padId];
      const info = prepared.padBuffers.get(row.source.padId);
      if (!pad || !info) continue;

      for (const prev of activePadVoices) {
        if (prev.stopping) continue;
        if (!pad.poly && prev.padId === pad.id) {
          prev.fadeOut(when, 0.005);
        } else if (pad.chokeGroup > 0 && prev.chokeGroup === pad.chokeGroup) {
          prev.fadeOut(when, 0.01);
        }
      }

      let targetNode: AudioNode = destination;
      if (Math.abs(row.pan) > 0.0001) {
        const rowPan = ctx.createStereoPanner();
        rowPan.pan.setValueAtTime(Math.max(-1, Math.min(1, row.pan)), when);
        rowPan.connect(destination);
        targetNode = rowPan;
      }

      const v = scheduleSingleVoice({
        ctx,
        destination: targetNode,
        buffer: info.buffer,
        pad,
        regionStartSec: info.regionStartSec,
        regionEndSec: info.regionEndSec,
        usesVariantBuffer: info.usesVariant,
        when,
        gateDurationSec: pad.mode !== 'oneshot' ? beatsToSec(0.5, bpm) : undefined,
        registerLive: Boolean(registerLive),
        gainMultiplier: vel * dbToGain(row.gainDb),
      });
      if (v) activePadVoices.push(v);
    } else if (row.source.kind === 'asset') {
      const buf = prepared.assetBuffers.get(row.source.assetId);
      if (!buf) continue;
      scheduleAssetRegionHit({
        ctx,
        destination,
        buffer: buf,
        startSec: row.source.startSec,
        endSec: row.source.endSec,
        velocityGain: vel,
        rowGainDb: row.gainDb,
        pan: row.pan,
        when,
      });
    }
  }
}

export async function renderSequenceOffline(params: {
  projectId: string;
  sequence: Sequence;
  bpm: number;
  pads: Record<PadId, Pad>;
  assets: Record<string, Asset>;
  slicesByAsset: Record<string, Slice[]>;
  masterGainDb?: number;
  seamlessSecondPass?: boolean;
}): Promise<AudioBuffer> {
  const { projectId, sequence, bpm, pads, assets, slicesByAsset } = params;
  const sr = 48000;
  const seqDurSec = beatsToSec(SEQ_LENGTH_BEATS, bpm);
  const passes = params.seamlessSecondPass ? 2 : 1;
  const totalFrames = Math.max(64, Math.ceil(seqDurSec * passes * sr));

  const prepared = await prewarmSequenceBuffers({
    projectId,
    sequence,
    pads,
    assets,
    slicesByAsset,
  });

  const offline = new OfflineAudioContext(2, totalFrames, sr);
  const master = createMasterChain(
    offline,
    undefined,
    params.masterGainDb ?? 0,
    offline.destination,
  );

  const activeOpenHats: OpenHatHandle[] = [];
  const activePadVoices: LiveVoice[] = [];

  for (let pass = 0; pass < passes; pass++) {
    const passBeatOffset = pass * SEQ_LENGTH_BEATS;
    for (let stepIdx = 0; stepIdx < SEQ_STEP_COUNT; stepIdx++) {
      const beat = passBeatOffset + stepStartBeat(stepIdx, sequence.swing);
      const when = beatsToSec(beat, bpm);
      scheduleSequenceStep({
        ctx: offline,
        destination: master.moduleBus,
        sequence,
        stepIndex: stepIdx,
        when,
        bpm,
        pads,
        prepared,
        activeOpenHats,
        activePadVoices,
        registerLive: false,
      });
    }
  }

  const fullRendered = await offline.startRendering();
  master.dispose();

  if (!params.seamlessSecondPass) {
    return fullRendered;
  }

  const passFrames = Math.round(seqDurSec * sr);
  const sliceFrames = Math.min(passFrames, fullRendered.length - passFrames);
  const outCtx = new OfflineAudioContext(2, Math.max(64, sliceFrames), sr);
  const trimmed = outCtx.createBuffer(2, Math.max(64, sliceFrames), sr);
  for (let ch = 0; ch < 2; ch++) {
    const srcArr = fullRendered.getChannelData(ch);
    trimmed.copyToChannel(srcArr.subarray(passFrames, passFrames + sliceFrames), ch);
  }
  return trimmed;
}
