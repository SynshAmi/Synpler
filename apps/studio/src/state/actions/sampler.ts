import { nanoid } from 'nanoid';
import {
  PAD_BANKS,
  PAD_IDS,
  createDefaultPad,
  createDefaultSamplerPattern,
  createDefaultTrack,
  TRACK_COLORS,
  type Clip,
  type Pad,
  type PadBank,
  type PadEvent,
  type PadId,
  type SamplerPattern,
  type Slice,
} from '../schema.js';
import { useStudioStore } from '../store.js';

export function setSamplerSnapToZeroAction(snap: boolean): void {
  useStudioStore.getState().mutateProject('Toggle zero-crossing snap', (draft) => {
    draft.sampler.snapToZero = snap;
  });
}

export function setSamplerPlaybackModeAction(mode: 'poly' | 'mono'): void {
  useStudioStore.getState().mutateProject(`Set sampler playback mode (${mode})`, (draft) => {
    draft.sampler.playbackMode = mode;
  });
}

export function addOrReplaceSlicesAction(
  assetId: string,
  slices: Array<{ startSec: number; endSec: number; name?: string }>,
  mode: 'replace' | 'add',
): void {
  useStudioStore.getState().mutateProject(
    mode === 'replace' ? 'Chop slices (replace)' : 'Chop slices (add)',
    (draft) => {
      const existing = mode === 'add' ? [...(draft.sampler.slicesByAsset[assetId] ?? [])] : [];
      const baseIndex = existing.length;
      for (let i = 0; i < slices.length && existing.length < 64; i++) {
        const s = slices[i]!;
        if (s.endSec <= s.startSec) continue;
        existing.push({
          id: nanoid(),
          assetId,
          startSec: s.startSec,
          endSec: s.endSec,
          name: s.name ?? `Slice ${baseIndex + i + 1}`,
        });
      }
      existing.sort((a, b) => a.startSec - b.startSec);
      draft.sampler.slicesByAsset[assetId] = existing;
    },
  );
}

export function updateSliceAction(
  assetId: string,
  sliceId: string,
  patch: Partial<Pick<Slice, 'startSec' | 'endSec' | 'name'>>,
): void {
  useStudioStore.getState().mutateProject('Edit slice', (draft) => {
    const list = draft.sampler.slicesByAsset[assetId];
    if (!list) return;
    const item = list.find((s) => s.id === sliceId);
    if (!item) return;
    Object.assign(item, patch);
    list.sort((a, b) => a.startSec - b.startSec);
  });
}

export function deleteSliceAction(assetId: string, sliceId: string): void {
  useStudioStore.getState().mutateProject('Delete slice', (draft) => {
    const list = draft.sampler.slicesByAsset[assetId];
    if (!list) return;
    draft.sampler.slicesByAsset[assetId] = list.filter((s) => s.id !== sliceId);
  });
}

export function splitSliceAction(assetId: string, sliceId: string): string | null {
  let firstNewId: string | null = null;
  useStudioStore.getState().mutateProject('Split slice', (draft) => {
    const list = draft.sampler.slicesByAsset[assetId];
    if (!list) return;
    const idx = list.findIndex((s) => s.id === sliceId);
    if (idx < 0) return;
    const target = list[idx]!;
    if (target.endSec - target.startSec < 0.04) return;
    const mid = Number(((target.startSec + target.endSec) / 2).toFixed(4));
    const a: Slice = {
      id: nanoid(),
      assetId,
      startSec: target.startSec,
      endSec: mid,
      name: target.name ? `${target.name}a` : undefined,
    };
    const b: Slice = {
      id: nanoid(),
      assetId,
      startSec: mid,
      endSec: target.endSec,
      name: target.name ? `${target.name}b` : undefined,
    };
    firstNewId = a.id;
    list.splice(idx, 1, a, b);
    list.sort((x, y) => x.startSec - y.startSec);
  });
  return firstNewId;
}

export function assignSlicesToPadsAction(
  slices: readonly Slice[],
  startBank: PadBank = 'A',
): void {
  const startBankIndex = Math.max(0, PAD_BANKS.indexOf(startBank)) * 16;
  useStudioStore.getState().mutateProject('Assign slices to pads', (draft) => {
    for (let i = 0; i < slices.length && startBankIndex + i < PAD_IDS.length; i++) {
      const padId = PAD_IDS[startBankIndex + i]!;
      const sl = slices[i]!;
      const pad = draft.sampler.pads[padId];
      delete pad.random;
      pad.name = sl.name ?? `Slice ${i + 1}`;
      pad.region = {
        assetId: sl.assetId,
        startSec: sl.startSec,
        endSec: sl.endSec,
      };
    }
  });
}

export function assignSingleSliceToPadAction(padId: PadId, slice: Slice): void {
  useStudioStore.getState().mutateProject(`Assign slice to ${padId}`, (draft) => {
    const pad = draft.sampler.pads[padId];
    delete pad.random;
    pad.name = slice.name ?? padId;
    pad.region = {
      assetId: slice.assetId,
      startSec: slice.startSec,
      endSec: slice.endSec,
    };
  });
}

export function setPadRandomSourceAction(padId: PadId, assetId: string | undefined): void {
  useStudioStore.getState().mutateProject(`Set random source on ${padId}`, (draft) => {
    const pad = draft.sampler.pads[padId];
    if (assetId) {
      delete pad.region;
      pad.random = { assetId };
      const asset = draft.assets[assetId];
      pad.name = asset ? `Rnd: ${asset.name}` : `Rnd ${padId}`;
    } else {
      delete pad.random;
    }
  });
}

export function updatePadAction(
  padId: PadId,
  patch: Partial<Omit<Pad, 'id'>>,
  label = `Update pad ${padId}`,
): void {
  useStudioStore.getState().mutateProject(label, (draft) => {
    const pad = draft.sampler.pads[padId];
    Object.assign(pad, patch);
  });
}

export function clearPadAction(padId: PadId): void {
  useStudioStore.getState().mutateProject(`Clear pad ${padId}`, (draft) => {
    draft.sampler.pads[padId] = createDefaultPad(padId);
  });
}

export function shuffleBankPadsAction(bank: PadBank, seed?: number): void {
  const bankIdx = PAD_BANKS.indexOf(bank);
  if (bankIdx < 0) return;
  const ids = PAD_IDS.slice(bankIdx * 16, bankIdx * 16 + 16);

  useStudioStore.getState().mutateProject(`Shuffle Bank ${bank}`, (draft) => {
    const assigned = ids.filter((id) => draft.sampler.pads[id].region || draft.sampler.pads[id].random);
    if (assigned.length < 2) return;

    const payloads = assigned.map((id) => ({
      name: draft.sampler.pads[id].name,
      region: draft.sampler.pads[id].region,
      random: draft.sampler.pads[id].random,
    }));

    // Deterministic Fisher-Yates if seed given, otherwise Math.random
    let state = (seed ?? Math.floor(Math.random() * 0xffffffff)) >>> 0;
    const nextRand = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 4294967296;
    };

    for (let i = payloads.length - 1; i > 0; i--) {
      const j = Math.floor(nextRand() * (i + 1));
      const tmp = payloads[i]!;
      payloads[i] = payloads[j]!;
      payloads[j] = tmp;
    }

    for (let i = 0; i < assigned.length; i++) {
      const pad = draft.sampler.pads[assigned[i]!];
      const p = payloads[i]!;
      pad.name = p.name;
      if (p.region) {
        pad.region = p.region;
        delete pad.random;
      } else if (p.random) {
        pad.random = p.random;
        delete pad.region;
      }
    }
  });
}

// --- Pattern Actions ---

export function selectSamplerPatternAction(patternId: string): void {
  useStudioStore.getState().mutateProject('Select pattern', (draft) => {
    if (draft.sampler.patterns[patternId]) {
      draft.sampler.activePatternId = patternId;
    }
  });
}

export function createSamplerPatternAction(name?: string): string {
  const count = Object.keys(useStudioStore.getState().project.sampler.patterns).length;
  const pat = createDefaultSamplerPattern(name ?? `Pattern ${count + 1}`);
  useStudioStore.getState().mutateProject('Create sampler pattern', (draft) => {
    draft.sampler.patterns[pat.id] = pat;
    draft.sampler.activePatternId = pat.id;
  });
  return pat.id;
}

export function renameSamplerPatternAction(patternId: string, name: string): void {
  const trimmed = name.trim();
  if (!trimmed) return;
  useStudioStore.getState().mutateProject('Rename pattern', (draft) => {
    const p = draft.sampler.patterns[patternId];
    if (p) p.name = trimmed;
  });
}

export function duplicateSamplerPatternAction(patternId: string): string | null {
  const src = useStudioStore.getState().project.sampler.patterns[patternId];
  if (!src) return null;
  const copyId = nanoid();
  const cloned: SamplerPattern = {
    ...structuredClone(src),
    id: copyId,
    name: `${src.name} (copy)`,
    events: src.events.map((e) => ({ ...e, id: nanoid() })),
  };
  useStudioStore.getState().mutateProject('Duplicate sampler pattern', (draft) => {
    draft.sampler.patterns[copyId] = cloned;
    draft.sampler.activePatternId = copyId;
  });
  return copyId;
}

export function deleteSamplerPatternAction(patternId: string): void {
  useStudioStore.getState().mutateProject('Delete sampler pattern', (draft) => {
    const keys = Object.keys(draft.sampler.patterns);
    if (keys.length <= 1) return; // Always keep at least 1 pattern
    delete draft.sampler.patterns[patternId];
    if (draft.sampler.activePatternId === patternId) {
      draft.sampler.activePatternId = Object.keys(draft.sampler.patterns)[0];
    }
  });
}

export function updateSamplerPatternSettingsAction(
  patternId: string,
  patch: Partial<Pick<SamplerPattern, 'lengthBars' | 'quantize' | 'swing'>>,
): void {
  useStudioStore.getState().mutateProject('Update pattern settings', (draft) => {
    const p = draft.sampler.patterns[patternId];
    if (!p) return;
    if (patch.lengthBars !== undefined) p.lengthBars = patch.lengthBars;
    if (patch.quantize !== undefined) p.quantize = patch.quantize;
    if (patch.swing !== undefined) p.swing = Math.max(50, Math.min(75, patch.swing));
  });
}

export function clearSamplerPatternAction(patternId: string): void {
  useStudioStore.getState().mutateProject('Clear pattern events', (draft) => {
    const p = draft.sampler.patterns[patternId];
    if (p) p.events = [];
  });
}

export function commitRecordedPatternEventsAction(
  patternId: string,
  newEvents: PadEvent[],
): void {
  if (newEvents.length === 0) return;
  useStudioStore.getState().mutateProject('Record sampler pattern', (draft) => {
    const p = draft.sampler.patterns[patternId];
    if (!p) return;
    p.events.push(...newEvents);
    p.events.sort((a, b) => a.startBeat - b.startBeat);
  });
}

export function movePatternEventAction(
  patternId: string,
  eventId: string,
  newStartBeat: number,
): void {
  useStudioStore.getState().mutateProject('Move hit in pattern', (draft) => {
    const p = draft.sampler.patterns[patternId];
    if (!p) return;
    const ev = p.events.find((e) => e.id === eventId);
    if (!ev) return;
    const maxBeat = p.lengthBars * 4;
    ev.startBeat = Math.max(0, Math.min(maxBeat - 0.01, newStartBeat));
    p.events.sort((a, b) => a.startBeat - b.startBeat);
  });
}

export function deletePatternEventAction(patternId: string, eventId: string): void {
  useStudioStore.getState().mutateProject('Delete hit from pattern', (draft) => {
    const p = draft.sampler.patterns[patternId];
    if (!p) return;
    p.events = p.events.filter((e) => e.id !== eventId);
  });
}

export function placePatternRenderInDawAction(opts: {
  patternId: string;
  renderAsset: Parameters<typeof useStudioStore.getState>['length'] extends never ? never : import('../schema.js').Asset;
  placement: 'bar1' | 'playhead';
  playheadBeat: number;
}): string {
  let createdClipId = '';
  useStudioStore.getState().mutateProject('Send Sampler pattern to DAW', (draft) => {
    const pat = draft.sampler.patterns[opts.patternId];
    draft.assets[opts.renderAsset.id] = opts.renderAsset;
    const idx = draft.daw.trackOrder.length;
    const track = createDefaultTrack(
      pat?.name ?? opts.renderAsset.name,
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
      loopLengthBeats: (pat?.lengthBars ?? 2) * 4,
      gainDb: 0,
      fadeInSec: 0.005,
      fadeOutSec: 0.005,
      reverse: false,
    };
    draft.daw.clips[clipId] = clip;
  });
  return createdClipId;
}

export function updatePatternRenderInDawAction(
  patternId: string,
  newRenderAsset: import('../schema.js').Asset,
): number {
  let updatedCount = 0;
  useStudioStore.getState().mutateProject('Update pattern in DAW', (draft) => {
    draft.assets[newRenderAsset.id] = newRenderAsset;
    for (const clip of Object.values(draft.daw.clips)) {
      const oldAsset = draft.assets[clip.assetId];
      if (
        oldAsset?.kind === 'render' &&
        oldAsset.origin?.sourceRef?.kind === 'samplerPattern' &&
        oldAsset.origin.sourceRef.id === patternId
      ) {
        clip.assetId = newRenderAsset.id;
        clip.sourceStartSec = 0;
        clip.sourceEndSec = newRenderAsset.durationSec;
        updatedCount++;
      }
    }
  });
  return updatedCount;
}
