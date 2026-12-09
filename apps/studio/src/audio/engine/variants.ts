import SignalsmithStretch from 'signalsmith-stretch';
import { bufferCache, reverseAudioBuffer } from './buffer-cache.js';
import type { Asset } from '../../state/schema.js';

export interface StretchVariantParams {
  projectId: string;
  asset: Asset;
  startSec: number;
  endSec: number;
  reverse: boolean;
  semitones: number;
  cents: number;
  speed: number;
}

interface VariantEntry {
  key: string;
  buffer: AudioBuffer;
  bytes: number;
  lastUsed: number;
}

const MAX_VARIANT_BYTES = 128 * 1024 * 1024;
const cache = new Map<string, VariantEntry>();
const latestForRegion = new Map<string, AudioBuffer>();
const inFlight = new Map<string, Promise<AudioBuffer>>();
const renderingListeners = new Set<(regionKey: string, rendering: boolean) => void>();
let totalBytes = 0;
let tick = 0;

export function buildVariantRegionKey(params: {
  projectId: string;
  assetId: string;
  startSec: number;
  endSec: number;
  reverse: boolean;
}): string {
  return `${params.projectId}:${params.assetId}:${params.startSec.toFixed(4)}:${params.endSec.toFixed(4)}:${params.reverse ? 'rev' : 'fwd'}`;
}

export function buildVariantFullKey(params: StretchVariantParams): string {
  const totalSemitones = params.semitones + params.cents / 100;
  return `${buildVariantRegionKey({
    projectId: params.projectId,
    assetId: params.asset.id,
    startSec: params.startSec,
    endSec: params.endSec,
    reverse: params.reverse,
  })}:${totalSemitones.toFixed(2)}:${params.speed.toFixed(4)}`;
}

export function onVariantRenderStatusChange(
  fn: (regionKey: string, rendering: boolean) => void,
): () => void {
  renderingListeners.add(fn);
  return () => renderingListeners.delete(fn);
}

export function getCachedStretchVariant(params: StretchVariantParams): AudioBuffer | undefined {
  const fullKey = buildVariantFullKey(params);
  const exact = cache.get(fullKey);
  if (exact) {
    exact.lastUsed = ++tick;
    return exact.buffer;
  }
  const regionKey = buildVariantRegionKey({
    projectId: params.projectId,
    assetId: params.asset.id,
    startSec: params.startSec,
    endSec: params.endSec,
    reverse: params.reverse,
  });
  return latestForRegion.get(regionKey);
}

export async function renderStretchAudioChannels(
  channels: readonly Float32Array[],
  sampleRate: number,
  semitones: number,
  rate: number,
): Promise<AudioBuffer> {
  const inputFrames = channels[0]?.length ?? 1;
  const clampedRate = Math.max(0.25, Math.min(4.0, rate));
  const inputDur = inputFrames / sampleRate;
  const outputDur = Math.max(0.02, inputDur / clampedRate);
  const outputFrames = Math.max(128, Math.ceil(outputDur * sampleRate));

  const offline = new OfflineAudioContext(2, outputFrames, sampleRate);
  const ch0 = channels[0]!.slice();
  const ch1 = (channels[1] ?? channels[0]!).slice();

  const stretch = await SignalsmithStretch(offline);
  await stretch.addBuffers([ch0, ch1]);
  stretch.connect(offline.destination);
  stretch.schedule({
    active: true,
    output: 0,
    input: 0,
    rate: clampedRate,
    semitones,
  });

  return offline.startRendering();
}

export async function getOrRenderStretchVariant(
  params: StretchVariantParams,
): Promise<AudioBuffer> {
  const fullKey = buildVariantFullKey(params);
  const existing = cache.get(fullKey);
  if (existing) {
    existing.lastUsed = ++tick;
    return existing.buffer;
  }

  const running = inFlight.get(fullKey);
  if (running) return running;

  const regionKey = buildVariantRegionKey({
    projectId: params.projectId,
    assetId: params.asset.id,
    startSec: params.startSec,
    endSec: params.endSec,
    reverse: params.reverse,
  });

  for (const l of renderingListeners) l(regionKey, true);

  const task = (async () => {
    try {
      const base = await bufferCache.getBuffer(params.projectId, params.asset);
      const sr = base.sampleRate;
      const startIdx = Math.max(0, Math.min(base.length - 1, Math.round(params.startSec * sr)));
      const endIdx = Math.max(startIdx + 1, Math.min(base.length, Math.round(params.endSec * sr)));
      const sliceLen = endIdx - startIdx;

      const offlineTmp = new OfflineAudioContext(2, sliceLen, sr);
      let sliceBuf = offlineTmp.createBuffer(base.numberOfChannels, sliceLen, sr);
      for (let c = 0; c < base.numberOfChannels; c++) {
        sliceBuf.copyToChannel(base.getChannelData(c).subarray(startIdx, endIdx), c);
      }
      if (params.reverse) {
        sliceBuf = reverseAudioBuffer(offlineTmp, sliceBuf);
      }

      const l = sliceBuf.getChannelData(0);
      const r = sliceBuf.numberOfChannels >= 2 ? sliceBuf.getChannelData(1) : l;
      const totalSemitones = params.semitones + params.cents / 100;
      const rendered = await renderStretchAudioChannels([l, r], sr, totalSemitones, params.speed);

      const bytes = rendered.length * rendered.numberOfChannels * 4;
      cache.set(fullKey, { key: fullKey, buffer: rendered, bytes, lastUsed: ++tick });
      latestForRegion.set(regionKey, rendered);
      totalBytes += bytes;

      if (totalBytes > MAX_VARIANT_BYTES) {
        const sorted = Array.from(cache.values()).sort((a, b) => a.lastUsed - b.lastUsed);
        for (const item of sorted) {
          if (totalBytes <= MAX_VARIANT_BYTES) break;
          cache.delete(item.key);
          totalBytes -= item.bytes;
        }
      }

      return rendered;
    } finally {
      inFlight.delete(fullKey);
      for (const l of renderingListeners) l(regionKey, false);
    }
  })();

  inFlight.set(fullKey, task);
  return task;
}
