import { nanoid } from 'nanoid';
import { findArrangementEndBeat, trimRenderTailFrames } from '../../audio/dsp/daw-helpers.js';
import { beatsToSec } from '../../audio/dsp/time.js';
import { buildBufferLookupForProject } from '../../audio/engine/buffer-cache.js';
import { ensureAudioContextRunning } from '../../audio/engine/context.js';
import { renderDaw } from '../../audio/engine/render.js';
import { toAppError } from '../../errors.js';
import { useJobsStore } from '../../jobs/registry.js';
import { addAssetAction } from '../../state/actions/project.js';
import type { Asset } from '../../state/schema.js';
import { useStudioStore } from '../../state/store.js';
import { writeAssetBytes, writePeaksBytes } from '../../storage/opfs.js';
import {
  computePeaksInWorker,
  encodeMp3InWorker,
  encodeWavInWorker,
} from '../../workers/codec-client.js';
import { runAssetAnalysis } from '../analysis/run-analysis.js';

export interface MixExportOptions {
  range: 'arrangement' | 'loop';
  format: 'wav' | 'mp3';
  wavBitDepth?: 16 | 24;
  mp3Kbps?: 192 | 320;
}

function downloadBlob(bytes: Uint8Array, mime: string, fileName: string): void {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export async function exportDawMix(opts: MixExportOptions): Promise<Uint8Array | null> {
  const { project } = useStudioStore.getState();
  const ac = new AbortController();
  const ext = opts.format;
  const fileName = `${project.name} - mix.${ext}`;

  const jobId = useJobsStore.getState().startJob({
    kind: 'export',
    label: `Exporting ${fileName}`,
    progress: 0.1,
    cancel: () => ac.abort(),
  });

  try {
    await ensureAudioContextRunning();
    if (ac.signal.aborted) return null;

    const fromBeat = opts.range === 'loop' ? project.daw.loopRegion.startBeat : 0;
    const untilBeat =
      opts.range === 'loop'
        ? Math.max(fromBeat + 0.25, project.daw.loopRegion.endBeat)
        : findArrangementEndBeat(project);

    const needed: Array<{ assetId: string; reverse: boolean }> = [];
    const seen = new Set<string>();
    for (const clip of Object.values(project.daw.clips)) {
      const k = `${clip.assetId}:${clip.reverse}`;
      if (!seen.has(k)) {
        seen.add(k);
        needed.push({ assetId: clip.assetId, reverse: clip.reverse });
      }
    }

    const lookup = await buildBufferLookupForProject(project.id, project.assets, needed);
    if (ac.signal.aborted) return null;

    useJobsStore.getState().updateJob(jobId, { progress: 0.35, stage: 'Rendering mix' });
    const tailSec = opts.range === 'arrangement' ? 3.0 : 0;
    const buf = await renderDaw(project, { fromBeat, untilBeat }, lookup, { tailSec });
    if (ac.signal.aborted) return null;

    const minFrames = Math.round(beatsToSec(untilBeat - fromBeat, project.bpm) * buf.sampleRate);
    const lRaw = buf.getChannelData(0);
    const rRaw = buf.getChannelData(1);
    const trimmedLen =
      opts.range === 'arrangement'
        ? trimRenderTailFrames([lRaw, rRaw], minFrames, -80)
        : Math.min(lRaw.length, Math.max(1, minFrames));

    const channels = [lRaw.subarray(0, trimmedLen), rRaw.subarray(0, trimmedLen)];
    useJobsStore.getState().updateJob(jobId, { progress: 0.65, stage: 'Encoding' });

    let bytes: Uint8Array;
    if (opts.format === 'mp3') {
      bytes = await encodeMp3InWorker(
        channels,
        buf.sampleRate,
        opts.mp3Kbps ?? 320,
        (frac) => {
          useJobsStore.getState().updateJob(jobId, { progress: 0.65 + frac * 0.3 });
        },
      );
      if (ac.signal.aborted) return null;
      downloadBlob(bytes, 'audio/mpeg', fileName);
    } else {
      bytes = await encodeWavInWorker(channels, buf.sampleRate, opts.wavBitDepth ?? 16);
      if (ac.signal.aborted) return null;
      downloadBlob(bytes, 'audio/wav', fileName);
    }

    useJobsStore.getState().completeJob(jobId);
    return bytes;
  } catch (err) {
    if (ac.signal.aborted) return null;
    const appErr = toAppError(err, 'AUDIO_ENGINE_ERROR', 'Mix export failed');
    useJobsStore.getState().failJob(jobId, appErr.userMessage, appErr.detail);
    return null;
  }
}

export async function resampleLoopToAsset(opts: {
  onlySelectedTrackId?: string;
}): Promise<string | null> {
  const { project } = useStudioStore.getState();
  const { startBeat, endBeat } = project.daw.loopRegion;
  if (endBeat <= startBeat) return null;

  const includeTrackIds = opts.onlySelectedTrackId
    ? new Set([opts.onlySelectedTrackId])
    : undefined;

  const hasMatchingClips = Object.values(project.daw.clips).some(
    (c) => !includeTrackIds || includeTrackIds.has(c.trackId),
  );
  if (!hasMatchingClips) return null;

  const ac = new AbortController();
  const jobId = useJobsStore.getState().startJob({
    kind: 'render',
    label: 'Resampling DAW loop region',
    progress: 0.15,
    cancel: () => ac.abort(),
  });

  try {
    await ensureAudioContextRunning();

    const needed: Array<{ assetId: string; reverse: boolean }> = [];
    const seen = new Set<string>();
    for (const clip of Object.values(project.daw.clips)) {
      if (includeTrackIds && !includeTrackIds.has(clip.trackId)) continue;
      const k = `${clip.assetId}:${clip.reverse}`;
      if (!seen.has(k)) {
        seen.add(k);
        needed.push({ assetId: clip.assetId, reverse: clip.reverse });
      }
    }

    const lookup = await buildBufferLookupForProject(project.id, project.assets, needed);
    if (ac.signal.aborted) return null;

    const rendered = await renderDaw(project, { fromBeat: startBeat, untilBeat: endBeat }, lookup, {
      tailSec: 0,
      includeTrackIds,
    });
    if (ac.signal.aborted) return null;

    const chs = [rendered.getChannelData(0), rendered.getChannelData(1)];
    const wavBytes = await encodeWavInWorker(chs, rendered.sampleRate, 24);
    const peaksBytes = await computePeaksInWorker(chs);
    if (ac.signal.aborted) return null;

    const assetId = nanoid();
    const fileName = `${project.name}-resample.wav`;
    await writeAssetBytes(project.id, assetId, 'wav', wavBytes);
    await writePeaksBytes(project.id, assetId, peaksBytes);

    const asset: Asset = {
      id: assetId,
      name: `${project.name} Resample`,
      kind: 'resample',
      file: { name: fileName, mime: 'audio/wav', bytes: wavBytes.byteLength },
      durationSec: rendered.duration,
      sampleRate: rendered.sampleRate,
      channels: 2,
      inbox: false,
      createdAt: new Date().toISOString(),
    };

    addAssetAction(asset, false);
    void runAssetAnalysis(assetId);
    useJobsStore.getState().completeJob(jobId, {
      actionLabel: 'Send to Sampler',
      onAction: () => {
        useStudioStore.getState().mutateProject('Set Sampler source', (draft) => {
          draft.sampler.sourceAssetId = assetId;
        });
        useStudioStore.getState().setUi({ activeTab: 'sampler' });
      },
    });
    return assetId;
  } catch (err) {
    if (ac.signal.aborted) return null;
    const appErr = toAppError(err, 'AUDIO_ENGINE_ERROR', 'Resample failed');
    useJobsStore.getState().failJob(jobId, appErr.userMessage, appErr.detail);
    return null;
  }
}
