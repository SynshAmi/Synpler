import { nanoid } from 'nanoid';
import { bufferCache } from '../../audio/engine/buffer-cache.js';
import { toAppError } from '../../errors.js';
import { useJobsStore } from '../../jobs/registry.js';
import { addAssetAction } from '../../state/actions/project.js';
import type { Asset } from '../../state/schema.js';
import { useStudioStore } from '../../state/store.js';
import { writeAssetBytes, writePeaksBytes } from '../../storage/opfs.js';
import { computePeaksInWorker, encodeWavInWorker } from '../../workers/codec-client.js';
import { runAssetAnalysis } from '../analysis/run-analysis.js';

export function sliceAudioBufferChannels(
  buf: AudioBuffer,
  startSec: number,
  endSec: number,
): { channels: Float32Array[]; startSample: number; endSample: number } {
  const sr = buf.sampleRate;
  const total = buf.length;
  const startSample = Math.max(0, Math.min(total - 1, Math.round(startSec * sr)));
  const endSample = Math.max(startSample + 1, Math.min(total, Math.round(endSec * sr)));
  const numCh = Math.min(2, buf.numberOfChannels);
  const channels: Float32Array[] = [];
  for (let ch = 0; ch < numCh; ch++) {
    channels.push(buf.getChannelData(ch).slice(startSample, endSample));
  }
  return { channels, startSample, endSample };
}

export async function cropRegionToNewAsset(
  assetId: string,
  startSec: number,
  endSec: number,
): Promise<string | null> {
  const store = useStudioStore.getState();
  const project = store.project;
  const sourceAsset = project.assets[assetId];
  if (!sourceAsset) return null;

  const jobId = useJobsStore.getState().startJob({
    kind: 'render',
    label: `Cropping ${sourceAsset.name}`,
    progress: 0.2,
  });

  try {
    const buf = await bufferCache.getBuffer(project.id, sourceAsset);
    const { channels, startSample, endSample } = sliceAudioBufferChannels(buf, startSec, endSec);
    const actualStartSec = startSample / buf.sampleRate;
    const actualEndSec = endSample / buf.sampleRate;
    const durationSec = (endSample - startSample) / buf.sampleRate;

    const wavBytes = await encodeWavInWorker(channels, buf.sampleRate, 24);
    const peaksBytes = await computePeaksInWorker(channels);

    const newAssetId = nanoid();
    const fileName = `${sourceAsset.name}-crop.wav`;

    // OPFS writes complete before state dispatch
    await writeAssetBytes(project.id, newAssetId, 'wav', wavBytes);
    await writePeaksBytes(project.id, newAssetId, peaksBytes);

    const newAsset: Asset = {
      id: newAssetId,
      name: `${sourceAsset.name} (crop)`,
      kind: 'crop',
      file: {
        name: fileName,
        mime: 'audio/wav',
        bytes: wavBytes.byteLength,
      },
      durationSec,
      sampleRate: buf.sampleRate,
      channels: channels.length >= 2 ? 2 : 1,
      inbox: false,
      createdAt: new Date().toISOString(),
      origin: {
        parentAssetId: sourceAsset.id,
        region: { startSec: actualStartSec, endSec: actualEndSec },
      },
    };

    addAssetAction(newAsset, false);
    void runAssetAnalysis(newAssetId);

    useJobsStore.getState().completeJob(jobId, {
      actionLabel: 'Open Crop',
      onAction: () => {
        useStudioStore.getState().setUi({ selectedAssetId: newAssetId, activeTab: 'lab' });
      },
    });
    return newAssetId;
  } catch (err) {
    const appErr = toAppError(err, 'AUDIO_ENGINE_ERROR', 'Failed to crop region');
    useJobsStore.getState().failJob(jobId, appErr.userMessage, appErr.detail);
    return null;
  }
}

export async function exportRegionAsWav(
  assetId: string,
  startSec: number,
  endSec: number,
): Promise<Uint8Array | null> {
  const store = useStudioStore.getState();
  const project = store.project;
  const sourceAsset = project.assets[assetId];
  if (!sourceAsset) return null;

  const jobId = useJobsStore.getState().startJob({
    kind: 'export',
    label: `Exporting region of ${sourceAsset.name}`,
    progress: 0.25,
  });

  try {
    const buf = await bufferCache.getBuffer(project.id, sourceAsset);
    const { channels } = sliceAudioBufferChannels(buf, startSec, endSec);
    const wavBytes = await encodeWavInWorker(channels, buf.sampleRate, 24);

    const copy = new Uint8Array(wavBytes.byteLength);
    copy.set(wavBytes);
    const blob = new Blob([copy.buffer], { type: 'audio/wav' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${sourceAsset.name}-region.wav`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);

    useJobsStore.getState().completeJob(jobId);
    return wavBytes;
  } catch (err) {
    const appErr = toAppError(err, 'AUDIO_ENGINE_ERROR', 'Failed to export region WAV');
    useJobsStore.getState().failJob(jobId, appErr.userMessage, appErr.detail);
    return null;
  }
}
