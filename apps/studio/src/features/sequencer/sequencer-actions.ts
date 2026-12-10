import { nanoid } from 'nanoid';
import { encodeStandardMidiFile } from '../../audio/dsp/midi-file.js';
import { sequenceToMidiNotes, stepVelocityGain } from '../../audio/dsp/sequencer-helpers.js';
import { ensureAudioContextRunning } from '../../audio/engine/context.js';
import { triggerBuiltinDrumVoice } from '../../audio/engine/drum-synth.js';
import {
  renderSequenceOffline,
} from '../../audio/engine/sequencer-engine.js';
import { bufferCache } from '../../audio/engine/buffer-cache.js';
import { triggerLivePad } from '../../audio/engine/sampler-engine.js';
import { transportEngine } from '../../audio/engine/transport.js';
import { toAppError } from '../../errors.js';
import { useJobsStore } from '../../jobs/registry.js';
import {
  placeSequenceRenderInDawAction,
  updateSequenceRenderInDawAction,
} from '../../state/actions/sequencer.js';
import type { Asset, SeqRow } from '../../state/schema.js';
import { useStudioStore } from '../../state/store.js';
import { writeAssetBytes, writePeaksBytes } from '../../storage/opfs.js';
import { computePeaksInWorker, encodeWavInWorker } from '../../workers/codec-client.js';
import { runAssetAnalysis } from '../analysis/run-analysis.js';
import { dbToGain } from '../../audio/dsp/time.js';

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

export async function auditionSeqRow(row: SeqRow): Promise<void> {
  const { project } = useStudioStore.getState();
  const ctx = await ensureAudioContextRunning();
  const { moduleBus } = await transportEngine.getModuleBuses();
  const now = ctx.currentTime + 0.01;

  if (row.source.kind === 'builtin') {
    triggerBuiltinDrumVoice({
      ctx,
      destination: moduleBus,
      voice: row.source.voice,
      tune: row.source.tune,
      decay: row.source.decay,
      velocityGain: stepVelocityGain(1),
      rowGainDb: row.gainDb,
      pan: row.pan,
      when: now,
    });
  } else if (row.source.kind === 'pad') {
    const pad = project.sampler.pads[row.source.padId];
    if (!pad) return;
    await triggerLivePad({
      projectId: project.id,
      pad,
      assets: project.assets,
      slicesByAsset: project.sampler.slicesByAsset,
      destination: moduleBus,
      when: now,
      playbackMode: project.sampler.playbackMode ?? 'poly',
    });
  } else if (row.source.kind === 'asset') {
    const asset = project.assets[row.source.assetId];
    if (!asset) return;
    const buf = await bufferCache.getBuffer(project.id, asset);
    const startSec = Math.max(0, Math.min(buf.duration - 0.01, row.source.startSec));
    const dur = Math.max(0.01, Math.min(buf.duration, row.source.endSec) - startSec);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const gain = ctx.createGain();
    gain.gain.value = 0.75 * dbToGain(row.gainDb);
    const pan = ctx.createStereoPanner();
    pan.pan.value = row.pan;
    src.connect(gain);
    gain.connect(pan);
    pan.connect(moduleBus);
    src.start(now, startSec, dur);
  }
}

export async function renderSequenceToAsset(sequenceId: string): Promise<Asset | null> {
  const { project } = useStudioStore.getState();
  const seq = project.sequencer.sequences[sequenceId];
  if (!seq) return null;

  const rendered = await renderSequenceOffline({
    projectId: project.id,
    sequence: seq,
    bpm: project.bpm,
    pads: project.sampler.pads,
    assets: project.assets,
    slicesByAsset: project.sampler.slicesByAsset,
    masterGainDb: project.daw.masterGainDb,
    seamlessSecondPass: true,
  });

  const chs = [rendered.getChannelData(0), rendered.getChannelData(1)];
  const wavBytes = await encodeWavInWorker(chs, rendered.sampleRate, 24);
  const peaks = await computePeaksInWorker(chs);
  const assetId = nanoid();

  await writeAssetBytes(project.id, assetId, 'wav', wavBytes);
  await writePeaksBytes(project.id, assetId, peaks);

  return {
    id: assetId,
    name: `${seq.name} (Render)`,
    kind: 'render',
    file: { name: `${assetId}.wav`, mime: 'audio/wav', bytes: wavBytes.byteLength },
    durationSec: rendered.duration,
    sampleRate: rendered.sampleRate,
    channels: 2,
    inbox: false,
    createdAt: new Date().toISOString(),
    origin: { sourceRef: { kind: 'sequence', id: sequenceId } },
  };
}

export async function sendSequenceToDaw(
  sequenceId: string,
  placement: 'bar1' | 'playhead' = 'bar1',
): Promise<string | null> {
  const { project, ui } = useStudioStore.getState();
  const seq = project.sequencer.sequences[sequenceId];
  if (!seq) return null;

  const jobId = useJobsStore.getState().startJob({
    kind: 'render',
    label: `Rendering ${seq.name} for DAW`,
    progress: 0.3,
  });

  try {
    const renderAsset = await renderSequenceToAsset(sequenceId);
    if (!renderAsset) {
      useJobsStore.getState().failJob(jobId, 'Sequence not found');
      return null;
    }
    const clipId = placeSequenceRenderInDawAction({
      sequenceId,
      renderAsset,
      placement,
      playheadBeat: ui.transportBeat,
    });
    void runAssetAnalysis(renderAsset.id);
    useJobsStore.getState().completeJob(jobId, {
      actionLabel: 'Open DAW',
      onAction: () => useStudioStore.getState().setUi({ activeTab: 'daw' }),
    });
    return clipId;
  } catch (err) {
    const appErr = toAppError(err, 'AUDIO_ENGINE_ERROR', 'Failed to render sequence to DAW');
    useJobsStore.getState().failJob(jobId, appErr.userMessage, appErr.detail);
    return null;
  }
}

export async function updateSequenceInDaw(sequenceId: string): Promise<number> {
  const { project } = useStudioStore.getState();
  const seq = project.sequencer.sequences[sequenceId];
  if (!seq) return 0;

  const jobId = useJobsStore.getState().startJob({
    kind: 'render',
    label: `Updating ${seq.name} in DAW`,
    progress: 0.3,
  });

  try {
    const renderAsset = await renderSequenceToAsset(sequenceId);
    if (!renderAsset) {
      useJobsStore.getState().failJob(jobId, 'Sequence not found');
      return 0;
    }
    const count = updateSequenceRenderInDawAction(sequenceId, renderAsset);
    void runAssetAnalysis(renderAsset.id);
    useJobsStore.getState().completeJob(jobId);
    return count;
  } catch (err) {
    const appErr = toAppError(err, 'AUDIO_ENGINE_ERROR', 'Failed to update sequence in DAW');
    useJobsStore.getState().failJob(jobId, appErr.userMessage, appErr.detail);
    return 0;
  }
}

export async function exportSequenceWav(sequenceId: string): Promise<void> {
  const { project } = useStudioStore.getState();
  const seq = project.sequencer.sequences[sequenceId];
  if (!seq) return;

  const rendered = await renderSequenceOffline({
    projectId: project.id,
    sequence: seq,
    bpm: project.bpm,
    pads: project.sampler.pads,
    assets: project.assets,
    slicesByAsset: project.sampler.slicesByAsset,
    masterGainDb: project.daw.masterGainDb,
    seamlessSecondPass: true,
  });
  const wav = await encodeWavInWorker(
    [rendered.getChannelData(0), rendered.getChannelData(1)],
    rendered.sampleRate,
    24,
  );
  triggerDownload(wav, 'audio/wav', `${seq.name}.wav`);
}

export function exportSequenceMidi(sequenceId: string): void {
  const { project } = useStudioStore.getState();
  const seq = project.sequencer.sequences[sequenceId];
  if (!seq) return;
  const notes = sequenceToMidiNotes(seq);
  const midiBytes = encodeStandardMidiFile(notes, project.bpm);
  triggerDownload(midiBytes, 'audio/midi', `${seq.name}.mid`);
}
