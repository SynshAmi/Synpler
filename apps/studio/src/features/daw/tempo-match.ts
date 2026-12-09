import { nanoid } from 'nanoid';
import { computeTempoMatchRatio } from '../../audio/dsp/daw-helpers.js';
import { bufferCache } from '../../audio/engine/buffer-cache.js';
import { renderStretchAudioChannels } from '../../audio/engine/variants.js';
import { AppError, toAppError } from '../../errors.js';
import { useJobsStore } from '../../jobs/registry.js';
import { applyTempoMatchToClipAction } from '../../state/actions/daw.js';
import { addAssetAction } from '../../state/actions/project.js';
import type { Asset } from '../../state/schema.js';
import { useStudioStore } from '../../state/store.js';
import { writeAssetBytes, writePeaksBytes } from '../../storage/opfs.js';
import { computePeaksInWorker, encodeWavInWorker } from '../../workers/codec-client.js';
import { runAssetAnalysis } from '../analysis/run-analysis.js';

export async function matchAssetToProjectTempo(
  assetId: string,
  opts?: { clipId?: string },
): Promise<{ assetId?: string; warning?: string; error?: string }> {
  const { project } = useStudioStore.getState();
  const asset = project.assets[assetId];
  if (!asset) return { error: 'Asset not found.' };

  const sourceBpm = asset.overrides?.bpm ?? asset.analysis?.bpm;
  const check = computeTempoMatchRatio(sourceBpm, project.bpm);
  if (!check.ok) {
    return { error: check.reason };
  }

  const lowConfidenceWarning =
    asset.overrides?.bpm === undefined && asset.analysis?.bpmConfidenceLevel === 'low'
      ? 'Source BPM confidence is low; tempo match may be inaccurate.'
      : undefined;

  const jobId = useJobsStore.getState().startJob({
    kind: 'render',
    label: `Tempo-matching ${asset.name} to ${project.bpm} BPM`,
    progress: 0.2,
  });

  try {
    const buf = await bufferCache.getBuffer(project.id, asset);
    const l = buf.getChannelData(0);
    const r = buf.numberOfChannels >= 2 ? buf.getChannelData(1) : l;
    const stretched = await renderStretchAudioChannels([l, r], buf.sampleRate, 0, check.ratio);

    useJobsStore.getState().updateJob(jobId, { progress: 0.65 });
    const chs = [stretched.getChannelData(0), stretched.getChannelData(1)];
    const wavBytes = await encodeWavInWorker(chs, stretched.sampleRate, 24);
    const peaksBytes = await computePeaksInWorker(chs);

    const newAssetId = nanoid();
    const labelName = `${asset.name} @ ${project.bpm} BPM`;
    await writeAssetBytes(project.id, newAssetId, 'wav', wavBytes);
    await writePeaksBytes(project.id, newAssetId, peaksBytes);

    const newAsset: Asset = {
      id: newAssetId,
      name: labelName,
      kind: 'tempo-match',
      file: { name: `${newAssetId}.wav`, mime: 'audio/wav', bytes: wavBytes.byteLength },
      durationSec: stretched.duration,
      sampleRate: stretched.sampleRate,
      channels: 2,
      inbox: false,
      createdAt: new Date().toISOString(),
      origin: {
        parentAssetId: asset.id,
        tempoMatch: { fromBpm: sourceBpm!, toBpm: project.bpm },
      },
    };

    if (opts?.clipId) {
      applyTempoMatchToClipAction(opts.clipId, newAsset, check.ratio);
    } else {
      addAssetAction(newAsset, false);
    }
    void runAssetAnalysis(newAssetId);

    useJobsStore.getState().completeJob(jobId, {
      actionLabel: 'Open in Lab',
      onAction: () => {
        useStudioStore.getState().setUi({ selectedAssetId: newAssetId, activeTab: 'lab' });
      },
    });
    return { assetId: newAssetId, warning: lowConfidenceWarning };
  } catch (err) {
    const appErr =
      err instanceof AppError
        ? err
        : toAppError(err, 'AUDIO_ENGINE_ERROR', 'Tempo match failed');
    useJobsStore.getState().failJob(jobId, appErr.userMessage, appErr.detail);
    return { error: appErr.userMessage };
  }
}
