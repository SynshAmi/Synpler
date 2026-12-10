import { nanoid } from 'nanoid';
import {
  MAX_SEQ_ROWS,
  TRACK_COLORS,
  createDefaultSequence,
  createDefaultTrack,
  type Asset,
  type Clip,
  type DrumKitId,
  type RowSource,
  type SeqRow,
} from '../schema.js';
import { buildKitRows } from '../../features/sequencer/sequencer-kits.js';
import { useStudioStore } from '../store.js';

export function createSequenceAction(name?: string): string {
  const id = nanoid();
  useStudioStore.getState().mutateProject('Create sequence', (draft) => {
    const idx = Object.keys(draft.sequencer.sequences).length + 1;
    const seq = createDefaultSequence(name?.trim() || `Sequence ${idx}`);
    seq.id = id;
    draft.sequencer.sequences[id] = seq;
    draft.sequencer.activeSequenceId = id;
  });
  return id;
}

export function selectSequenceAction(seqId: string): void {
  useStudioStore.getState().mutateProject('Select sequence', (draft) => {
    if (draft.sequencer.sequences[seqId]) {
      draft.sequencer.activeSequenceId = seqId;
    }
  });
}

export function renameSequenceAction(seqId: string, name: string): void {
  const trimmed = name.trim();
  if (!trimmed) return;
  useStudioStore.getState().mutateProject('Rename sequence', (draft) => {
    const seq = draft.sequencer.sequences[seqId];
    if (seq) seq.name = trimmed;
  });
}

export function duplicateSequenceAction(seqId: string): string | null {
  let newId: string | null = null;
  useStudioStore.getState().mutateProject('Duplicate sequence', (draft) => {
    const orig = draft.sequencer.sequences[seqId];
    if (!orig) return;
    newId = nanoid();
    draft.sequencer.sequences[newId] = {
      id: newId,
      name: `${orig.name} Copy`,
      swing: orig.swing,
      rows: orig.rows.map((r) => ({
        ...r,
        id: nanoid(),
        source: { ...r.source },
        steps: [...r.steps],
      })),
    };
    draft.sequencer.activeSequenceId = newId;
  });
  return newId;
}

export function deleteSequenceAction(seqId: string): void {
  useStudioStore.getState().mutateProject('Delete sequence', (draft) => {
    const keys = Object.keys(draft.sequencer.sequences);
    if (!draft.sequencer.sequences[seqId]) return;
    delete draft.sequencer.sequences[seqId];
    if (keys.length <= 1) {
      const fallback = createDefaultSequence('Sequence 1');
      draft.sequencer.sequences[fallback.id] = fallback;
      draft.sequencer.activeSequenceId = fallback.id;
    } else if (draft.sequencer.activeSequenceId === seqId) {
      draft.sequencer.activeSequenceId = Object.keys(draft.sequencer.sequences)[0];
    }
  });
}

export function setSequenceSwingAction(seqId: string, swing: number): void {
  const clamped = Math.max(50, Math.min(75, swing));
  useStudioStore.getState().mutateProject('Adjust sequence swing', (draft) => {
    const seq = draft.sequencer.sequences[seqId];
    if (seq) seq.swing = clamped;
  });
}

export function setSequenceStepAction(
  seqId: string,
  rowId: string,
  stepIdx: number,
  val: 0 | 1 | 2,
): void {
  if (stepIdx < 0 || stepIdx >= 16) return;
  useStudioStore.getState().mutateProject('Toggle sequencer step', (draft) => {
    const seq = draft.sequencer.sequences[seqId];
    const row = seq?.rows.find((r) => r.id === rowId);
    if (row) {
      row.steps[stepIdx] = val;
    }
  });
}

export function clearSequenceStepsAction(seqId: string): void {
  useStudioStore.getState().mutateProject('Clear sequence steps', (draft) => {
    const seq = draft.sequencer.sequences[seqId];
    if (!seq) return;
    for (const row of seq.rows) {
      row.steps = Array.from({ length: 16 }, () => 0 as const);
    }
  });
}

export function addSequenceRowAction(
  seqId: string,
  opts?: { name?: string; source?: RowSource },
): string | null {
  let rowId: string | null = null;
  useStudioStore.getState().mutateProject('Add sequencer row', (draft) => {
    const seq = draft.sequencer.sequences[seqId];
    if (!seq || seq.rows.length >= MAX_SEQ_ROWS) return;
    rowId = nanoid();
    const row: SeqRow = {
      id: rowId,
      name: opts?.name?.trim() || `Row ${seq.rows.length + 1}`,
      source: opts?.source
        ? { ...opts.source }
        : { kind: 'builtin', voice: 'kick', tune: 0, decay: 1 },
      steps: Array.from({ length: 16 }, () => 0 as const),
      gainDb: 0,
      pan: 0,
      mute: false,
      solo: false,
    };
    seq.rows.push(row);
  });
  return rowId;
}

export function removeSequenceRowAction(seqId: string, rowId: string): void {
  useStudioStore.getState().mutateProject('Remove sequencer row', (draft) => {
    const seq = draft.sequencer.sequences[seqId];
    if (!seq) return;
    seq.rows = seq.rows.filter((r) => r.id !== rowId);
  });
}

export function renameSequenceRowAction(seqId: string, rowId: string, name: string): void {
  const trimmed = name.trim();
  if (!trimmed) return;
  useStudioStore.getState().mutateProject('Rename sequencer row', (draft) => {
    const row = draft.sequencer.sequences[seqId]?.rows.find((r) => r.id === rowId);
    if (row) row.name = trimmed;
  });
}

export function moveSequenceRowAction(seqId: string, rowId: string, direction: -1 | 1): void {
  useStudioStore.getState().mutateProject('Reorder sequencer row', (draft) => {
    const seq = draft.sequencer.sequences[seqId];
    if (!seq) return;
    const idx = seq.rows.findIndex((r) => r.id === rowId);
    const targetIdx = idx + direction;
    if (idx < 0 || targetIdx < 0 || targetIdx >= seq.rows.length) return;
    const [removed] = seq.rows.splice(idx, 1);
    if (removed) seq.rows.splice(targetIdx, 0, removed);
  });
}

export function setSequenceRowSourceAction(
  seqId: string,
  rowId: string,
  source: RowSource,
  suggestedName?: string,
): void {
  useStudioStore.getState().mutateProject('Set sequencer row source', (draft) => {
    const row = draft.sequencer.sequences[seqId]?.rows.find((r) => r.id === rowId);
    if (!row) return;
    row.source = { ...source };
    if (suggestedName?.trim()) {
      row.name = suggestedName.trim();
    }
  });
}

export function updateSequenceRowMixAction(
  seqId: string,
  rowId: string,
  patch: {
    gainDb?: number;
    pan?: number;
    mute?: boolean;
    solo?: boolean;
    tune?: number;
    decay?: number;
  },
): void {
  useStudioStore.getState().mutateProject('Update sequencer row settings', (draft) => {
    const row = draft.sequencer.sequences[seqId]?.rows.find((r) => r.id === rowId);
    if (!row) return;
    if (patch.gainDb !== undefined) row.gainDb = Math.max(-60, Math.min(6, patch.gainDb));
    if (patch.pan !== undefined) row.pan = Math.max(-1, Math.min(1, patch.pan));
    if (patch.mute !== undefined) row.mute = patch.mute;
    if (patch.solo !== undefined) row.solo = patch.solo;
    if (row.source.kind === 'builtin') {
      if (patch.tune !== undefined) {
        row.source.tune = Math.max(-12, Math.min(12, patch.tune));
      }
      if (patch.decay !== undefined) {
        row.source.decay = Math.max(0.25, Math.min(2, patch.decay));
      }
    }
  });
}

export function placeSequenceRenderInDawAction(opts: {
  sequenceId: string;
  renderAsset: Asset;
  placement: 'bar1' | 'playhead';
  playheadBeat: number;
}): string {
  let createdClipId = '';
  useStudioStore.getState().mutateProject('Send Sequence to DAW', (draft) => {
    const seq = draft.sequencer.sequences[opts.sequenceId];
    draft.assets[opts.renderAsset.id] = opts.renderAsset;

    const idx = draft.daw.trackOrder.length;
    const track = createDefaultTrack(
      seq?.name ?? opts.renderAsset.name,
      TRACK_COLORS[idx % TRACK_COLORS.length]!,
    );
    draft.daw.tracks[track.id] = track;
    draft.daw.trackOrder.push(track.id);

    const clipId = nanoid();
    createdClipId = clipId;
    const clip: Clip = {
      id: clipId,
      trackId: track.id,
      assetId: opts.renderAsset.id,
      startBeat: opts.placement === 'playhead' ? Math.max(0, opts.playheadBeat) : 0,
      sourceStartSec: 0,
      sourceEndSec: opts.renderAsset.durationSec,
      loop: true,
      loopLengthBeats: 4,
      gainDb: 0,
      fadeInSec: 0.005,
      fadeOutSec: 0.005,
      reverse: false,
    };
    draft.daw.clips[clipId] = clip;
  });
  return createdClipId;
}

export function updateSequenceRenderInDawAction(
  sequenceId: string,
  newRenderAsset: Asset,
): number {
  let updated = 0;
  useStudioStore.getState().mutateProject('Update Sequence in DAW', (draft) => {
    draft.assets[newRenderAsset.id] = newRenderAsset;
    const oldAssetIds = new Set(
      Object.values(draft.assets)
        .filter(
          (a) =>
            a.origin?.sourceRef?.kind === 'sequence' &&
            a.origin.sourceRef.id === sequenceId &&
            a.id !== newRenderAsset.id,
        )
        .map((a) => a.id),
    );
    for (const clip of Object.values(draft.daw.clips)) {
      if (oldAssetIds.has(clip.assetId)) {
        clip.assetId = newRenderAsset.id;
        clip.sourceStartSec = 0;
        clip.sourceEndSec = newRenderAsset.durationSec;
        clip.loopLengthBeats = 4;
        updated++;
      }
    }
  });
  return updated;
}

export function applyDrumKitAction(sequenceId: string, kitId: DrumKitId): void {
  useStudioStore.getState().mutateProject(`Load ${kitId} drum kit`, (draft) => {
    const seq = draft.sequencer.sequences[sequenceId];
    if (!seq) return;
    const stepCount = Math.max(16, (seq.lengthBars ?? 1) * 16);
    seq.kitId = kitId;
    seq.rows = buildKitRows(kitId, stepCount, seq.rows, () => nanoid());
  });
}

export function extendSequenceBarsAction(sequenceId: string, addBars = 1): void {
  useStudioStore.getState().mutateProject('Extend sequence bars', (draft) => {
    const seq = draft.sequencer.sequences[sequenceId];
    if (!seq) return;
    const curBars = seq.lengthBars ?? 1;
    const nextBars = Math.min(16, curBars + Math.max(1, addBars));
    if (nextBars === curBars) return;
    seq.lengthBars = nextBars;
    const targetSteps = nextBars * 16;
    for (const row of seq.rows) {
      while (row.steps.length < targetSteps) {
        row.steps.push(0);
      }
    }
    if (draft.daw.patternClips) {
      for (const pc of Object.values(draft.daw.patternClips)) {
        if (pc.kind === 'sequence' && pc.refId === sequenceId && !pc.loop) {
          pc.durationBeats = nextBars * 4;
        }
      }
    }
  });
}
