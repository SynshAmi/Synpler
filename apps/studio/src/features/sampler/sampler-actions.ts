import { nanoid } from 'nanoid';
import { mergeMonoFromChannels } from '../../audio/dsp/analysis.js';
import { encodeStandardMidiFile } from '../../audio/dsp/midi-file.js';
import {
  chopBeatGrid,
  chopEqualDivisions,
  chopFromOnsets,
  snapRegionBoundaries,
  type TimeSlice,
} from '../../audio/dsp/slicing.js';
import { bufferCache } from '../../audio/engine/buffer-cache.js';
import {
  getSamplerStopEpoch,
  renderSamplerPatternOffline,
  renderSinglePadOffline,
  releaseLivePad,
  triggerLivePad,
} from '../../audio/engine/sampler-engine.js';
import { samplerTransport } from '../../audio/engine/sampler-transport.js';
import { transportEngine } from '../../audio/engine/transport.js';
import {
  buildVariantRegionKey,
  getOrRenderStretchVariant,
} from '../../audio/engine/variants.js';
import { toAppError } from '../../errors.js';
import { useJobsStore } from '../../jobs/registry.js';
import {
  addOrReplaceSlicesAction,
  placePatternRenderInDawAction,
  updatePatternRenderInDawAction,
} from '../../state/actions/sampler.js';
import { PAD_BANKS, PAD_IDS, type Asset, type PadBank, type PadId } from '../../state/schema.js';
import { useStudioStore } from '../../state/store.js';
import { writeAssetBytes, writePeaksBytes } from '../../storage/opfs.js';
import { detectOnsetsInWorker } from '../../workers/analysis-client.js';
import { computePeaksInWorker, encodeWavInWorker } from '../../workers/codec-client.js';
import { packZipInWorker, type ZipFileEntry } from '../../workers/zip-client.js';
import { runAssetAnalysis } from '../analysis/run-analysis.js';
import { sliceAudioBufferChannels } from '../lab/lab-actions.js';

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

const variantTimers = new Map<PadId, ReturnType<typeof setTimeout>>();

export function schedulePadVariantRender(padId: PadId): void {
  const prev = variantTimers.get(padId);
  if (prev) clearTimeout(prev);

  const timer = setTimeout(() => {
    variantTimers.delete(padId);
    const { project } = useStudioStore.getState();
    const pad = project.sampler.pads[padId];
    if (!pad || pad.pitchMode !== 'independent' || !pad.region) return;
    const asset = project.assets[pad.region.assetId];
    if (!asset) return;

    void getOrRenderStretchVariant({
      projectId: project.id,
      asset,
      startSec: pad.region.startSec,
      endSec: pad.region.endSec,
      reverse: pad.reverse,
      semitones: pad.semitones,
      cents: pad.cents,
      speed: pad.speed,
    });
  }, 300);

  variantTimers.set(padId, timer);
}

export function getPadVariantRegionKey(padId: PadId): string | null {
  const { project } = useStudioStore.getState();
  const pad = project.sampler.pads[padId];
  if (!pad?.region) return null;
  return buildVariantRegionKey({
    projectId: project.id,
    assetId: pad.region.assetId,
    startSec: pad.region.startSec,
    endSec: pad.region.endSec,
    reverse: pad.reverse,
  });
}

export async function performPadDown(padId: PadId): Promise<void> {
  const expectedEpoch = getSamplerStopEpoch();
  const { project } = useStudioStore.getState();
  const pad = project.sampler.pads[padId];
  if (!pad) return;
  const buses = await transportEngine.getModuleBuses();
  if (expectedEpoch !== getSamplerStopEpoch()) return;
  await triggerLivePad({
    projectId: project.id,
    pad,
    assets: project.assets,
    slicesByAsset: project.sampler.slicesByAsset,
    destination: buses.moduleBus,
    expectedEpoch,
    playbackMode: project.sampler.playbackMode ?? 'poly',
  });
  samplerTransport.noteRecordedPadDown(padId, pad.mode);
}

export function performPadUp(padId: PadId): void {
  const pad = useStudioStore.getState().project.sampler.pads[padId];
  if (!pad) return;
  releaseLivePad(padId, pad.releaseMs);
  samplerTransport.noteRecordedPadUp(padId);
}

export async function startSamplerPatternRecord(metronomeDuringPlay = true): Promise<void> {
  const buses = await transportEngine.getModuleBuses();
  await samplerTransport.play(buses.moduleBus, buses.metronomeBus, {
    record: true,
    metronomeDuringPlay,
  });
}

export async function runManualZeroCrossingSliceAdd(
  assetId: string,
  startSec: number,
  endSec: number,
): Promise<void> {
  const { project } = useStudioStore.getState();
  const asset = project.assets[assetId];
  if (!asset) return;

  let finalRange: TimeSlice = { startSec, endSec };
  if (project.sampler.snapToZero) {
    const buf = await bufferCache.getBuffer(project.id, asset);
    const chs: Float32Array[] = [];
    for (let c = 0; c < buf.numberOfChannels; c++) chs.push(buf.getChannelData(c));
    const mono = mergeMonoFromChannels(chs);
    finalRange = snapRegionBoundaries(mono, buf.sampleRate, startSec, endSec, true);
  }
  addOrReplaceSlicesAction(assetId, [finalRange], 'add');
}

export async function chopEqualAction(
  assetId: string,
  count: 2 | 4 | 8 | 16 | 32,
  mode: 'replace' | 'add',
  range?: TimeSlice,
): Promise<void> {
  const { project } = useStudioStore.getState();
  const asset = project.assets[assetId];
  if (!asset) return;

  let mono: Float32Array | undefined;
  let sr = asset.sampleRate;
  if (project.sampler.snapToZero) {
    const buf = await bufferCache.getBuffer(project.id, asset);
    sr = buf.sampleRate;
    const chs: Float32Array[] = [];
    for (let c = 0; c < buf.numberOfChannels; c++) chs.push(buf.getChannelData(c));
    mono = mergeMonoFromChannels(chs);
  }

  const slices = chopEqualDivisions(
    asset.durationSec,
    count,
    range,
    mono,
    sr,
    project.sampler.snapToZero,
  );
  addOrReplaceSlicesAction(assetId, slices, mode);
}

export async function chopBeatGridAction(
  assetId: string,
  subdivisionBeats: 0.25 | 1 | 2 | 4,
  mode: 'replace' | 'add',
  range?: TimeSlice,
): Promise<void> {
  const { project } = useStudioStore.getState();
  const asset = project.assets[assetId];
  if (!asset) return;
  const bpm = asset.overrides?.bpm ?? asset.analysis?.bpm ?? project.bpm;
  const downbeat = asset.analysis?.firstDownbeatSec ?? 0;

  let mono: Float32Array | undefined;
  let sr = asset.sampleRate;
  if (project.sampler.snapToZero) {
    const buf = await bufferCache.getBuffer(project.id, asset);
    sr = buf.sampleRate;
    const chs: Float32Array[] = [];
    for (let c = 0; c < buf.numberOfChannels; c++) chs.push(buf.getChannelData(c));
    mono = mergeMonoFromChannels(chs);
  }

  const slices = chopBeatGrid(
    asset.durationSec,
    bpm,
    downbeat,
    subdivisionBeats,
    range,
    mono,
    sr,
    project.sampler.snapToZero,
  );
  addOrReplaceSlicesAction(assetId, slices, mode);
}

export async function chopTransientsAction(
  assetId: string,
  sensitivity: number,
  mode: 'replace' | 'add',
  range?: TimeSlice,
): Promise<void> {
  const { project } = useStudioStore.getState();
  const asset = project.assets[assetId];
  if (!asset) return;

  const buf = await bufferCache.getBuffer(project.id, asset);
  const chs: Float32Array[] = [];
  for (let c = 0; c < buf.numberOfChannels; c++) chs.push(buf.getChannelData(c));
  const mono = mergeMonoFromChannels(chs);

  const onsets = await detectOnsetsInWorker(mono, buf.sampleRate, sensitivity);
  const slices = chopFromOnsets(
    onsets,
    asset.durationSec,
    range,
    0.05,
    64,
    mono,
    buf.sampleRate,
    project.sampler.snapToZero,
  );
  addOrReplaceSlicesAction(assetId, slices, mode);
}

export async function exportSliceWav(assetId: string, sliceStart: number, sliceEnd: number, label: string): Promise<void> {
  const { project } = useStudioStore.getState();
  const asset = project.assets[assetId];
  if (!asset) return;
  const buf = await bufferCache.getBuffer(project.id, asset);
  const { channels } = sliceAudioBufferChannels(buf, sliceStart, sliceEnd);
  const wav = await encodeWavInWorker(channels, buf.sampleRate, 24);
  triggerDownload(wav, 'audio/wav', `${asset.name}-${label}.wav`);
}

export async function exportPadWav(padId: PadId): Promise<void> {
  const { project } = useStudioStore.getState();
  const pad = project.sampler.pads[padId];
  if (!pad) return;
  const buf = await renderSinglePadOffline({
    projectId: project.id,
    pad,
    assets: project.assets,
    slicesByAsset: project.sampler.slicesByAsset,
    masterGainDb: project.daw.masterGainDb,
  });
  if (!buf) return;
  const wav = await encodeWavInWorker(
    [buf.getChannelData(0), buf.getChannelData(1)],
    buf.sampleRate,
    24,
  );
  triggerDownload(wav, 'audio/wav', `${pad.name || padId}.wav`);
}

export async function exportBankZip(bank: PadBank): Promise<void> {
  const { project } = useStudioStore.getState();
  const bankIdx = PAD_BANKS.indexOf(bank);
  if (bankIdx < 0) return;
  const bankIds = PAD_IDS.slice(bankIdx * 16, bankIdx * 16 + 16);

  const jobId = useJobsStore.getState().startJob({
    kind: 'export',
    label: `Exporting Bank ${bank} ZIP`,
    progress: 0.1,
  });

  try {
    const entries: ZipFileEntry[] = [];
    for (let i = 0; i < bankIds.length; i++) {
      const padId = bankIds[i]!;
      const pad = project.sampler.pads[padId];
      if (!pad.region && !pad.random) continue;
      const buf = await renderSinglePadOffline({
        projectId: project.id,
        pad,
        assets: project.assets,
        slicesByAsset: project.sampler.slicesByAsset,
        masterGainDb: project.daw.masterGainDb,
      });
      if (!buf) continue;
      const wav = await encodeWavInWorker(
        [buf.getChannelData(0), buf.getChannelData(1)],
        buf.sampleRate,
        16,
      );
      entries.push({
        name: `${padId}-${(pad.name || padId).replace(/[^a-zA-Z0-9_-]/g, '_')}.wav`,
        data: wav,
      });
      useJobsStore.getState().updateJob(jobId, { progress: 0.1 + ((i + 1) / 16) * 0.7 });
    }
    if (entries.length === 0) {
      useJobsStore.getState().failJob(jobId, `Bank ${bank} has no assigned pads.`);
      return;
    }
    const zipBytes = await packZipInWorker(entries);
    triggerDownload(zipBytes, 'application/zip', `${project.name}-bank-${bank}.zip`);
    useJobsStore.getState().completeJob(jobId);
  } catch (err) {
    const appErr = toAppError(err, 'AUDIO_ENGINE_ERROR', 'Bank ZIP export failed');
    useJobsStore.getState().failJob(jobId, appErr.userMessage, appErr.detail);
  }
}

async function renderPatternToAsset(patternId: string): Promise<Asset | null> {
  const { project } = useStudioStore.getState();
  const pattern = project.sampler.patterns[patternId];
  if (!pattern) return null;

  const rendered = await renderSamplerPatternOffline({
    projectId: project.id,
    pattern,
    bpm: project.bpm,
    pads: project.sampler.pads,
    assets: project.assets,
    slicesByAsset: project.sampler.slicesByAsset,
    masterGainDb: project.daw.masterGainDb,
    seamlessSecondPass: true,
    playbackMode: project.sampler.playbackMode ?? 'poly',
  });

  const chs = [rendered.getChannelData(0), rendered.getChannelData(1)];
  const wavBytes = await encodeWavInWorker(chs, rendered.sampleRate, 24);
  const peaksBytes = await computePeaksInWorker(chs);

  const assetId = nanoid();
  const fileName = `${pattern.name}.wav`;
  await writeAssetBytes(project.id, assetId, 'wav', wavBytes);
  await writePeaksBytes(project.id, assetId, peaksBytes);

  const asset: Asset = {
    id: assetId,
    name: `${pattern.name} (Render)`,
    kind: 'render',
    file: { name: fileName, mime: 'audio/wav', bytes: wavBytes.byteLength },
    durationSec: rendered.duration,
    sampleRate: rendered.sampleRate,
    channels: 2,
    inbox: false,
    createdAt: new Date().toISOString(),
    origin: {
      sourceRef: { kind: 'samplerPattern', id: patternId },
    },
  };
  return asset;
}

export async function sendPatternToDaw(
  patternId: string,
  placement: 'bar1' | 'playhead' = 'bar1',
): Promise<string | null> {
  const { project, ui } = useStudioStore.getState();
  const pat = project.sampler.patterns[patternId];
  if (!pat) return null;

  const jobId = useJobsStore.getState().startJob({
    kind: 'render',
    label: `Rendering ${pat.name} for DAW`,
    progress: 0.25,
  });

  try {
    const renderAsset = await renderPatternToAsset(patternId);
    if (!renderAsset) {
      useJobsStore.getState().failJob(jobId, 'Pattern not found');
      return null;
    }
    const clipId = placePatternRenderInDawAction({
      patternId,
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
    const appErr = toAppError(err, 'AUDIO_ENGINE_ERROR', 'Failed to render pattern to DAW');
    useJobsStore.getState().failJob(jobId, appErr.userMessage, appErr.detail);
    return null;
  }
}

export async function updatePatternInDaw(patternId: string): Promise<number> {
  const { project } = useStudioStore.getState();
  const pat = project.sampler.patterns[patternId];
  if (!pat) return 0;

  const jobId = useJobsStore.getState().startJob({
    kind: 'render',
    label: `Updating ${pat.name} in DAW`,
    progress: 0.25,
  });

  try {
    const renderAsset = await renderPatternToAsset(patternId);
    if (!renderAsset) {
      useJobsStore.getState().failJob(jobId, 'Pattern not found');
      return 0;
    }
    const updatedCount = updatePatternRenderInDawAction(patternId, renderAsset);
    void runAssetAnalysis(renderAsset.id);
    useJobsStore.getState().completeJob(jobId);
    return updatedCount;
  } catch (err) {
    const appErr = toAppError(err, 'AUDIO_ENGINE_ERROR', 'Failed to update pattern in DAW');
    useJobsStore.getState().failJob(jobId, appErr.userMessage, appErr.detail);
    return 0;
  }
}

export async function exportPatternWav(patternId: string): Promise<void> {
  const { project } = useStudioStore.getState();
  const pattern = project.sampler.patterns[patternId];
  if (!pattern) return;

  const rendered = await renderSamplerPatternOffline({
    projectId: project.id,
    pattern,
    bpm: project.bpm,
    pads: project.sampler.pads,
    assets: project.assets,
    slicesByAsset: project.sampler.slicesByAsset,
    masterGainDb: project.daw.masterGainDb,
    seamlessSecondPass: true,
    playbackMode: project.sampler.playbackMode ?? 'poly',
  });
  const wav = await encodeWavInWorker(
    [rendered.getChannelData(0), rendered.getChannelData(1)],
    rendered.sampleRate,
    24,
  );
  triggerDownload(wav, 'audio/wav', `${pattern.name}.wav`);
}

export function exportPatternMidi(patternId: string): void {
  const { project } = useStudioStore.getState();
  const pattern = project.sampler.patterns[patternId];
  if (!pattern) return;

  const notes = pattern.events.map((ev) => ({
    pitch: 36 + Math.max(0, PAD_IDS.indexOf(ev.padId)),
    startBeat: ev.startBeat,
    durationBeats: ev.durationBeats ?? 0.25,
    velocity: 100,
  }));
  const midiBytes = encodeStandardMidiFile(notes, project.bpm);
  triggerDownload(midiBytes, 'audio/midi', `${pattern.name}.mid`);
}

export function sendSamplerPatternToPianoRoll(
  patternId: string,
  placement: 'bar1' | 'playhead' = 'bar1',
): string | null {
  const { project, ui } = useStudioStore.getState();
  const pat = project.sampler.patterns[patternId];
  if (!pat) return null;

  const midiClipId = nanoid();
  const patClipId = nanoid();
  let samplerMidiTrackId = project.daw.trackOrder.find((tid) => {
    const t = project.daw.tracks[tid];
    return t?.kind === 'instrument' && t.instrument === 'sampler';
  });

  useStudioStore.getState().mutateProject('Send sampler pattern to Piano Roll', (draft) => {
    const notes = pat.events.map((ev) => ({
      id: nanoid(),
      pitch: 36 + Math.max(0, PAD_IDS.indexOf(ev.padId)),
      startBeat: Math.max(0, ev.startBeat),
      durationBeats: Math.max(0.125, ev.durationBeats ?? 0.5),
      velocity: 0.9,
    }));

    draft.midi.clips[midiClipId] = {
      id: midiClipId,
      name: `${pat.name} (Sampler)`,
      lengthBars: pat.lengthBars,
      instrument: 'sampler',
      gainDb: 0,
      notes,
      experimental: false,
    };
    draft.midi.activeClipId = midiClipId;

    if (!samplerMidiTrackId || !draft.daw.tracks[samplerMidiTrackId]) {
      samplerMidiTrackId = nanoid();
      draft.daw.tracks[samplerMidiTrackId] = {
        id: samplerMidiTrackId,
        name: 'Sampler MIDI',
        color: '#ff5634',
        kind: 'instrument',
        instrument: 'sampler',
        midiClipId,
        gainDb: 0,
        pan: 0,
        mute: false,
        solo: false,
        fx: {
          filter: { enabled: false, type: 'lowpass', freq: 1800, q: 1 },
          eq: { enabled: false, lowDb: 0, midDb: 0, highDb: 0, lowFreq: 250, highFreq: 2500 },
          delay: { enabled: false, time: '1/8', feedback: 0.35, mix: 0.25 },
          reverb: { enabled: false, decaySec: 1.5, preDelaySec: 0.02, mix: 0.25 },
        },
        automation: [],
      };
      draft.daw.trackOrder.push(samplerMidiTrackId);
    } else {
      draft.daw.tracks[samplerMidiTrackId]!.instrument = 'sampler';
      draft.daw.tracks[samplerMidiTrackId]!.midiClipId = midiClipId;
    }

    if (!draft.daw.patternClips) {
      draft.daw.patternClips = {};
    }
    const startBeat =
      placement === 'playhead' ? Math.max(0, Math.round(ui.transportBeat * 4) / 4) : 0;
    draft.daw.patternClips[patClipId] = {
      id: patClipId,
      trackId: samplerMidiTrackId,
      kind: 'midi',
      refId: midiClipId,
      startBeat,
      durationBeats: pat.lengthBars * 4,
      loop: false,
      gainDb: 0,
    };
  });

  useStudioStore.getState().setUi({
    activeTab: 'midi',
    selectedTrackId: samplerMidiTrackId,
    bottomEditorOpen: true,
    bottomEditorMode: 'editor',
  });
  return midiClipId;
}
