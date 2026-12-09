import { mergeMonoFromChannels } from '../../audio/dsp/analysis.js';
import { bufferCache } from '../../audio/engine/buffer-cache.js';
import { toAppError } from '../../errors.js';
import { useJobsStore } from '../../jobs/registry.js';
import { setAssetAnalysisCache } from '../../state/actions/project.js';
import type { Analysis } from '../../state/schema.js';
import { useStudioStore } from '../../state/store.js';
import { analyzeMonoInWorker } from '../../workers/analysis-client.js';

const inFlight = new Map<string, Promise<Analysis | null>>();

export async function runAssetAnalysis(assetId: string, force = false): Promise<Analysis | null> {
  const existing = inFlight.get(assetId);
  if (existing && !force) return existing;

  const store = useStudioStore.getState();
  const project = store.project;
  const asset = project.assets[assetId];
  if (!asset) return null;
  if (!force && asset.analysis?.status === 'done') {
    return asset.analysis;
  }

  const task = (async () => {
    const ac = new AbortController();
    const jobId = useJobsStore.getState().startJob({
      kind: 'analysis',
      label: `Analyzing ${asset.name}`,
      progress: 0.15,
      cancel: () => ac.abort(),
    });

    try {
      const buf = await bufferCache.getBuffer(project.id, asset);
      if (ac.signal.aborted) return null;

      useJobsStore.getState().updateJob(jobId, { progress: 0.35 });
      const chs: Float32Array[] = [];
      for (let i = 0; i < buf.numberOfChannels; i++) {
        chs.push(buf.getChannelData(i));
      }
      const mono = mergeMonoFromChannels(chs);
      const analysis = await analyzeMonoInWorker(mono, buf.sampleRate);
      if (ac.signal.aborted) return null;

      // Apply only if asset still belongs to active project
      const curAsset = useStudioStore.getState().project.assets[assetId];
      if (curAsset) {
        setAssetAnalysisCache(assetId, analysis);
      }

      useJobsStore.getState().completeJob(jobId, {
        actionLabel: 'Open in Lab',
        onAction: () => {
          useStudioStore.getState().setUi({ selectedAssetId: assetId, activeTab: 'lab' });
        },
      });
      return analysis;
    } catch (err) {
      if (ac.signal.aborted) return null;
      const appErr = toAppError(err, 'AUDIO_ENGINE_ERROR', `Analysis failed for ${asset.name}`);
      const curAsset = useStudioStore.getState().project.assets[assetId];
      if (curAsset) {
        setAssetAnalysisCache(assetId, {
          status: 'failed',
          error: appErr.userMessage,
          analyzerVersion: 'essentia-0.1.3-m2',
        });
      }
      useJobsStore.getState().failJob(jobId, appErr.userMessage, appErr.detail);
      return null;
    } finally {
      inFlight.delete(assetId);
    }
  })();

  inFlight.set(assetId, task);
  return task;
}
