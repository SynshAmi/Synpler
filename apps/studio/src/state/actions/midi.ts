import { nanoid } from 'nanoid';
import {
  TRACK_COLORS,
  createDefaultTrack,
  type Asset,
  type Clip,
  type InstrumentId,
  type MidiClip,
  type Note,
} from '../schema.js';
import { useStudioStore } from '../store.js';

export function createMidiClipAction(name?: string): string {
  const id = nanoid();
  useStudioStore.getState().mutateProject('Create MIDI clip', (draft) => {
    const idx = Object.keys(draft.midi.clips).length + 1;
    const clip: MidiClip = {
      id,
      name: name?.trim() || `MIDI Clip ${idx}`,
      lengthBars: 2,
      instrument: 'piano',
      gainDb: 0,
      notes: [],
      experimental: false,
    };
    draft.midi.clips[id] = clip;
    draft.midi.activeClipId = id;
  });
  return id;
}

export function addExtractedMidiClipAction(clip: MidiClip): void {
  useStudioStore.getState().mutateProject('Extract MIDI clip', (draft) => {
    draft.midi.clips[clip.id] = {
      ...clip,
      notes: clip.notes.map((n) => ({ ...n })),
      transcription: clip.transcription ? { ...clip.transcription } : undefined,
    };
    draft.midi.activeClipId = clip.id;
  });
}

export function selectMidiClipAction(clipId: string): void {
  useStudioStore.getState().mutateProject('Select MIDI clip', (draft) => {
    if (draft.midi.clips[clipId]) {
      draft.midi.activeClipId = clipId;
    }
  });
}

export function renameMidiClipAction(clipId: string, name: string): void {
  const trimmed = name.trim();
  if (!trimmed) return;
  useStudioStore.getState().mutateProject('Rename MIDI clip', (draft) => {
    const c = draft.midi.clips[clipId];
    if (c) c.name = trimmed;
  });
}

export function duplicateMidiClipAction(clipId: string): string | null {
  let newId: string | null = null;
  useStudioStore.getState().mutateProject('Duplicate MIDI clip', (draft) => {
    const orig = draft.midi.clips[clipId];
    if (!orig) return;
    newId = nanoid();
    draft.midi.clips[newId] = {
      ...orig,
      id: newId,
      name: `${orig.name} Copy`,
      notes: orig.notes.map((n) => ({ ...n, id: nanoid() })),
      transcription: orig.transcription ? { ...orig.transcription } : undefined,
    };
    draft.midi.activeClipId = newId;
  });
  return newId;
}

export function deleteMidiClipAction(clipId: string): void {
  useStudioStore.getState().mutateProject('Delete MIDI clip', (draft) => {
    if (!draft.midi.clips[clipId]) return;
    delete draft.midi.clips[clipId];
    if (draft.midi.activeClipId === clipId) {
      draft.midi.activeClipId = Object.keys(draft.midi.clips)[0];
    }
  });
}

export function updateMidiClipSettingsAction(
  clipId: string,
  patch: {
    lengthBars?: number;
    instrument?: InstrumentId;
    gainDb?: number;
  },
): void {
  useStudioStore.getState().mutateProject('Update MIDI clip settings', (draft) => {
    const c = draft.midi.clips[clipId];
    if (!c) return;
    if (patch.lengthBars !== undefined) {
      c.lengthBars = Math.max(1, Math.min(64, Math.round(patch.lengthBars)));
    }
    if (patch.instrument !== undefined) {
      c.instrument = patch.instrument;
    }
    if (patch.gainDb !== undefined) {
      c.gainDb = Math.max(-36, Math.min(6, patch.gainDb));
    }
  });
}

export function addMidiNoteAction(clipId: string, note: Note): void {
  useStudioStore.getState().mutateProject('Add MIDI note', (draft) => {
    const c = draft.midi.clips[clipId];
    if (!c) return;
    c.notes.push({ ...note });
    c.notes.sort((a, b) => a.startBeat - b.startBeat || a.pitch - b.pitch);
  });
}

export function updateMidiNotesAction(
  clipId: string,
  patches: Array<{
    id: string;
    pitch?: number;
    startBeat?: number;
    durationBeats?: number;
    velocity?: number;
  }>,
  label = 'Edit MIDI notes',
): void {
  if (patches.length === 0) return;
  const map = new Map(patches.map((p) => [p.id, p]));
  useStudioStore.getState().mutateProject(label, (draft) => {
    const c = draft.midi.clips[clipId];
    if (!c) return;
    const maxBeat = c.lengthBars * 4;
    for (const n of c.notes) {
      const p = map.get(n.id);
      if (!p) continue;
      if (p.pitch !== undefined) n.pitch = Math.max(0, Math.min(127, Math.round(p.pitch)));
      if (p.startBeat !== undefined) {
        n.startBeat = Math.max(0, Math.min(maxBeat - 0.0625, p.startBeat));
      }
      if (p.durationBeats !== undefined) {
        n.durationBeats = Math.max(0.0625, Math.min(maxBeat - n.startBeat, p.durationBeats));
      }
      if (p.velocity !== undefined) {
        n.velocity = Math.max(0.01, Math.min(1, p.velocity));
      }
    }
    c.notes.sort((a, b) => a.startBeat - b.startBeat || a.pitch - b.pitch);
  });
}

export function deleteMidiNotesAction(clipId: string, noteIds: string[]): void {
  if (noteIds.length === 0) return;
  const idSet = new Set(noteIds);
  useStudioStore.getState().mutateProject('Delete MIDI notes', (draft) => {
    const c = draft.midi.clips[clipId];
    if (!c) return;
    c.notes = c.notes.filter((n) => !idSet.has(n.id));
  });
}

export function replaceMidiClipNotesAction(
  clipId: string,
  label: string,
  notes: Note[],
): void {
  useStudioStore.getState().mutateProject(label, (draft) => {
    const c = draft.midi.clips[clipId];
    if (!c) return;
    c.notes = notes
      .map((n) => ({ ...n }))
      .sort((a, b) => a.startBeat - b.startBeat || a.pitch - b.pitch);
  });
}

export function placeMidiRenderInDawAction(opts: {
  clipId: string;
  renderAsset: Asset;
  placement: 'bar1' | 'playhead';
  playheadBeat: number;
}): string {
  let createdClipId = '';
  useStudioStore.getState().mutateProject('Send MIDI clip to DAW', (draft) => {
    const midiClip = draft.midi.clips[opts.clipId];
    draft.assets[opts.renderAsset.id] = opts.renderAsset;
    const idx = draft.daw.trackOrder.length;
    const track = createDefaultTrack(
      midiClip?.name ?? opts.renderAsset.name,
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
      loopLengthBeats: (midiClip?.lengthBars ?? 2) * 4,
      gainDb: 0,
      fadeInSec: 0.005,
      fadeOutSec: 0.005,
      reverse: false,
    };
    draft.daw.clips[clipId] = clip;
  });
  return createdClipId;
}

export function updateMidiRenderInDawAction(
  clipId: string,
  newRenderAsset: Asset,
): number {
  let updated = 0;
  useStudioStore.getState().mutateProject('Update MIDI clip in DAW', (draft) => {
    const midiClip = draft.midi.clips[clipId];
    draft.assets[newRenderAsset.id] = newRenderAsset;
    const oldAssetIds = new Set(
      Object.values(draft.assets)
        .filter(
          (a) =>
            a.origin?.sourceRef?.kind === 'midiClip' &&
            a.origin.sourceRef.id === clipId &&
            a.id !== newRenderAsset.id,
        )
        .map((a) => a.id),
    );
    for (const clip of Object.values(draft.daw.clips)) {
      if (oldAssetIds.has(clip.assetId)) {
        clip.assetId = newRenderAsset.id;
        clip.sourceStartSec = 0;
        clip.sourceEndSec = newRenderAsset.durationSec;
        clip.loopLengthBeats = (midiClip?.lengthBars ?? 2) * 4;
        updated++;
      }
    }
  });
  return updated;
}
