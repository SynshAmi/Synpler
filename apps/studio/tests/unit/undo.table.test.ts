import { beforeEach, describe, expect, it } from 'vitest';
import { createDefaultProject, type Asset, type Project } from '../../src/state/schema.js';
import { useStudioStore } from '../../src/state/store.js';
import {
  addAssetAction,
  addTrackAction,
  deleteAssetAction,
  deleteTrackAction,
  findAssetReferences,
  keepAssetFromInboxAction,
  renameAssetAction,
  renameProjectAction,
  renameTrackAction,
  setAssetOverridesAction,
  setMasterGainAction,
  setProjectBpmAction,
  setTrackGainAction,
  setTrackPanAction,
  toggleTrackMuteAction,
  toggleTrackSoloAction,
} from '../../src/state/actions/project.js';
import {
  addSliceInSamplerAction,
  clearAssetOverrideAction,
  sendRegionToDawAction,
  setSamplerSourceAction,
} from '../../src/state/actions/lab.js';
import {
  addOrReplaceSlicesAction,
  assignSingleSliceToPadAction,
  clearPadAction,
  commitRecordedPatternEventsAction,
  createSamplerPatternAction,
  deletePatternEventAction,
  setSamplerPlaybackModeAction,
  shuffleBankPadsAction,
  splitSliceAction,
  updatePadAction,
  updateSamplerPatternSettingsAction,
} from '../../src/state/actions/sampler.js';
import {
  applyTrackFxPresetAction,
  deleteClipsAction,
  duplicateClipsAction,
  moveClipAction,
  placeAssetOnTrackAction,
  splitClipAtBeatAction,
  updateClipSettingsAction,
  upsertAutomationPointAction,
} from '../../src/state/actions/daw.js';
import {
  addStemAssetsAction,
  sendAllStemsToDawAction,
} from '../../src/state/actions/stems.js';
import {
  addSequenceRowAction,
  clearSequenceStepsAction,
  createSequenceAction,
  deleteSequenceAction,
  duplicateSequenceAction,
  moveSequenceRowAction,
  renameSequenceAction,
  setSequenceRowSourceAction,
  setSequenceStepAction,
  setSequenceSwingAction,
  updateSequenceRowMixAction,
} from '../../src/state/actions/sequencer.js';
import {
  addMidiNoteAction,
  createMidiClipAction,
  deleteMidiClipAction,
  deleteMidiNotesAction,
  duplicateMidiClipAction,
  renameMidiClipAction,
  replaceMidiClipNotesAction,
  updateMidiClipSettingsAction,
  updateMidiNotesAction,
} from '../../src/state/actions/midi.js';
import { MAX_UNDO_STEPS } from '../../src/state/undo.js';

function clone<T>(v: T): T {
  return structuredClone(v);
}

function makeTestAsset(id = 'asset-1', inbox = false): Asset {
  return {
    id,
    name: 'Loop 1',
    kind: inbox ? 'capture' : 'import',
    file: { name: `${id}.wav`, mime: 'audio/wav', bytes: 192044 },
    durationSec: 1.0,
    sampleRate: 48000,
    channels: 2,
    inbox,
    createdAt: '2026-12-09T00:00:00.000Z',
  };
}

function stripUpdatedAt(p: Project): Omit<Project, 'updatedAt'> & { updatedAt: string } {
  return { ...p, updatedAt: 'IGNORED' };
}

describe('undo/redo table', () => {
  beforeEach(() => {
    useStudioStore.getState().setLoadedProject(createDefaultProject('Undo Suite', 120));
  });

  const cases: Array<{ name: string; setup?: () => void; act: () => void }> = [
    {
      name: 'renameProject',
      act: () => renameProjectAction('Renamed Studio'),
    },
    {
      name: 'setProjectBpm',
      act: () => setProjectBpmAction(135.5),
    },
    {
      name: 'addAsset',
      act: () => addAssetAction(makeTestAsset('a1')),
    },
    {
      name: 'renameAsset',
      setup: () => addAssetAction(makeTestAsset('a1')),
      act: () => renameAssetAction('a1', 'Kick Loop'),
    },
    {
      name: 'keepAssetFromInbox',
      setup: () => addAssetAction(makeTestAsset('cap1', true)),
      act: () => keepAssetFromInboxAction('cap1'),
    },
    {
      name: 'setAssetOverrides',
      setup: () => addAssetAction(makeTestAsset('a1')),
      act: () => setAssetOverridesAction('a1', { bpm: 128, key: 'C', scale: 'major' }),
    },
    {
      name: 'clearAssetOverride',
      setup: () => {
        addAssetAction(makeTestAsset('a1'));
        setAssetOverridesAction('a1', { bpm: 128, key: 'C', scale: 'major' });
      },
      act: () => clearAssetOverrideAction('a1', 'bpm'),
    },
    {
      name: 'setSamplerSource',
      setup: () => addAssetAction(makeTestAsset('a1')),
      act: () => setSamplerSourceAction('a1'),
    },
    {
      name: 'addSliceInSampler',
      setup: () => addAssetAction(makeTestAsset('a1')),
      act: () => {
        addSliceInSamplerAction('a1', 0.1, 0.5, 'Slice 1');
      },
    },
    {
      name: 'sendRegionToDaw',
      setup: () => addAssetAction(makeTestAsset('a1')),
      act: () => {
        sendRegionToDawAction('a1', 0.2, 0.8);
      },
    },
    {
      name: 'setSamplerPlaybackMode',
      act: () => setSamplerPlaybackModeAction('mono'),
    },
    {
      name: 'splitSlice',
      setup: () => {
        addAssetAction(makeTestAsset('a1'));
        addOrReplaceSlicesAction('a1', [{ startSec: 0, endSec: 1.0 }], 'replace');
      },
      act: () => {
        const sl = useStudioStore.getState().project.sampler.slicesByAsset['a1']![0]!;
        splitSliceAction('a1', sl.id);
      },
    },
    {
      name: 'chopReplaceSlices',
      setup: () => addAssetAction(makeTestAsset('a1')),
      act: () =>
        addOrReplaceSlicesAction(
          'a1',
          [
            { startSec: 0, endSec: 0.5 },
            { startSec: 0.5, endSec: 1.0 },
          ],
          'replace',
        ),
    },
    {
      name: 'assignSingleSliceToPad',
      setup: () => addAssetAction(makeTestAsset('a1')),
      act: () => {
        assignSingleSliceToPadAction('A1', {
          id: 'sl1',
          assetId: 'a1',
          startSec: 0,
          endSec: 0.5,
        });
      },
    },
    {
      name: 'updatePad',
      setup: () => {
        addAssetAction(makeTestAsset('a1'));
        assignSingleSliceToPadAction('A1', {
          id: 'sl1',
          assetId: 'a1',
          startSec: 0,
          endSec: 0.5,
        });
      },
      act: () => updatePadAction('A1', { gainDb: -3, semitones: 5, pitchMode: 'independent' }),
    },
    {
      name: 'shuffleBank',
      setup: () => {
        addAssetAction(makeTestAsset('a1'));
        assignSingleSliceToPadAction('A1', { id: 's1', assetId: 'a1', startSec: 0, endSec: 0.4 });
        assignSingleSliceToPadAction('A2', { id: 's2', assetId: 'a1', startSec: 0.4, endSec: 0.8 });
      },
      act: () => shuffleBankPadsAction('A', 42),
    },
    {
      name: 'clearPad',
      setup: () => {
        addAssetAction(makeTestAsset('a1'));
        assignSingleSliceToPadAction('A1', { id: 's1', assetId: 'a1', startSec: 0, endSec: 0.5 });
      },
      act: () => clearPadAction('A1'),
    },
    {
      name: 'updateSamplerPatternSettings',
      setup: () => {
        createSamplerPatternAction('Pat 2');
      },
      act: () => {
        const pid = useStudioStore.getState().project.sampler.activePatternId!;
        updateSamplerPatternSettingsAction(pid, { quantize: '1/16', swing: 62, lengthBars: 4 });
      },
    },
    {
      name: 'commitRecordedPatternEvents',
      setup: () => {
        createSamplerPatternAction('Pat 2');
      },
      act: () => {
        const pid = useStudioStore.getState().project.sampler.activePatternId!;
        commitRecordedPatternEventsAction(pid, [
          { id: 'e1', padId: 'A1', startBeat: 0.1 },
          { id: 'e2', padId: 'A2', startBeat: 1.1 },
        ]);
      },
    },
    {
      name: 'deletePatternEvent',
      setup: () => {
        createSamplerPatternAction('Pat 2');
        const pid = useStudioStore.getState().project.sampler.activePatternId!;
        commitRecordedPatternEventsAction(pid, [
          { id: 'e1', padId: 'A1', startBeat: 0.1 },
          { id: 'e2', padId: 'A2', startBeat: 1.1 },
        ]);
      },
      act: () => {
        const pid = useStudioStore.getState().project.sampler.activePatternId!;
        deletePatternEventAction(pid, 'e2');
      },
    },
    {
      name: 'placeAssetClipInDaw',
      setup: () => addAssetAction(makeTestAsset('a1')),
      act: () => {
        placeAssetOnTrackAction('a1', undefined, 4);
      },
    },
    {
      name: 'moveClip',
      setup: () => {
        addAssetAction(makeTestAsset('a1'));
        placeAssetOnTrackAction('a1', undefined, 0);
      },
      act: () => {
        const cid = Object.keys(useStudioStore.getState().project.daw.clips)[0]!;
        moveClipAction(cid, 8);
      },
    },
    {
      name: 'splitClip',
      setup: () => {
        addAssetAction(makeTestAsset('a1'));
        placeAssetOnTrackAction('a1', undefined, 0);
      },
      act: () => {
        const cid = Object.keys(useStudioStore.getState().project.daw.clips)[0]!;
        splitClipAtBeatAction(cid, 1);
      },
    },
    {
      name: 'duplicateClip',
      setup: () => {
        addAssetAction(makeTestAsset('a1'));
        placeAssetOnTrackAction('a1', undefined, 0);
      },
      act: () => {
        const cid = Object.keys(useStudioStore.getState().project.daw.clips)[0]!;
        duplicateClipsAction([cid]);
      },
    },
    {
      name: 'updateClipLoopAndDelete',
      setup: () => {
        addAssetAction(makeTestAsset('a1'));
        placeAssetOnTrackAction('a1', undefined, 0);
      },
      act: () => {
        const cid = Object.keys(useStudioStore.getState().project.daw.clips)[0]!;
        updateClipSettingsAction(cid, { loop: true, loopLengthBeats: 16, fadeInSec: 0.02 });
      },
    },
    {
      name: 'deleteClip',
      setup: () => {
        addAssetAction(makeTestAsset('a1'));
        placeAssetOnTrackAction('a1', undefined, 0);
      },
      act: () => {
        const cid = Object.keys(useStudioStore.getState().project.daw.clips)[0]!;
        deleteClipsAction([cid]);
      },
    },
    {
      name: 'applyFxPreset',
      act: () => {
        const tid = useStudioStore.getState().project.daw.trackOrder[0]!;
        applyTrackFxPresetAction(tid, 'dub-delay');
      },
    },
    {
      name: 'editAutomation',
      act: () => {
        const tid = useStudioStore.getState().project.daw.trackOrder[0]!;
        upsertAutomationPointAction(tid, 'gain', 4, -6);
      },
    },
    {
      name: 'addTrack',
      act: () => {
        addTrackAction('Drums');
      },
    },
    {
      name: 'renameTrack',
      act: () => {
        const trackId = useStudioStore.getState().project.daw.trackOrder[0]!;
        renameTrackAction(trackId, 'Bass');
      },
    },
    {
      name: 'deleteTrack',
      setup: () => {
        addTrackAction('Extra');
      },
      act: () => {
        const trackId = useStudioStore.getState().project.daw.trackOrder[1]!;
        deleteTrackAction(trackId);
      },
    },
    {
      name: 'setTrackGain',
      act: () => {
        const trackId = useStudioStore.getState().project.daw.trackOrder[0]!;
        setTrackGainAction(trackId, -6);
      },
    },
    {
      name: 'setTrackPan',
      act: () => {
        const trackId = useStudioStore.getState().project.daw.trackOrder[0]!;
        setTrackPanAction(trackId, -0.5);
      },
    },
    {
      name: 'toggleTrackMute',
      act: () => {
        const trackId = useStudioStore.getState().project.daw.trackOrder[0]!;
        toggleTrackMuteAction(trackId);
      },
    },
    {
      name: 'toggleTrackSolo',
      act: () => {
        const trackId = useStudioStore.getState().project.daw.trackOrder[0]!;
        toggleTrackSoloAction(trackId);
      },
    },
    {
      name: 'setMasterGain',
      act: () => setMasterGainAction(-3),
    },
    {
      name: 'addStemAssets',
      setup: () => addAssetAction(makeTestAsset('parent-1')),
      act: () => {
        addStemAssetsAction('parent-1', [
          makeTestAsset('stem-vocals'),
          makeTestAsset('stem-drums'),
        ]);
      },
    },
    {
      name: 'sendAllStemsToDaw',
      setup: () => {
        addAssetAction(makeTestAsset('stem-v'));
        addAssetAction(makeTestAsset('stem-d'));
      },
      act: () => {
        const s = useStudioStore.getState().project.assets;
        sendAllStemsToDawAction([s['stem-v']!, s['stem-d']!], 0);
      },
    },
    {
      name: 'createSequence',
      act: () => createSequenceAction('Boom Bap'),
    },
    {
      name: 'renameSequence',
      act: () => {
        const sid = useStudioStore.getState().project.sequencer.activeSequenceId!;
        renameSequenceAction(sid, 'Techno Kit');
      },
    },
    {
      name: 'duplicateSequence',
      act: () => {
        const sid = useStudioStore.getState().project.sequencer.activeSequenceId!;
        duplicateSequenceAction(sid);
      },
    },
    {
      name: 'deleteSequence',
      setup: () => createSequenceAction('Extra Seq'),
      act: () => {
        const sid = useStudioStore.getState().project.sequencer.activeSequenceId!;
        deleteSequenceAction(sid);
      },
    },
    {
      name: 'setSequenceStep',
      act: () => {
        const s = useStudioStore.getState().project.sequencer;
        const sid = s.activeSequenceId!;
        const rid = s.sequences[sid]!.rows[0]!.id;
        setSequenceStepAction(sid, rid, 0, 2);
      },
    },
    {
      name: 'setSequenceSwing',
      act: () => {
        const sid = useStudioStore.getState().project.sequencer.activeSequenceId!;
        setSequenceSwingAction(sid, 66);
      },
    },
    {
      name: 'updateSequenceRowMix',
      act: () => {
        const s = useStudioStore.getState().project.sequencer;
        const sid = s.activeSequenceId!;
        const rid = s.sequences[sid]!.rows[0]!.id;
        updateSequenceRowMixAction(sid, rid, { tune: -3, decay: 1.5, pan: 0.25 });
      },
    },
    {
      name: 'addAndClearSeqRowTransaction',
      setup: () => addAssetAction(makeTestAsset('seq-a1')),
      act: () => {
        useStudioStore.getState().beginTransaction('Edit sequence rows');
        const s = useStudioStore.getState().project.sequencer;
        const sid = s.activeSequenceId!;
        const newRowId = addSequenceRowAction(sid, { name: 'Custom' })!;
        setSequenceRowSourceAction(sid, newRowId, {
          kind: 'asset',
          assetId: 'seq-a1',
          startSec: 0,
          endSec: 0.5,
        });
        moveSequenceRowAction(sid, newRowId, -1);
        setSequenceStepAction(sid, newRowId, 4, 1);
        clearSequenceStepsAction(sid);
        useStudioStore.getState().commitTransaction();
      },
    },
    {
      name: 'createMidiClip',
      act: () => createMidiClipAction('Lead Melody'),
    },
    {
      name: 'renameAndUpdateMidiClip',
      setup: () => createMidiClipAction('Clip A'),
      act: () => {
        useStudioStore.getState().beginTransaction('Edit clip props');
        const cid = useStudioStore.getState().project.midi.activeClipId!;
        renameMidiClipAction(cid, 'Piano Arp');
        updateMidiClipSettingsAction(cid, { instrument: 'synth', lengthBars: 4, gainDb: -3 });
        useStudioStore.getState().commitTransaction();
      },
    },
    {
      name: 'duplicateAndDeleteMidiClip',
      setup: () => createMidiClipAction('Clip B'),
      act: () => {
        useStudioStore.getState().beginTransaction('Dup & delete');
        const cid = useStudioStore.getState().project.midi.activeClipId!;
        const dup = duplicateMidiClipAction(cid)!;
        deleteMidiClipAction(dup);
        deleteMidiClipAction(cid);
        useStudioStore.getState().commitTransaction();
      },
    },
    {
      name: 'addEditAndDeleteMidiNotes',
      setup: () => createMidiClipAction('Clip Notes'),
      act: () => {
        useStudioStore.getState().beginTransaction('Edit notes batch');
        const cid = useStudioStore.getState().project.midi.activeClipId!;
        addMidiNoteAction(cid, {
          id: 'mn1',
          pitch: 60,
          startBeat: 0,
          durationBeats: 0.5,
          velocity: 0.8,
        });
        addMidiNoteAction(cid, {
          id: 'mn2',
          pitch: 62,
          startBeat: 1,
          durationBeats: 0.5,
          velocity: 0.8,
        });
        updateMidiNotesAction(cid, [{ id: 'mn1', pitch: 64, startBeat: 0.5 }]);
        replaceMidiClipNotesAction(cid, 'Transpose', [
          { id: 'mn1', pitch: 67, startBeat: 0.5, durationBeats: 1, velocity: 0.9 },
          { id: 'mn2', pitch: 62, startBeat: 1, durationBeats: 0.5, velocity: 0.8 },
        ]);
        deleteMidiNotesAction(cid, ['mn1']);
        useStudioStore.getState().commitTransaction();
      },
    },
  ];

  for (const tc of cases) {
    it(`do/undo/redo deep-equals for ${tc.name}`, () => {
      tc.setup?.();
      const before = clone(stripUpdatedAt(useStudioStore.getState().project));
      tc.act();
      const after = clone(stripUpdatedAt(useStudioStore.getState().project));
      expect(after).not.toEqual(before);

      expect(useStudioStore.getState().undo()).toBe(true);
      expect(stripUpdatedAt(useStudioStore.getState().project)).toEqual(before);

      expect(useStudioStore.getState().redo()).toBe(true);
      expect(stripUpdatedAt(useStudioStore.getState().project)).toEqual(after);
    });
  }

  it('groups continuous gestures via transactions into one undo step', () => {
    const trackId = useStudioStore.getState().project.daw.trackOrder[0]!;
    const before = clone(stripUpdatedAt(useStudioStore.getState().project));

    useStudioStore.getState().beginTransaction('Fader drag');
    setTrackGainAction(trackId, -2);
    setTrackGainAction(trackId, -4);
    setTrackGainAction(trackId, -8);
    useStudioStore.getState().commitTransaction();

    expect(useStudioStore.getState().undoState.undoStack).toHaveLength(1);
    expect(useStudioStore.getState().undoState.undoStack[0]?.label).toBe('Fader drag');
    expect(useStudioStore.getState().project.daw.tracks[trackId]?.gainDb).toBe(-8);

    useStudioStore.getState().undo();
    expect(stripUpdatedAt(useStudioStore.getState().project)).toEqual(before);

    useStudioStore.getState().redo();
    expect(useStudioStore.getState().project.daw.tracks[trackId]?.gainDb).toBe(-8);
  });

  it('deleteAsset removes all references in one undoable step', () => {
    const store = useStudioStore.getState();
    const asset = makeTestAsset('a-ref');
    addAssetAction(asset);
    const trackId = store.project.daw.trackOrder[0]!;
    store.mutateProject('Seed references', (draft) => {
      draft.sampler.sourceAssetId = asset.id;
      draft.sampler.slicesByAsset[asset.id] = [
        { id: 's1', assetId: asset.id, startSec: 0, endSec: 0.5 },
      ];
      draft.sampler.pads.A1.region = { assetId: asset.id, startSec: 0, endSec: 0.5 };
      draft.sampler.pads.A2.random = { assetId: asset.id };
      const seqId = draft.sequencer.activeSequenceId!;
      draft.sequencer.sequences[seqId]!.rows.push({
        id: 'row-asset',
        name: 'Own slice',
        source: { kind: 'asset', assetId: asset.id, startSec: 0, endSec: 0.25 },
        steps: Array.from({ length: 16 }, () => 0 as const),
        gainDb: 0,
        pan: 0,
        mute: false,
        solo: false,
      });
      draft.midi.clips['m1'] = {
        id: 'm1',
        name: 'M1',
        lengthBars: 2,
        instrument: 'piano',
        gainDb: 0,
        notes: [],
        sourceAssetId: asset.id,
        experimental: true,
      };
      draft.daw.clips['c1'] = {
        id: 'c1',
        trackId,
        assetId: asset.id,
        startBeat: 0,
        sourceStartSec: 0,
        sourceEndSec: 1,
        loop: false,
        gainDb: 0,
        fadeInSec: 0.005,
        fadeOutSec: 0.005,
        reverse: false,
      };
    });

    const refs = findAssetReferences(useStudioStore.getState().project, asset.id);
    expect(refs.totalReferences).toBe(7);

    const beforeDelete = clone(stripUpdatedAt(useStudioStore.getState().project));
    deleteAssetAction(asset.id);
    const afterDelete = useStudioStore.getState().project;
    expect(afterDelete.assets[asset.id]).toBeUndefined();
    expect(findAssetReferences(afterDelete, asset.id).totalReferences).toBe(0);

    useStudioStore.getState().undo();
    expect(stripUpdatedAt(useStudioStore.getState().project)).toEqual(beforeDelete);
  });

  it('caps history at 200 steps', () => {
    for (let i = 0; i < MAX_UNDO_STEPS + 15; i++) {
      setProjectBpmAction(60 + (i % 100));
    }
    expect(useStudioStore.getState().undoState.undoStack.length).toBe(MAX_UNDO_STEPS);
  });
});
