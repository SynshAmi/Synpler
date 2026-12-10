import { beforeEach, describe, expect, it } from 'vitest';
import {
  addTrackAction,
  deleteTrackAction,
  setProjectKeyAction,
  setProjectTimeSigAction,
  setTrackInstrumentAction,
  setTrackSamplerSourceAction,
} from '../../src/state/actions/project.js';
import { migrateProject } from '../../src/state/migrations.js';
import { createDefaultProject, type Asset } from '../../src/state/schema.js';
import { useStudioStore } from '../../src/state/store.js';

function seedAsset(id: string, name: string): Asset {
  return {
    id,
    name,
    kind: 'import',
    file: { name: `${id}.wav`, mime: 'audio/wav', bytes: 2048 },
    durationSec: 4,
    sampleRate: 48000,
    channels: 2,
    inbox: false,
    createdAt: '2026-12-10T00:00:00.000Z',
  };
}

describe('M-R1 workspace track types, metadata, undo/redo, and compatibility', () => {
  beforeEach(() => {
    const p = createDefaultProject('Workspace Test', 120);
    p.assets['a1'] = seedAsset('a1', 'Kick Loop');
    useStudioStore.getState().setLoadedProject(p);
  });

  it('has Library drawer collapsed by default and opens arrangement as home', () => {
    const ui = useStudioStore.getState().ui;
    expect(ui.sidebarOpen).toBe(false);
    expect(ui.bottomEditorOpen).toBe(false);
    expect(ui.activeScreen).toBe('studio');
  });

  it('creates distinct audio, instrument, sequencer, and sampler tracks with independent state', () => {
    const audioId = addTrackAction(undefined, 'audio');
    const instId = addTrackAction(undefined, 'instrument');
    const seqId1 = addTrackAction(undefined, 'sequencer');
    const seqId2 = addTrackAction(undefined, 'sequencer');
    const samplerId = addTrackAction(undefined, 'sampler');

    expect(audioId).toBeTruthy();
    expect(instId).toBeTruthy();
    expect(seqId1).toBeTruthy();
    expect(seqId2).toBeTruthy();
    expect(samplerId).toBeTruthy();

    const p = useStudioStore.getState().project;
    expect(p.daw.tracks[audioId!]?.kind).toBe('audio');
    expect(p.daw.tracks[instId!]?.kind).toBe('instrument');
    expect(p.daw.tracks[instId!]?.instrument).toBe('piano');
    expect(p.daw.tracks[instId!]?.midiClipId).toBeTruthy();
    expect(p.midi.clips[p.daw.tracks[instId!]!.midiClipId!]).toBeDefined();

    expect(p.daw.tracks[seqId1!]?.kind).toBe('sequencer');
    expect(p.daw.tracks[seqId2!]?.kind).toBe('sequencer');
    expect(p.daw.tracks[seqId1!]?.sequenceId).toBeTruthy();
    expect(p.daw.tracks[seqId2!]?.sequenceId).toBeTruthy();
    // Multiple Drum Sequencer tracks maintain independent sequences
    expect(p.daw.tracks[seqId1!]?.sequenceId).not.toBe(p.daw.tracks[seqId2!]?.sequenceId);

    expect(p.daw.tracks[samplerId!]?.kind).toBe('sampler');

    // Selecting track opens contextual bottom editor
    expect(useStudioStore.getState().ui.selectedTrackId).toBe(samplerId);
    expect(useStudioStore.getState().ui.bottomEditorOpen).toBe(true);
  });

  it('supports undo/redo for typed tracks, key, time signature, instrument, and sampler source', () => {
    setProjectKeyAction('F#', 'minor');
    setProjectTimeSigAction([3, 4]);
    const instId = addTrackAction('Lead Keys', 'instrument')!;
    setTrackInstrumentAction(instId, 'synth');
    const samplerId = addTrackAction('Chops', 'sampler')!;
    setTrackSamplerSourceAction(samplerId, 'a1');

    let st = useStudioStore.getState();
    expect(st.project.key).toBe('F#');
    expect(st.project.scale).toBe('minor');
    expect(st.project.timeSig).toEqual([3, 4]);
    expect(st.project.daw.tracks[instId]?.instrument).toBe('synth');
    expect(st.project.midi.clips[st.project.daw.tracks[instId]!.midiClipId!]?.instrument).toBe('synth');
    expect(st.project.daw.tracks[samplerId]?.samplerSourceAssetId).toBe('a1');

    // Undo sampler load & track creation cleanly
    expect(st.undo()).toBe(true); // undo setTrackSamplerSource
    expect(useStudioStore.getState().project.daw.tracks[samplerId]?.samplerSourceAssetId).toBeUndefined();
    expect(useStudioStore.getState().undo()).toBe(true); // undo add sampler track
    expect(useStudioStore.getState().project.daw.tracks[samplerId]).toBeUndefined();
    expect(useStudioStore.getState().redo()).toBe(true);
    expect(useStudioStore.getState().project.daw.tracks[samplerId]).toBeDefined();

    // Delete track cleans up track and undo restores it cleanly
    deleteTrackAction(instId);
    expect(useStudioStore.getState().project.daw.tracks[instId]).toBeUndefined();
    expect(useStudioStore.getState().undo()).toBe(true);
    st = useStudioStore.getState();
    expect(st.project.daw.tracks[instId]).toBeDefined();
    expect(st.project.midi.clips[st.project.daw.tracks[instId]!.midiClipId!]).toBeDefined();
  });

  it('preserves backward compatibility across legacy v1 projects and ZIP JSON round-trips', () => {
    // Minimal legacy v1 JSON without M-R1 optional fields
    const legacy = JSON.parse(JSON.stringify(createDefaultProject('Legacy Beat', 98))) as Record<
      string,
      unknown
    >;
    const migratedLegacy = migrateProject(legacy);
    expect(migratedLegacy.name).toBe('Legacy Beat');
    expect(migratedLegacy.key).toBeUndefined();
    expect(migratedLegacy.timeSig).toBeUndefined();

    // Rich M-R1 project round-trips through JSON + migrateProject (ZIP project.json path)
    setProjectKeyAction('D', 'minor');
    setProjectTimeSigAction([6, 8]);
    const instId = addTrackAction('Piano Track', 'instrument')!;
    const seqId = addTrackAction('Beat Kit', 'sequencer')!;
    const samplerId = addTrackAction('MPC Track', 'sampler')!;
    setTrackInstrumentAction(instId, 'synth');
    setTrackSamplerSourceAction(samplerId, 'a1');

    const serialized = JSON.parse(JSON.stringify(useStudioStore.getState().project));
    const roundTripped = migrateProject(serialized);
    expect(roundTripped.key).toBe('D');
    expect(roundTripped.scale).toBe('minor');
    expect(roundTripped.timeSig).toEqual([6, 8]);
    expect(roundTripped.daw.tracks[instId]?.kind).toBe('instrument');
    expect(roundTripped.daw.tracks[instId]?.instrument).toBe('synth');
    expect(roundTripped.daw.tracks[seqId]?.kind).toBe('sequencer');
    expect(roundTripped.daw.tracks[samplerId]?.samplerSourceAssetId).toBe('a1');
  });
});
