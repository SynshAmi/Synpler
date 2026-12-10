import { bufferCache } from '../../audio/engine/buffer-cache.js';
import {
  MAX_BPM,
  MAX_TRACKS,
  MIN_BPM,
  PAD_IDS,
  TRACK_COLORS,
  createDefaultTrack,
  type Analysis,
  type Asset,
  type Project,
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
  const samplerSource = project.sampler.sourceAssetId === assetId;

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

export function addAssetAction(asset: Asset, openInLab = false): void {
  useStudioStore.getState().mutateProject(`Add ${asset.name}`, (draft) => {
    draft.assets[asset.id] = asset;
  });
  if (openInLab) {
    useStudioStore.getState().setUi({ selectedAssetId: asset.id, activeTab: 'lab' });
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

export function addTrackAction(name?: string): string | null {
  const store = useStudioStore.getState();
  if (store.project.daw.trackOrder.length >= MAX_TRACKS) return null;
  const idx = store.project.daw.trackOrder.length;
  const color = TRACK_COLORS[idx % TRACK_COLORS.length]!;
  const track = createDefaultTrack(name ?? `Track ${idx + 1}`, color);
  store.mutateProject('Add track', (draft) => {
    draft.daw.tracks[track.id] = track;
    draft.daw.trackOrder.push(track.id);
  });
  return track.id;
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
  useStudioStore.getState().mutateProject('Delete track', (draft) => {
    delete draft.daw.tracks[trackId];
    draft.daw.trackOrder = draft.daw.trackOrder.filter((id) => id !== trackId);
    for (const [clipId, clip] of Object.entries(draft.daw.clips)) {
      if (clip.trackId === trackId) delete draft.daw.clips[clipId];
    }
  });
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
