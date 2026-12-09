import { nanoid } from 'nanoid';
import { getAudioContext } from '../../audio/engine/context.js';
import { AppError, toAppError } from '../../errors.js';
import { useJobsStore } from '../../jobs/registry.js';
import { addAssetAction } from '../../state/actions/project.js';
import { MAX_ASSET_DURATION_SEC, type Asset } from '../../state/schema.js';
import { useStudioStore } from '../../state/store.js';
import { getAssetExtension, readAssetBytes, writeAssetBytes, writePeaksBytes } from '../../storage/opfs.js';
import { computePeaksInWorker } from '../../workers/codec-client.js';
import { runAssetAnalysis } from '../analysis/run-analysis.js';

function stripExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

export async function importAudioFiles(files: FileList | File[]): Promise<{
  importedIds: string[];
  errors: AppError[];
}> {
  const list = Array.from(files);
  const importedIds: string[] = [];
  const errors: AppError[] = [];
  const ctx = getAudioContext();

  for (let i = 0; i < list.length; i++) {
    const file = list[i]!;
    const jobId = useJobsStore.getState().startJob({
      kind: 'import',
      label: `Importing ${file.name}`,
      progress: 0.1,
    });

    try {
      const arrayBuffer = await file.arrayBuffer();
      const rawBytes = new Uint8Array(arrayBuffer);

      let decoded: AudioBuffer;
      try {
        decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
      } catch (err) {
        throw toAppError(
          err,
          'DECODE_FAILED',
          `Could not decode ${file.name}: unsupported or corrupted`,
        );
      }

      if (decoded.duration > MAX_ASSET_DURATION_SEC) {
        throw new AppError(
          'FILE_TOO_LONG',
          `${file.name} is ${(decoded.duration / 60).toFixed(1)} min long (max 10 minutes).`,
        );
      }

      useJobsStore.getState().updateJob(jobId, { progress: 0.45 });
      const projectId = useStudioStore.getState().project.id;
      const assetId = nanoid();
      const ext = getAssetExtension(file.name);

      // Write ordering (02-ARCHITECTURE.md §5.2): OPFS write & close BEFORE state dispatch
      await writeAssetBytes(projectId, assetId, ext, rawBytes);

      useJobsStore.getState().updateJob(jobId, { progress: 0.75 });
      const channels: Float32Array[] = [];
      for (let ch = 0; ch < Math.min(2, decoded.numberOfChannels); ch++) {
        channels.push(decoded.getChannelData(ch));
      }
      const peaksBytes = await computePeaksInWorker(channels);
      await writePeaksBytes(projectId, assetId, peaksBytes);

      const asset: Asset = {
        id: assetId,
        name: stripExtension(file.name),
        kind: 'import',
        file: {
          name: file.name,
          mime: file.type || 'application/octet-stream',
          bytes: rawBytes.byteLength,
        },
        durationSec: decoded.duration,
        sampleRate: decoded.sampleRate,
        channels: decoded.numberOfChannels >= 2 ? 2 : 1,
        inbox: false,
        createdAt: new Date().toISOString(),
      };

      const isFirst = i === 0;
      addAssetAction(asset, isFirst);
      importedIds.push(asset.id);
      void runAssetAnalysis(asset.id);
      useJobsStore.getState().completeJob(jobId, {
        actionLabel: 'Open in Lab',
        onAction: () => {
          useStudioStore.getState().setUi({ selectedAssetId: asset.id, activeTab: 'lab' });
        },
      });
    } catch (err) {
      const appErr = toAppError(err, 'DECODE_FAILED', `Failed to import ${file.name}`);
      console.error(appErr);
      useJobsStore.getState().failJob(jobId, appErr.userMessage, appErr.detail);
      errors.push(appErr);
    }
  }

  return { importedIds, errors };
}

export async function downloadAssetOriginal(projectId: string, asset: Asset): Promise<void> {
  const ext = getAssetExtension(asset.file.name);
  const bytes = await readAssetBytes(projectId, asset.id, ext);
  const blob = new Blob([bytes as unknown as BlobPart], { type: asset.file.mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = asset.file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
