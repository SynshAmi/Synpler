import type { StudioHandoffRequest } from '@synpler/shared';
import { nanoid } from 'nanoid';
import { computeSamplePeakDbfs } from '../audio/dsp/analysis.js';
import { secToBeats } from '../audio/dsp/time.js';
import { getAudioContext } from '../audio/engine/context.js';
import { transportEngine } from '../audio/engine/transport.js';
import { runAssetAnalysis } from '../features/analysis/run-analysis.js';
import { placeAssetOnTrackAction } from '../state/actions/daw.js';
import {
  addAssetAction,
  addTrackAction,
  setAssetAnalysisCache,
  setProjectBpmAction,
  setProjectKeyAction,
} from '../state/actions/project.js';
import type { Asset } from '../state/schema.js';
import { useStudioStore } from '../state/store.js';
import { enqueueSave, flushAutosave } from '../storage/autosave.js';
import { createNewProject, openProjectById } from '../storage/bootstrap.js';
import { writeAssetBytes, writePeaksBytes } from '../storage/opfs.js';
import {
  consumePendingHandoff,
  readStagedCaptureMeta,
  readStagedCaptureWav,
} from '../storage/staged.js';
import { computePeaksInWorker } from '../workers/codec-client.js';

const consumedRequests = new Set<string>();

function readUrlHandoff(): StudioHandoffRequest | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const captureId = params.get('handoff');
  if (!captureId) return null;
  const mode = params.get('mode') === 'existing' ? 'existing' : 'new';
  const projectId = params.get('projectId') || undefined;
  const projectName = params.get('projectName') || undefined;

  // Clean URL query cleanly so browser reloads do not re-import
  params.delete('handoff');
  params.delete('mode');
  params.delete('projectId');
  params.delete('projectName');
  const qs = params.toString();
  const nextUrl = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`;
  window.history.replaceState(null, '', nextUrl);

  return {
    captureId,
    mode,
    projectId,
    projectName,
    requestedAt: `url:${captureId}:${mode}:${projectId ?? ''}`,
  };
}

export async function executeStudioHandoff(req: StudioHandoffRequest): Promise<boolean> {
  const dedupeKey = `${req.captureId}:${req.requestedAt}`;
  if (consumedRequests.has(dedupeKey)) return false;
  consumedRequests.add(dedupeKey);
  await consumePendingHandoff();

  const wavBytes = await readStagedCaptureWav(req.captureId);
  if (!wavBytes) {
    useStudioStore.getState().setUi({
      captureNotice: 'Recorded audio was not found in browser storage.',
    });
    return false;
  }

  const meta = await readStagedCaptureMeta();
  const matchedMeta = meta && meta.captureId === req.captureId ? meta : null;

  const ctx = getAudioContext();
  const wavCopy = new Uint8Array(wavBytes.byteLength);
  wavCopy.set(wavBytes);
  const decoded = await ctx.decodeAudioData(wavCopy.buffer);
  const channels: Float32Array[] = [];
  for (let i = 0; i < Math.min(2, decoded.numberOfChannels); i++) {
    channels.push(decoded.getChannelData(i));
  }
  const peaksBytes = await computePeaksInWorker(channels);
  const peakDb = computeSamplePeakDbfs(decoded.getChannelData(0));

  if (req.mode === 'new') {
    const projTitle = req.projectName?.trim() || matchedMeta?.title || 'Captured Project';
    await createNewProject(projTitle);
    if (matchedMeta?.bpm && matchedMeta.bpm >= 40 && matchedMeta.bpm <= 220) {
      setProjectBpmAction(matchedMeta.bpm);
    }
    if (matchedMeta?.key) {
      setProjectKeyAction(matchedMeta.key, matchedMeta.scale ?? 'major');
    }
  } else if (req.mode === 'existing' && req.projectId) {
    await openProjectById(req.projectId);
  }

  const state = useStudioStore.getState();
  const projectId = state.project.id;
  const assetId = nanoid();
  await writeAssetBytes(projectId, assetId, 'wav', wavBytes);
  await writePeaksBytes(projectId, assetId, peaksBytes);

  const title = matchedMeta?.title || 'Tab Recording';
  const asset: Asset = {
    id: assetId,
    name: title,
    kind: 'capture',
    file: {
      name: `${assetId}.wav`,
      mime: 'audio/wav',
      bytes: wavBytes.byteLength,
    },
    durationSec: decoded.duration,
    sampleRate: decoded.sampleRate,
    channels: decoded.numberOfChannels >= 2 ? 2 : 1,
    inbox: false,
    createdAt: new Date().toISOString(),
    origin: {
      capture: {
        title,
        url: matchedMeta?.url || '',
        startedAt: matchedMeta?.startedAt || new Date().toISOString(),
        silent: matchedMeta?.silent ?? peakDb < -60,
      },
    },
  };

  addAssetAction(asset, true);

  if (matchedMeta && (matchedMeta.bpm !== undefined || matchedMeta.key)) {
    setAssetAnalysisCache(asset.id, {
      status: 'done',
      peakDb,
      bpm: matchedMeta.bpm,
      bpmConfidence: matchedMeta.bpmConfidence,
      key: matchedMeta.key,
      scale: matchedMeta.scale,
      keyStrength: matchedMeta.keyStrength,
      analyzerVersion: 'essentia-0.1.3-m2',
    });
  }
  void runAssetAnalysis(asset.id, true);

  const cur = useStudioStore.getState();
  const audioTrack =
    cur.project.daw.trackOrder
      .map((id) => cur.project.daw.tracks[id])
      .find((t) => t && (t.kind ?? 'audio') === 'audio') ??
    (() => {
      const tid = addTrackAction('Audio Track', 'audio');
      return tid ? useStudioStore.getState().project.daw.tracks[tid] : undefined;
    })();

  if (audioTrack) {
    const existingClips = Object.values(useStudioStore.getState().project.daw.clips).filter(
      (c) => c.trackId === audioTrack.id,
    );
    const bpm = useStudioStore.getState().project.bpm;
    let startBeat = 0;
    if (existingClips.length > 0) {
      let maxEndBeat = 0;
      for (const c of existingClips) {
        const lenBeats =
          c.loop && c.loopLengthBeats !== undefined
            ? c.loopLengthBeats
            : secToBeats(Math.max(0.05, c.sourceEndSec - c.sourceStartSec), bpm);
        maxEndBeat = Math.max(maxEndBeat, c.startBeat + lenBeats);
      }
      startBeat = Math.ceil(maxEndBeat);
    }

    const clipId = placeAssetOnTrackAction(asset.id, audioTrack.id, startBeat);
    useStudioStore.getState().setUi({
      activeScreen: 'studio',
      activeTab: 'daw',
      sidebarOpen: false,
      bottomEditorOpen: false,
      selectedTrackId: audioTrack.id,
      selectedClipIds: clipId ? [clipId] : [],
      selectedAssetId: asset.id,
    });
    if (startBeat === 0) {
      transportEngine.seek(0);
    } else {
      transportEngine.seek(startBeat);
    }
  }

  await enqueueSave(useStudioStore.getState().project);
  await flushAutosave();
  return true;
}

export async function processInitialHandoff(): Promise<void> {
  const fromUrl = readUrlHandoff();
  const pending = await consumePendingHandoff();
  const req = fromUrl ?? pending;
  if (!req) return;
  await executeStudioHandoff(req);
}
