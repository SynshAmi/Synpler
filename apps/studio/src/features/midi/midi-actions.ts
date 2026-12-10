import { nanoid } from 'nanoid';
import { encodeStandardMidiFile } from '../../audio/dsp/midi-file.js';
import { midiPitchToPadId } from '../../audio/dsp/midi-editor.js';
import { dbToGain } from '../../audio/dsp/time.js';
import { renderMidiClipOffline } from '../../audio/engine/midi-engine.js';
import { auditionMidiKey } from '../../audio/engine/midi-instruments.js';
import { triggerLivePad } from '../../audio/engine/sampler-engine.js';
import { transportEngine } from '../../audio/engine/transport.js';
import { toAppError } from '../../errors.js';
import { useJobsStore } from '../../jobs/registry.js';
import {
  placeMidiRenderInDawAction,
  updateMidiRenderInDawAction,
} from '../../state/actions/midi.js';
import type { Asset, InstrumentId } from '../../state/schema.js';
import { useStudioStore } from '../../state/store.js';
import { writeAssetBytes, writePeaksBytes } from '../../storage/opfs.js';
import { computePeaksInWorker, encodeWavInWorker } from '../../workers/codec-client.js';
import { runAssetAnalysis } from '../analysis/run-analysis.js';

function triggerDownload(bytes: Uint8Array, mime: string, fileName: string): void {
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

export async function auditionPianoRollPitch(
  instrument: InstrumentId,
  pitch: number,
  gainDb: number,
): Promise<void> {
  const { moduleBus } = await transportEngine.getModuleBuses();
  if (instrument === 'sampler') {
    const { project } = useStudioStore.getState();
    const padId = midiPitchToPadId(pitch);
    const pad = padId ? project.sampler.pads[padId] : undefined;
    if (pad) {
      await triggerLivePad({
        projectId: project.id,
        pad,
        assets: project.assets,
        slicesByAsset: project.sampler.slicesByAsset,
        destination: moduleBus,
        playbackMode: project.sampler.playbackMode ?? 'poly',
        gainMultiplier: dbToGain(gainDb),
      });
    }
    return;
  }
  await auditionMidiKey(instrument, pitch, gainDb, moduleBus);
}

export async function renderMidiClipToAsset(clipId: string): Promise<Asset | null> {
  const { project } = useStudioStore.getState();
  const clip = project.midi.clips[clipId];
  if (!clip) return null;

  const rendered = await renderMidiClipOffline({
    clip,
    bpm: project.bpm,
    masterGainDb: project.daw.masterGainDb,
    seamlessSecondPass: true,
    project,
  });

  const chs = [rendered.getChannelData(0), rendered.getChannelData(1)];
  const wavBytes = await encodeWavInWorker(chs, rendered.sampleRate, 24);
  const peaks = await computePeaksInWorker(chs);
  const assetId = nanoid();

  await writeAssetBytes(project.id, assetId, 'wav', wavBytes);
  await writePeaksBytes(project.id, assetId, peaks);

  return {
    id: assetId,
    name: `${clip.name} (Render)`,
    kind: 'render',
    file: { name: `${assetId}.wav`, mime: 'audio/wav', bytes: wavBytes.byteLength },
    durationSec: rendered.duration,
    sampleRate: rendered.sampleRate,
    channels: 2,
    inbox: false,
    createdAt: new Date().toISOString(),
    origin: { sourceRef: { kind: 'midiClip', id: clipId } },
  };
}

export async function sendMidiClipToDaw(
  clipId: string,
  placement: 'bar1' | 'playhead' = 'bar1',
): Promise<string | null> {
  const { project, ui } = useStudioStore.getState();
  const clip = project.midi.clips[clipId];
  if (!clip) return null;

  const jobId = useJobsStore.getState().startJob({
    kind: 'render',
    label: `Rendering ${clip.name} for DAW`,
    progress: 0.3,
  });

  try {
    const renderAsset = await renderMidiClipToAsset(clipId);
    if (!renderAsset) {
      useJobsStore.getState().failJob(jobId, 'MIDI clip not found');
      return null;
    }
    const dawClipId = placeMidiRenderInDawAction({
      clipId,
      renderAsset,
      placement,
      playheadBeat: ui.transportBeat,
    });
    void runAssetAnalysis(renderAsset.id);
    useJobsStore.getState().completeJob(jobId, {
      actionLabel: 'Open DAW',
      onAction: () => useStudioStore.getState().setUi({ activeTab: 'daw' }),
    });
    return dawClipId;
  } catch (err) {
    const appErr = toAppError(err, 'AUDIO_ENGINE_ERROR', 'Failed to render MIDI clip to DAW');
    useJobsStore.getState().failJob(jobId, appErr.userMessage, appErr.detail);
    return null;
  }
}

export async function updateMidiClipInDaw(clipId: string): Promise<number> {
  const { project } = useStudioStore.getState();
  const clip = project.midi.clips[clipId];
  if (!clip) return 0;

  const jobId = useJobsStore.getState().startJob({
    kind: 'render',
    label: `Updating ${clip.name} in DAW`,
    progress: 0.3,
  });

  try {
    const renderAsset = await renderMidiClipToAsset(clipId);
    if (!renderAsset) {
      useJobsStore.getState().failJob(jobId, 'MIDI clip not found');
      return 0;
    }
    const count = updateMidiRenderInDawAction(clipId, renderAsset);
    void runAssetAnalysis(renderAsset.id);
    useJobsStore.getState().completeJob(jobId);
    return count;
  } catch (err) {
    const appErr = toAppError(err, 'AUDIO_ENGINE_ERROR', 'Failed to update MIDI clip in DAW');
    useJobsStore.getState().failJob(jobId, appErr.userMessage, appErr.detail);
    return 0;
  }
}

export function exportMidiClipFile(clipId: string): void {
  const { project } = useStudioStore.getState();
  const clip = project.midi.clips[clipId];
  if (!clip) return;
  const smfEvents = clip.notes.map((n) => ({
    pitch: n.pitch,
    startBeat: n.startBeat,
    durationBeats: n.durationBeats,
    velocity: Math.max(1, Math.min(127, Math.round(n.velocity * 127))),
  }));
  const bytes = encodeStandardMidiFile(smfEvents, project.bpm);
  triggerDownload(bytes, 'audio/midi', `${clip.name}.mid`);
}

export async function exportMidiClipWav(clipId: string): Promise<void> {
  const { project } = useStudioStore.getState();
  const clip = project.midi.clips[clipId];
  if (!clip) return;

  const rendered = await renderMidiClipOffline({
    clip,
    bpm: project.bpm,
    masterGainDb: project.daw.masterGainDb,
    seamlessSecondPass: true,
  });
  const wav = await encodeWavInWorker(
    [rendered.getChannelData(0), rendered.getChannelData(1)],
    rendered.sampleRate,
    24,
  );
  triggerDownload(wav, 'audio/wav', `${clip.name}.wav`);
}
