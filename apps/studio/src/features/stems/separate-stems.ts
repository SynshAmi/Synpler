import { nanoid } from 'nanoid';
import { bufferCache } from '../../audio/engine/buffer-cache.js';
import { getAudioContext } from '../../audio/engine/context.js';
import { AppError, toAppError } from '../../errors.js';
import { useJobsStore } from '../../jobs/registry.js';
import {
  createStemJobXhr,
  deleteMlJob,
  downloadStemWavXhr,
  pollStemJob,
  type StemModelId,
  type StemType,
} from '../../ml/client.js';
import { addStemAssetsAction } from '../../state/actions/stems.js';
import type { Asset } from '../../state/schema.js';
import { useStudioStore } from '../../state/store.js';
import { removeOpfsEntry, writeAssetBytes, writePeaksBytes } from '../../storage/opfs.js';
import { computePeaksInWorker, encodeWavInWorker } from '../../workers/codec-client.js';
import { runAssetAnalysis } from '../analysis/run-analysis.js';

function capitalize(s: string): string {
  return s ? s[0]!.toUpperCase() + s.slice(1) : s;
}

async function resampleBufferTo44kStereo(buf: AudioBuffer): Promise<AudioBuffer> {
  if (buf.sampleRate === 44100 && buf.numberOfChannels === 2) {
    return buf;
  }
  const len = Math.max(1, Math.ceil(buf.duration * 44100));
  const offline = new OfflineAudioContext(2, len, 44100);
  const src = offline.createBufferSource();
  src.buffer = buf;
  src.connect(offline.destination);
  src.start(0);
  return offline.startRendering();
}

export async function runStemSeparation(
  assetId: string,
  model: StemModelId,
): Promise<Asset[] | null> {
  const { project } = useStudioStore.getState();
  const source = project.assets[assetId];
  if (!source) return null;

  const ac = new AbortController();
  let remoteJobId: string | null = null;

  const jobId = useJobsStore.getState().startJob({
    kind: 'stems',
    label: `Separating ${source.name} (${model === 'htdemucs_6s' ? '6 stems' : '4 stems'})`,
    progress: 0.05,
    stage: 'preparing',
    cancel: () => {
      ac.abort();
      if (remoteJobId) void deleteMlJob(remoteJobId);
    },
  });

  const removeStemFiles = async (id: string) => {
    await removeOpfsEntry(['projects', project.id, 'assets'], `${id}.wav`).catch(() => {});
    await removeOpfsEntry(['projects', project.id, 'peaks'], `${id}.bin`).catch(() => {});
  };

  const cleanupCreatedOpfs = async (assetsToClean: Asset[]) => {
    for (const item of assetsToClean) {
      await removeStemFiles(item.id);
    }
  };

  try {
    // 1. Prepare 44.1 kHz stereo WAV
    const rawBuf = await bufferCache.getBuffer(project.id, source);
    if (ac.signal.aborted) return null;
    const stereo44 = await resampleBufferTo44kStereo(rawBuf);
    if (ac.signal.aborted) return null;

    const wavBytes = await encodeWavInWorker(
      [stereo44.getChannelData(0), stereo44.getChannelData(1)],
      44100,
      16,
    );
    if (ac.signal.aborted) return null;

    const wavCopy = new Uint8Array(wavBytes.byteLength);
    wavCopy.set(wavBytes);
    const wavBlob = new Blob([wavCopy.buffer], { type: 'audio/wav' });

    // 2. Upload with live % progress
    useJobsStore.getState().updateJob(jobId, { progress: 0.12, stage: 'uploading 0%' });
    const created = await createStemJobXhr(
      wavBlob,
      model,
      (frac) => {
        useJobsStore.getState().updateJob(jobId, {
          progress: 0.12 + frac * 0.18,
          stage: `uploading ${Math.round(frac * 100)}%`,
        });
      },
      ac.signal,
    );
    remoteJobId = created.jobId;
    if (ac.signal.aborted) {
      void deleteMlJob(remoteJobId);
      return null;
    }

    // 3. Poll status every 1 s
    let finalStems: Array<{ name: StemType; url: string; bytes: number }> = [];
    while (!ac.signal.aborted) {
      const status = await pollStemJob(remoteJobId, ac.signal);
      if (status.status === 'queued') {
        useJobsStore.getState().updateJob(jobId, {
          progress: 0.32,
          stage: `queued (#${status.queuePosition ?? 1})`,
        });
      } else if (status.status === 'running') {
        useJobsStore.getState().updateJob(jobId, {
          progress: 0.35 + status.progress * 0.4,
          stage: `separating ${Math.round(status.progress * 100)}%`,
        });
      } else if (status.status === 'done') {
        finalStems = status.stems ?? [];
        break;
      } else if (status.status === 'failed') {
        const code = status.error?.code;
        if (code === 'GPU_OOM') {
          throw new AppError(
            'ML_ERROR',
            'ML backend ran out of GPU memory. Try a shorter clip or CPU mode.',
            status.error?.message,
          );
        }
        throw new AppError('ML_ERROR', status.error?.message || 'Stem separation failed.');
      } else if (status.status === 'cancelled') {
        return null;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }

    if (ac.signal.aborted || finalStems.length === 0) {
      return null;
    }

    // 4. Download stems & write OPFS BEFORE dispatching state
    const createdAssets: Asset[] = [];
    const ctx = getAudioContext();

    for (let i = 0; i < finalStems.length; i++) {
      const stemInfo = finalStems[i]!;
      useJobsStore.getState().updateJob(jobId, {
        progress: 0.75 + (i / finalStems.length) * 0.2,
        stage: `downloading ${stemInfo.name}`,
      });
      const bytes = await downloadStemWavXhr(stemInfo.url, () => {}, ac.signal);
      if (ac.signal.aborted) {
        await cleanupCreatedOpfs(createdAssets);
        return null;
      }

      useJobsStore.getState().updateJob(jobId, { stage: `saving ${stemInfo.name}` });
      const stemAssetId = nanoid();
      await writeAssetBytes(project.id, stemAssetId, 'wav', bytes);
      if (ac.signal.aborted) {
        await removeStemFiles(stemAssetId);
        await cleanupCreatedOpfs(createdAssets);
        return null;
      }

      const bufCopy = new Uint8Array(bytes.byteLength);
      bufCopy.set(bytes);
      const decoded = await ctx.decodeAudioData(bufCopy.buffer);
      const chs = [
        decoded.getChannelData(0),
        decoded.numberOfChannels >= 2 ? decoded.getChannelData(1) : decoded.getChannelData(0),
      ];
      const peaks = await computePeaksInWorker(chs);
      await writePeaksBytes(project.id, stemAssetId, peaks);

      createdAssets.push({
        id: stemAssetId,
        name: `${source.name} — ${capitalize(stemInfo.name)}`,
        kind: 'stem',
        file: {
          name: `${stemAssetId}.wav`,
          mime: 'audio/wav',
          bytes: bytes.byteLength,
        },
        durationSec: decoded.duration,
        sampleRate: decoded.sampleRate,
        channels: decoded.numberOfChannels >= 2 ? 2 : 1,
        inbox: false,
        createdAt: new Date().toISOString(),
        origin: {
          parentAssetId: source.id,
          stemType: stemInfo.name,
          stemModel: model,
        },
      });
    }

    if (ac.signal.aborted) {
      await cleanupCreatedOpfs(createdAssets);
      return null;
    }

    addStemAssetsAction(source.name, createdAssets);
    for (const s of createdAssets) {
      void runAssetAnalysis(s.id);
    }

    // Delete job temp files from ML backend
    if (remoteJobId) void deleteMlJob(remoteJobId);

    useJobsStore.getState().completeJob(jobId, {
      actionLabel: 'Preview Stems',
      onAction: () => {
        useStudioStore.getState().setUi({
          selectedAssetId: source.id,
          bottomEditorOpen: true,
          bottomEditorMode: 'editor',
        });
      },
    });
    useStudioStore.getState().setUi({
      selectedAssetId: source.id,
      bottomEditorOpen: true,
      bottomEditorMode: 'editor',
    });
    return createdAssets;
  } catch (err) {
    if (remoteJobId && ac.signal.aborted) {
      void deleteMlJob(remoteJobId);
    }
    if (ac.signal.aborted) return null;
    const appErr = toAppError(err, 'ML_ERROR', 'Stem separation failed');
    useJobsStore.getState().failJob(jobId, appErr.userMessage, appErr.detail, () => {
      void runStemSeparation(assetId, model);
    });
    return null;
  }
}
