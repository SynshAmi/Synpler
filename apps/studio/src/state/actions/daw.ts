import { nanoid } from 'nanoid';
import { beatsToSec, secToBeats } from '../../audio/dsp/time.js';
import { FX_PRESETS } from '../../audio/dsp/daw-helpers.js';
import {
  createDefaultTrack,
  TRACK_COLORS,
  type Asset,
  type AutomationLane,
  type Clip,
  type FxChain,
} from '../schema.js';
import { useStudioStore } from '../store.js';

export function recolorTrackAction(trackId: string, color: string): void {
  useStudioStore.getState().mutateProject('Recolor track', (draft) => {
    const t = draft.daw.tracks[trackId];
    if (t) t.color = color;
  });
}

export function reorderTrackAction(trackId: string, targetIndex: number): void {
  useStudioStore.getState().mutateProject('Reorder track', (draft) => {
    const order = draft.daw.trackOrder;
    const oldIdx = order.indexOf(trackId);
    if (oldIdx < 0) return;
    const clamped = Math.max(0, Math.min(order.length - 1, targetIndex));
    if (clamped === oldIdx) return;
    order.splice(oldIdx, 1);
    order.splice(clamped, 0, trackId);
  });
}

export function setDawLoopRegionAction(patch: {
  enabled?: boolean;
  startBeat?: number;
  endBeat?: number;
}): void {
  useStudioStore.getState().mutateProject('Update DAW loop region', (draft) => {
    if (patch.enabled !== undefined) draft.daw.loopRegion.enabled = patch.enabled;
    if (patch.startBeat !== undefined) draft.daw.loopRegion.startBeat = Math.max(0, patch.startBeat);
    if (patch.endBeat !== undefined) {
      draft.daw.loopRegion.endBeat = Math.max(
        draft.daw.loopRegion.startBeat + 0.25,
        patch.endBeat,
      );
    }
  });
}

export function updateTrackFxAction(
  trackId: string,
  updater: (fx: FxChain) => void,
  label = 'Adjust track FX',
): void {
  useStudioStore.getState().mutateProject(label, (draft) => {
    const t = draft.daw.tracks[trackId];
    if (t) updater(t.fx);
  });
}

export function applyTrackFxPresetAction(trackId: string, presetId: string): void {
  const preset = FX_PRESETS.find((p) => p.id === presetId);
  if (!preset) return;
  useStudioStore.getState().mutateProject(`Apply FX preset: ${preset.name}`, (draft) => {
    const t = draft.daw.tracks[trackId];
    if (t) t.fx = structuredClone(preset.fx);
  });
}

export function upsertAutomationPointAction(
  trackId: string,
  param: AutomationLane['param'],
  beat: number,
  value: number,
): void {
  const b = Math.max(0, Math.round(beat * 1000) / 1000);
  useStudioStore.getState().mutateProject('Edit automation', (draft) => {
    const t = draft.daw.tracks[trackId];
    if (!t) return;
    let lane = t.automation.find((l) => l.param === param);
    if (!lane) {
      lane = { param, points: [] };
      t.automation.push(lane);
    }
    const existing = lane.points.find((p) => Math.abs(p.beat - b) < 0.02);
    if (existing) {
      existing.beat = b;
      existing.value = value;
    } else {
      lane.points.push({ beat: b, value });
    }
    lane.points.sort((a, c) => a.beat - c.beat);
  });
}

export function deleteAutomationPointAction(
  trackId: string,
  param: AutomationLane['param'],
  pointIndex: number,
): void {
  useStudioStore.getState().mutateProject('Delete automation point', (draft) => {
    const t = draft.daw.tracks[trackId];
    const lane = t?.automation.find((l) => l.param === param);
    if (!lane || pointIndex < 0 || pointIndex >= lane.points.length) return;
    lane.points.splice(pointIndex, 1);
  });
}

export function placeAssetOnTrackAction(
  assetId: string,
  trackId?: string,
  startBeat = 0,
): string | null {
  const store = useStudioStore.getState();
  const asset = store.project.assets[assetId];
  if (!asset) return null;

  const clipId = nanoid();
  store.mutateProject(`Add ${asset.name} clip`, (draft) => {
    let tid = trackId && draft.daw.tracks[trackId] ? trackId : draft.daw.trackOrder[0];
    if (!tid) {
      const t = createDefaultTrack(asset.name, TRACK_COLORS[0]!);
      draft.daw.tracks[t.id] = t;
      draft.daw.trackOrder.push(t.id);
      tid = t.id;
    }
    draft.daw.clips[clipId] = {
      id: clipId,
      trackId: tid,
      assetId,
      startBeat: Math.max(0, startBeat),
      sourceStartSec: 0,
      sourceEndSec: asset.durationSec,
      loop: false,
      gainDb: 0,
      fadeInSec: 0.005,
      fadeOutSec: 0.005,
      reverse: false,
    };
  });
  return clipId;
}

export function sendAssetToNewTrackAction(
  assetId: string,
  startBeat = 0,
): string | null {
  const store = useStudioStore.getState();
  const asset = store.project.assets[assetId];
  if (!asset) return null;

  const clipId = nanoid();
  store.mutateProject(`Send ${asset.name} to DAW`, (draft) => {
    const idx = draft.daw.trackOrder.length;
    const t = createDefaultTrack(asset.name, TRACK_COLORS[idx % TRACK_COLORS.length]!);
    draft.daw.tracks[t.id] = t;
    draft.daw.trackOrder.push(t.id);

    draft.daw.clips[clipId] = {
      id: clipId,
      trackId: t.id,
      assetId,
      startBeat: Math.max(0, startBeat),
      sourceStartSec: 0,
      sourceEndSec: asset.durationSec,
      loop: false,
      gainDb: 0,
      fadeInSec: 0.005,
      fadeOutSec: 0.005,
      reverse: false,
    };
  });
  return clipId;
}

export function moveClipAction(clipId: string, startBeat: number, trackId?: string): void {
  useStudioStore.getState().mutateProject('Move clip', (draft) => {
    const c = draft.daw.clips[clipId];
    if (!c) return;
    c.startBeat = Math.max(0, Math.min(2048, startBeat));
    if (trackId && draft.daw.tracks[trackId]) {
      c.trackId = trackId;
    }
  });
}

export function trimClipAction(
  clipId: string,
  patch: Partial<Pick<Clip, 'startBeat' | 'sourceStartSec' | 'sourceEndSec' | 'loopLengthBeats'>>,
): void {
  useStudioStore.getState().mutateProject('Trim clip', (draft) => {
    const c = draft.daw.clips[clipId];
    if (!c) return;
    const asset = draft.assets[c.assetId];
    const maxSec = asset?.durationSec ?? c.sourceEndSec;
    if (patch.startBeat !== undefined) c.startBeat = Math.max(0, patch.startBeat);
    if (patch.sourceStartSec !== undefined) {
      c.sourceStartSec = Math.max(0, Math.min(c.sourceEndSec - 0.01, patch.sourceStartSec));
    }
    if (patch.sourceEndSec !== undefined) {
      c.sourceEndSec = Math.max(c.sourceStartSec + 0.01, Math.min(maxSec, patch.sourceEndSec));
    }
    if (patch.loopLengthBeats !== undefined) {
      c.loopLengthBeats = Math.max(0.25, patch.loopLengthBeats);
    }
  });
}

export function splitClipAtBeatAction(clipId: string, splitBeat: number): string | null {
  const { project } = useStudioStore.getState();
  const clip = project.daw.clips[clipId];
  if (!clip) return null;

  const unitSec = Math.max(0.01, clip.sourceEndSec - clip.sourceStartSec);
  const totalBeats =
    clip.loop && clip.loopLengthBeats !== undefined
      ? clip.loopLengthBeats
      : secToBeats(unitSec, project.bpm);
  const relBeat = splitBeat - clip.startBeat;
  if (relBeat <= 0.01 || relBeat >= totalBeats - 0.01) return null;

  const rightId = nanoid();
  useStudioStore.getState().mutateProject('Split clip', (draft) => {
    const c = draft.daw.clips[clipId];
    if (!c) return;
    const relSec = beatsToSec(relBeat, draft.bpm);
    const offsetInCycle = relSec % unitSec;
    const splitSourceSec = c.sourceStartSec + offsetInCycle;

    if (c.loop) {
      const remBeats = totalBeats - relBeat;
      c.loopLengthBeats = relBeat;
      draft.daw.clips[rightId] = {
        ...c,
        id: rightId,
        startBeat: splitBeat,
        loopLengthBeats: remBeats,
      };
    } else {
      const origEnd = c.sourceEndSec;
      c.sourceEndSec = splitSourceSec;
      draft.daw.clips[rightId] = {
        ...c,
        id: rightId,
        startBeat: splitBeat,
        sourceStartSec: splitSourceSec,
        sourceEndSec: origEnd,
      };
    }
  });
  return rightId;
}

export function updateClipSettingsAction(
  clipId: string,
  patch: Partial<Pick<Clip, 'gainDb' | 'fadeInSec' | 'fadeOutSec' | 'reverse' | 'loop' | 'loopLengthBeats'>>,
): void {
  useStudioStore.getState().mutateProject('Update clip settings', (draft) => {
    const c = draft.daw.clips[clipId];
    if (!c) return;
    if (patch.gainDb !== undefined) c.gainDb = patch.gainDb;
    if (patch.fadeInSec !== undefined) c.fadeInSec = Math.max(0.005, patch.fadeInSec);
    if (patch.fadeOutSec !== undefined) c.fadeOutSec = Math.max(0.005, patch.fadeOutSec);
    if (patch.reverse !== undefined) c.reverse = patch.reverse;
    if (patch.loop !== undefined) {
      c.loop = patch.loop;
      if (patch.loop && c.loopLengthBeats === undefined) {
        c.loopLengthBeats = Math.max(
          0.25,
          secToBeats(c.sourceEndSec - c.sourceStartSec, draft.bpm),
        );
      }
    }
    if (patch.loopLengthBeats !== undefined) {
      c.loopLengthBeats = Math.max(0.25, patch.loopLengthBeats);
    }
  });
}

export function duplicateClipsAction(clipIds: readonly string[]): string[] {
  const newIds: string[] = [];
  if (clipIds.length === 0) return newIds;
  useStudioStore.getState().mutateProject('Duplicate clips', (draft) => {
    for (const cid of clipIds) {
      const src = draft.daw.clips[cid];
      if (!src) continue;
      const lenBeats =
        src.loop && src.loopLengthBeats !== undefined
          ? src.loopLengthBeats
          : secToBeats(Math.max(0.01, src.sourceEndSec - src.sourceStartSec), draft.bpm);
      const copyId = nanoid();
      draft.daw.clips[copyId] = {
        ...src,
        id: copyId,
        startBeat: src.startBeat + lenBeats,
      };
      newIds.push(copyId);
    }
  });
  return newIds;
}

export function pasteClipsAtBeatAction(
  clips: readonly Clip[],
  targetBeat: number,
  preferredTrackId?: string,
): string[] {
  if (clips.length === 0) return [];
  const minStart = Math.min(...clips.map((c) => c.startBeat));
  const created: string[] = [];

  useStudioStore.getState().mutateProject('Paste clips', (draft) => {
    for (const src of clips) {
      const id = nanoid();
      const trackId =
        preferredTrackId && draft.daw.tracks[preferredTrackId]
          ? preferredTrackId
          : draft.daw.tracks[src.trackId]
            ? src.trackId
            : draft.daw.trackOrder[0]!;
      draft.daw.clips[id] = {
        ...src,
        id,
        trackId,
        startBeat: Math.max(0, targetBeat + (src.startBeat - minStart)),
      };
      created.push(id);
    }
  });
  return created;
}

export function deleteClipsAction(clipIds: readonly string[]): void {
  if (clipIds.length === 0) return;
  useStudioStore.getState().mutateProject('Delete clips', (draft) => {
    for (const cid of clipIds) {
      delete draft.daw.clips[cid];
    }
  });
}

export function applyTempoMatchToClipAction(
  clipId: string,
  newAsset: Asset,
  ratio: number,
): void {
  useStudioStore.getState().mutateProject(`Tempo match clip to ${newAsset.name}`, (draft) => {
    draft.assets[newAsset.id] = newAsset;
    const c = draft.daw.clips[clipId];
    if (!c) return;
    c.assetId = newAsset.id;
    c.sourceStartSec = Math.max(0, Math.min(newAsset.durationSec - 0.01, c.sourceStartSec / ratio));
    c.sourceEndSec = Math.max(
      c.sourceStartSec + 0.01,
      Math.min(newAsset.durationSec, c.sourceEndSec / ratio),
    );
  });
}
