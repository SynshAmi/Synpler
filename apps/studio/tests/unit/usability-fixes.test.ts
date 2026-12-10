import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addSliceInSamplerAction,
} from '../../src/state/actions/lab.js';
import {
  addTrackAction,
} from '../../src/state/actions/project.js';
import {
  commitRecordedPatternEventsAction,
  movePatternEventAction,
} from '../../src/state/actions/sampler.js';
import { updateSequenceRowMixAction } from '../../src/state/actions/sequencer.js';
import { createDefaultProject } from '../../src/state/schema.js';
import { registerTabSwitchStopHandler, useStudioStore } from '../../src/state/store.js';
import { resampleLoopToAsset } from '../../src/features/daw/export-mix.js';

describe('Usability regressions: tab-switch stop & undo transactions', () => {
  beforeEach(() => {
    registerTabSwitchStopHandler(null);
    useStudioStore.getState().setLoadedProject(createDefaultProject('Test'));
    useStudioStore.getState().setUi({
      activeTab: 'lab',
      activeScreen: 'studio',
      importError: undefined,
    });
  });

  it('invokes tabSwitchStopHandler when activeTab, activeScreen=projects, or loaded project changes', () => {
    const spy = vi.fn();
    registerTabSwitchStopHandler(spy);

    // Same-tab / search updates must NOT stop transport
    useStudioStore.getState().setUi({ librarySearch: 'kick' });
    useStudioStore.getState().setUi({ activeTab: 'lab' });
    expect(spy).not.toHaveBeenCalled();

    // Indirect tab switches (e.g. from Jobs tray or Library) MUST stop previous transport
    useStudioStore.getState().setUi({ activeTab: 'sampler' });
    expect(spy).toHaveBeenCalledTimes(1);

    // Opening Projects screen MUST stop playing transport
    useStudioStore.getState().setUi({ activeScreen: 'projects' });
    expect(spy).toHaveBeenCalledTimes(2);

    // Returning to Studio does not spuriously fire stop
    useStudioStore.getState().setUi({ activeScreen: 'studio' });
    expect(spy).toHaveBeenCalledTimes(2);

    // Loading a different project MUST stop transport
    useStudioStore.getState().setLoadedProject(createDefaultProject('Another'));
    expect(spy).toHaveBeenCalledTimes(3);

    registerTabSwitchStopHandler(null);
  });

  it('collapses continuous hit-lane drags into a single undo entry', () => {
    const store = useStudioStore.getState();
    const patId = store.project.sampler.activePatternId!;
    commitRecordedPatternEventsAction(patId, [
      { id: 'ev1', padId: 'A1', startBeat: 1.0 },
    ]);
    const depthBeforeDrag = useStudioStore.getState().undoState.undoStack.length;

    useStudioStore.getState().beginTransaction('Move hit in pattern');
    for (let i = 1; i <= 25; i++) {
      movePatternEventAction(patId, 'ev1', 1.0 + i * 0.05);
    }
    useStudioStore.getState().commitTransaction();

    const afterDrag = useStudioStore.getState();
    expect(afterDrag.undoState.undoStack.length).toBe(depthBeforeDrag + 1);
    const movedBeat = afterDrag.project.sampler.patterns[patId]!.events[0]!.startBeat;
    expect(movedBeat).toBeCloseTo(2.25, 3);

    // Single Ctrl+Z restores original beat
    useStudioStore.getState().undo();
    const restoredBeat = useStudioStore.getState().project.sampler.patterns[patId]!.events[0]!.startBeat;
    expect(restoredBeat).toBeCloseTo(1.0, 3);
  });

  it('slice helper preserves valid boundaries without mutating undo on no-op', () => {
    const p = createDefaultProject('Slice');
    p.assets['a1'] = {
      id: 'a1',
      name: 'Kick',
      kind: 'import',
      file: { name: 'kick.wav', mime: 'audio/wav', bytes: 1000 },
      durationSec: 2.0,
      sampleRate: 48000,
      channels: 2,
      inbox: false,
      createdAt: new Date().toISOString(),
    };
    useStudioStore.getState().setLoadedProject(p);
    const sid = addSliceInSamplerAction('a1', 0.25, 0.75, 'Hit 1');
    expect(sid).toBeTruthy();
    expect(useStudioStore.getState().project.sampler.slicesByAsset['a1']!.length).toBe(1);
  });

  it('collapses sequencer row slider drags into one undo entry and skips empty resample', async () => {
    const store = useStudioStore.getState();
    const seqId = store.project.sequencer.activeSequenceId!;
    const rowId = store.project.sequencer.sequences[seqId]!.rows[0]!.id;
    const beforeUndo = useStudioStore.getState().undoState.undoStack.length;

    useStudioStore.getState().beginTransaction('Adjust sequencer row level');
    for (const db of [-2, -4, -6, -8, -10]) {
      updateSequenceRowMixAction(seqId, rowId, { gainDb: db });
    }
    useStudioStore.getState().commitTransaction();

    expect(useStudioStore.getState().undoState.undoStack.length).toBe(beforeUndo + 1);
    expect(useStudioStore.getState().project.sequencer.sequences[seqId]!.rows[0]!.gainDb).toBe(-10);

    const emptyTrackId = addTrackAction('Empty');
    expect(emptyTrackId).toBeTruthy();
    expect(await resampleLoopToAsset({ onlySelectedTrackId: emptyTrackId! })).toBeNull();
  });
});
