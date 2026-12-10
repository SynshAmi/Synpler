import { nanoid } from 'nanoid';
import { bufferCache } from '../../audio/engine/buffer-cache.js';
import {
  MAX_BPM,
  MAX_TRACKS,
  MIN_BPM,
  PAD_IDS,
  TRACK_COLORS,
  createDefaultSequence,
  createDefaultTrack,
  type Analysis,
  type Asset,
  type MidiClip,
  type Project,
  type TrackInstrument,
  type TrackKind,
} from '../schema.js';
import { useStudioStore } from '../store.js';

export interface AssetUsageSummary {
  clipCount: number;
  padCount: number;
  sliceCount: number;
  sequencerRowCount: number;
  midiClipCount: number;
  samplerSource: boolean;
  totalReferences: number;
}

export function findAssetReferences(project: Project, assetId: string): AssetUsageSummary {
  let clipCount = 0;
  for (const clip of Object.values(project.daw.clips)) {
    if (clip.assetId === assetId) clipCount++;
  }

  let padCount = 0;
  for (const padId of PAD_IDS) {
    const pad = project.sampler.pads[padId];
    if (pad.region?.assetId === assetId || pad.random?.assetId === assetId) {
      padCount++;
    }
  }

  const sliceCount = project.sampler.slicesByAsset[assetId]?.length ?? 0;
  const samplerSource =
    project.sampler.sourceAssetId === assetId ||
    Object.values(project.daw.tracks).some((t) => t.samplerSourceAssetId === assetId);

  let sequencerRowCount = 0;
  for (const seq of Object.values(project.sequencer.sequences)) {
    for (const row of seq.rows) {
      if (row.source.kind === 'asset' && row.source.assetId === assetId) {
        sequencerRowCount++;
      }
    }
  }

  let midiClipCount = 0;
  for (const mc of Object.values(project.midi.clips)) {
    if (mc.sourceAssetId === assetId) midiClipCount++;
  }

  const totalReferences =
    clipCount + padCount + sliceCount + sequencerRowCount + midiClipCount + (samplerSource ? 1 : 0);

  return {
    clipCount,
    padCount,
    sliceCount,
    sequencerRowCount,
    midiClipCount,
    samplerSource,
    totalReferences,
  };
}

export function renameProjectAction(name: string): void {
  const trimmed = name.trim();
  if (!trimmed) return;
  useStudioStore.getState().mutateProject('Rename project', (draft) => {
    draft.name = trimmed;
  });
}

export function setProjectBpmAction(bpm: number): void {
  const clamped = Math.round(Math.max(MIN_BPM, Math.min(MAX_BPM, bpm)) * 10) / 10;
  useStudioStore.getState().mutateProject('Change BPM', (draft) => {
    draft.bpm = clamped;
  });
}

export function setProjectKeyAction(key: string, scale: 'major' | 'minor'): void {
  useStudioStore.getState().mutateProject('Change project key', (draft) => {
    draft.key = key;
    draft.scale = scale;
  });
}

export function setProjectTimeSigAction(timeSig: [number, number]): void {
  useStudioStore.getState().mutateProject('Change time signature', (draft) => {
    draft.timeSig = timeSig;
  });
}

export function addAssetAction(asset: Asset, openInEditor = false): void {
  useStudioStore.getState().mutateProject(`Add ${asset.name}`, (draft) => {
    draft.assets[asset.id] = asset;
  });
  if (openInEditor) {
    useStudioStore.getState().setUi({ selectedAssetId: asset.id });
  }
}

export function renameAssetAction(assetId: string, name: string): void {
  const trimmed = name.trim();
  if (!trimmed) return;
  useStudioStore.getState().mutateProject('Rename asset', (draft) => {
    const asset = draft.assets[assetId];
    if (asset) asset.name = trimmed;
  });
}

export function keepAssetFromInboxAction(assetId: string): void {
  useStudioStore.getState().mutateProject('Keep capture', (draft) => {
    const asset = draft.assets[assetId];
    if (asset) asset.inbox = false;
  });
}

export function deleteAssetAction(assetId: string): void {
  const store = useStudioStore.getState();
  const assetName = store.project.assets[assetId]?.name ?? 'asset';
  store.mutateProject(`Delete ${assetName}`, (draft) => {
    delete draft.assets[assetId];

    if (draft.sampler.sourceAssetId === assetId) {
      draft.sampler.sourceAssetId = undefined;
    }
    for (const track of Object.values(draft.daw.tracks)) {
      if (track.samplerSourceAssetId === assetId) {
        delete track.samplerSourceAssetId;
      }
    }
    delete draft.sampler.slicesByAsset[assetId];

    for (const padId of PAD_IDS) {
      const pad = draft.sampler.pads[padId];
      if (pad.region?.assetId === assetId) {
        delete pad.region;
      }
      if (pad.random?.assetId === assetId) {
        delete pad.random;
      }
    }

    for (const seq of Object.values(draft.sequencer.sequences)) {
      seq.rows = seq.rows.filter(
        (row) => !(row.source.kind === 'asset' && row.source.assetId === assetId),
      );
    }

    for (const mc of Object.values(draft.midi.clips)) {
      if (mc.sourceAssetId === assetId) {
        delete mc.sourceAssetId;
      }
    }

    for (const [clipId, clip] of Object.entries(draft.daw.clips)) {
      if (clip.assetId === assetId) {
        delete draft.daw.clips[clipId];
      }
    }
  });

  if (store.ui.selectedAssetId === assetId) {
    const remaining = Object.keys(useStudioStore.getState().project.assets)[0];
    store.setUi({ selectedAssetId: remaining });
  }
  bufferCache.evictAsset(store.project.id, assetId);
}

export function setAssetOverridesAction(
  assetId: string,
  overrides: { bpm?: number; key?: string; scale?: 'major' | 'minor' },
): void {
  useStudioStore.getState().mutateProject('Override asset analysis', (draft) => {
    const asset = draft.assets[assetId];
    if (!asset) return;
    asset.overrides = { ...asset.overrides, ...overrides };
  });
}

export function setAssetAnalysisCache(assetId: string, analysis: Analysis): void {
  useStudioStore.getState().mutateProjectSilent((draft) => {
    const asset = draft.assets[assetId];
    if (asset) asset.analysis = analysis;
  });
}

const TRACK_TYPE_DEFAULTS: Record<TrackKind, { label: string; color: string }> = {
  audio: { label: 'Audio', color: '#2dd4ff' },
  instrument: { label: 'Instrument', color: '#22c55e' },
  sequencer: { label: 'Drums', color: '#a855f7' },
  sampler: { label: 'Sampler', color: '#ff5634' },
};

export function addTrackAction(name?: string, kind: TrackKind = 'audio'): string | null {
  const store = useStudioStore.getState();
  if (store.project.daw.trackOrder.length >= MAX_TRACKS) return null;

  const sameKindCount = Object.values(store.project.daw.tracks).filter(
    (t) => (t.kind ?? 'audio') === kind,
  ).length;
  const meta = TRACK_TYPE_DEFAULTS[kind];
  const resolvedName = name?.trim() || `${meta.label} ${sameKindCount + 1}`;
  const color =
    kind === 'audio'
      ? TRACK_COLORS[store.project.daw.trackOrder.length % TRACK_COLORS.length]!
      : meta.color;
  const track = createDefaultTrack(resolvedName, color);
  track.kind = kind;

  store.mutateProject(`Add ${meta.label} track`, (draft) => {
    if (kind === 'instrument') {
      const midiId = nanoid();
      const clip: MidiClip = {
        id: midiId,
        name: `${resolvedName} MIDI`,
        lengthBars: 2,
        instrument: 'piano',
        gainDb: 0,
        notes: [],
        experimental: false,
      };
      draft.midi.clips[midiId] = clip;
      draft.midi.activeClipId = midiId;
      track.instrument = 'piano';
      track.midiClipId = midiId;
      if (!draft.daw.patternClips) draft.daw.patternClips = {};
      const patClipId = nanoid();
      draft.daw.patternClips[patClipId] = {
        id: patClipId,
        trackId: track.id,
        kind: 'midi',
        refId: midiId,
        startBeat: 0,
        durationBeats: 8,
        loop: false,
        gainDb: 0,
      };
    } else if (kind === 'sequencer') {
      const seq = createDefaultSequence(resolvedName);
      draft.sequencer.sequences[seq.id] = seq;
      draft.sequencer.activeSequenceId = seq.id;
      track.sequenceId = seq.id;
      if (!draft.daw.patternClips) draft.daw.patternClips = {};
      const patClipId = nanoid();
      draft.daw.patternClips[patClipId] = {
        id: patClipId,
        trackId: track.id,
        kind: 'sequence',
        refId: seq.id,
        startBeat: 0,
        durationBeats: 4,
        loop: false,
        gainDb: 0,
      };
    }

    draft.daw.tracks[track.id] = track;
    draft.daw.trackOrder.push(track.id);
  });

  store.setUi({
    selectedTrackId: track.id,
    selectedClipIds: [],
    bottomEditorOpen: true,
    bottomEditorMode: 'editor',
  });
  return track.id;
}

export function setTrackInstrumentAction(trackId: string, instrument: TrackInstrument): void {
  useStudioStore.getState().mutateProject(`Change track instrument to ${instrument}`, (draft) => {
    const t = draft.daw.tracks[trackId];
    if (!t) return;
    t.instrument = instrument;
    if (t.midiClipId && draft.midi.clips[t.midiClipId]) {
      draft.midi.clips[t.midiClipId]!.instrument = instrument;
    }
  });
}

export function setTrackSamplerSourceAction(trackId: string, assetId: string): void {
  const store = useStudioStore.getState();
  if (!store.project.assets[assetId]) return;
  store.mutateProject('Load sample onto Sampler track', (draft) => {
    const t = draft.daw.tracks[trackId];
    if (t) {
      t.samplerSourceAssetId = assetId;
    }
    draft.sampler.sourceAssetId = assetId;
  });
}

export function openAssetInAudioTrackAction(assetId: string): void {
  const store = useStudioStore.getState();
  const asset = store.project.assets[assetId];
  if (!asset) return;

  const existingClip = Object.values(store.project.daw.clips).find((c) => c.assetId === assetId);
  if (existingClip) {
    store.setUi({
      selectedTrackId: existingClip.trackId,
      selectedClipIds: [existingClip.id],
      selectedAssetId: assetId,
      bottomEditorOpen: true,
      bottomEditorMode: 'editor',
    });
    return;
  }

  const audioTrack = Object.values(store.project.daw.tracks).find((t) => (t.kind ?? 'audio') === 'audio');
  const tid = audioTrack?.id ?? addTrackAction(asset.name, 'audio');
  if (!tid) return;

  const clipId = nanoid();
  store.mutateProject(`Add ${asset.name} clip`, (draft) => {
    draft.daw.clips[clipId] = {
      id: clipId,
      trackId: tid,
      assetId,
      startBeat: 0,
      sourceStartSec: 0,
      sourceEndSec: asset.durationSec,
      loop: false,
      gainDb: 0,
      fadeInSec: 0.005,
      fadeOutSec: 0.005,
      reverse: false,
    };
  });
  store.setUi({
    selectedTrackId: tid,
    selectedClipIds: [clipId],
    selectedAssetId: assetId,
    bottomEditorOpen: true,
    bottomEditorMode: 'editor',
  });
}

export function openAssetInSamplerTrackAction(assetId: string): void {
  const store = useStudioStore.getState();
  if (!store.project.assets[assetId]) return;

  const sel = store.ui.selectedTrackId
    ? store.project.daw.tracks[store.ui.selectedTrackId]
    : undefined;
  const existingSampler =
    sel?.kind === 'sampler'
      ? sel
      : Object.values(store.project.daw.tracks).find((t) => t.kind === 'sampler');
  const tid = existingSampler?.id ?? addTrackAction(undefined, 'sampler');
  if (!tid) return;

  setTrackSamplerSourceAction(tid, assetId);
  store.setUi({
    selectedTrackId: tid,
    selectedAssetId: assetId,
    bottomEditorOpen: true,
    bottomEditorMode: 'editor',
  });
}

export function renameTrackAction(trackId: string, name: string): void {
  const trimmed = name.trim();
  if (!trimmed) return;
  useStudioStore.getState().mutateProject('Rename track', (draft) => {
    const t = draft.daw.tracks[trackId];
    if (t) t.name = trimmed;
  });
}

export function deleteTrackAction(trackId: string): void {
  const store = useStudioStore.getState();
  store.mutateProject('Delete track', (draft) => {
    const doomed = draft.daw.tracks[trackId];
    delete draft.daw.tracks[trackId];
    draft.daw.trackOrder = draft.daw.trackOrder.filter((id) => id !== trackId);
    for (const [clipId, clip] of Object.entries(draft.daw.clips)) {
      if (clip.trackId === trackId) delete draft.daw.clips[clipId];
    }
    if (doomed?.midiClipId) {
      const usedElsewhere = Object.values(draft.daw.tracks).some(
        (t) => t.midiClipId === doomed.midiClipId,
      );
      if (!usedElsewhere) {
        delete draft.midi.clips[doomed.midiClipId];
      }
    }
    if (doomed?.sequenceId) {
      const usedElsewhere = Object.values(draft.daw.tracks).some(
        (t) => t.sequenceId === doomed.sequenceId,
      );
      if (!usedElsewhere && Object.keys(draft.sequencer.sequences).length > 1) {
        delete draft.sequencer.sequences[doomed.sequenceId];
      }
    }
  });

  const nextState = useStudioStore.getState();
  if (nextState.ui.selectedTrackId === trackId) {
    nextState.setUi({
      selectedTrackId: nextState.project.daw.trackOrder[0],
      selectedClipIds: [],
    });
  }
}

export function setTrackGainAction(trackId: string, gainDb: number): void {
  useStudioStore.getState().mutateProject('Adjust track gain', (draft) => {
    const t = draft.daw.tracks[trackId];
    if (t) t.gainDb = gainDb;
  });
}

export function setTrackPanAction(trackId: string, pan: number): void {
  useStudioStore.getState().mutateProject('Adjust track pan', (draft) => {
    const t = draft.daw.tracks[trackId];
    if (t) t.pan = Math.max(-1, Math.min(1, pan));
  });
}

export function toggleTrackMuteAction(trackId: string): void {
  useStudioStore.getState().mutateProject('Toggle track mute', (draft) => {
    const t = draft.daw.tracks[trackId];
    if (t) t.mute = !t.mute;
  });
}

export function toggleTrackSoloAction(trackId: string): void {
  useStudioStore.getState().mutateProject('Toggle track solo', (draft) => {
    const t = draft.daw.tracks[trackId];
    if (t) t.solo = !t.solo;
  });
}

export function setMasterGainAction(gainDb: number): void {
  useStudioStore.getState().mutateProject('Adjust master volume', (draft) => {
    draft.daw.masterGainDb = gainDb;
  });
}
