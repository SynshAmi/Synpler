import { nanoid } from 'nanoid';
import { secToBeats } from '../../audio/dsp/time.js';
import { createDefaultTrack, TRACK_COLORS, type Clip, type Slice } from '../schema.js';
import { useStudioStore } from '../store.js';

export function clearAssetOverrideAction(assetId: string, which: 'bpm' | 'key'): void {
  useStudioStore.getState().mutateProject(`Clear ${which} override`, (draft) => {
    const asset = draft.assets[assetId];
    if (!asset?.overrides) return;
    if (which === 'bpm') {
      delete asset.overrides.bpm;
    } else {
      delete asset.overrides.key;
      delete asset.overrides.scale;
    }
    if (
      asset.overrides.bpm === undefined &&
      asset.overrides.key === undefined &&
      asset.overrides.scale === undefined
    ) {
      delete asset.overrides;
    }
  });
}

export function setSamplerSourceAction(assetId: string): void {
  const store = useStudioStore.getState();
  const asset = store.project.assets[assetId];
  if (!asset) return;
  store.mutateProject(`Set ${asset.name} as Sampler source`, (draft) => {
    draft.sampler.sourceAssetId = assetId;
    const selTrackId = useStudioStore.getState().ui.selectedTrackId;
    if (selTrackId && draft.daw.tracks[selTrackId]?.kind === 'sampler') {
      draft.daw.tracks[selTrackId]!.samplerSourceAssetId = assetId;
    }
  });
}

export function addSliceInSamplerAction(
  assetId: string,
  startSec: number,
  endSec: number,
  name?: string,
): string | null {
  const store = useStudioStore.getState();
  const asset = store.project.assets[assetId];
  if (!asset) return null;

  const sStart = Math.max(0, Math.min(asset.durationSec, startSec));
  const sEnd = Math.max(sStart + 0.001, Math.min(asset.durationSec, endSec));
  const sliceId = nanoid();

  store.mutateProject('Add slice in Sampler', (draft) => {
    const list = draft.sampler.slicesByAsset[assetId] ?? [];
    const slice: Slice = {
      id: sliceId,
      assetId,
      startSec: sStart,
      endSec: sEnd,
      name: name ?? `Slice ${list.length + 1}`,
    };
    list.push(slice);
    list.sort((a, b) => a.startSec - b.startSec);
    draft.sampler.slicesByAsset[assetId] = list;
    if (!draft.sampler.sourceAssetId) {
      draft.sampler.sourceAssetId = assetId;
    }
  });

  return sliceId;
}

export function sendRegionToDawAction(
  assetId: string,
  startSec: number,
  endSec: number,
  preferredTrackId?: string,
): string | null {
  const store = useStudioStore.getState();
  const asset = store.project.assets[assetId];
  if (!asset) return null;

  const sStart = Math.max(0, Math.min(asset.durationSec, startSec));
  const sEnd = Math.max(sStart + 0.005, Math.min(asset.durationSec, endSec));
  const clipId = nanoid();

  store.mutateProject('Send region to DAW', (draft) => {
    let targetTrackId =
      preferredTrackId && draft.daw.tracks[preferredTrackId]
        ? preferredTrackId
        : draft.daw.trackOrder[0];

    if (!targetTrackId) {
      const color = TRACK_COLORS[0]!;
      const track = createDefaultTrack('Track 1', color);
      draft.daw.tracks[track.id] = track;
      draft.daw.trackOrder.push(track.id);
      targetTrackId = track.id;
    }

    let maxEndBeat = 0;
    for (const existing of Object.values(draft.daw.clips)) {
      if (existing.trackId !== targetTrackId) continue;
      const clipBeats =
        existing.loop && existing.loopLengthBeats !== undefined
          ? existing.loopLengthBeats
          : secToBeats(Math.max(0, existing.sourceEndSec - existing.sourceStartSec), draft.bpm);
      maxEndBeat = Math.max(maxEndBeat, existing.startBeat + clipBeats);
    }

    const clip: Clip = {
      id: clipId,
      trackId: targetTrackId,
      assetId,
      startBeat: Math.round(maxEndBeat * 1000) / 1000,
      sourceStartSec: sStart,
      sourceEndSec: sEnd,
      loop: false,
      gainDb: 0,
      fadeInSec: 0,
      fadeOutSec: 0,
      reverse: false,
    };
    draft.daw.clips[clipId] = clip;
  });

  return clipId;
}
