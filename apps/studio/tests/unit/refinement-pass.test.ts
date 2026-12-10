import { beforeEach, describe, expect, it } from 'vitest';
import { midiPitchToPadId, padIdToMidiPitch } from '../../src/audio/dsp/midi-editor.js';
import { DRUM_KITS } from '../../src/features/sequencer/sequencer-kits.js';
import {
  copyPatternClip,
  duplicatePatternClipAction,
  extendPatternClipAction,
  mergePatternClipsAction,
  pastePatternClipAtBeatAction,
  splitPatternClipAtBeatAction,
  togglePatternClipLoopAction,
} from '../../src/state/actions/pattern-clips.js';
import { addTrackAction } from '../../src/state/actions/project.js';
import { applyDrumKitAction, extendSequenceBarsAction } from '../../src/state/actions/sequencer.js';
import { BUILTIN_INSTRUMENTS, createDefaultProject } from '../../src/state/schema.js';
import { useStudioStore } from '../../src/state/store.js';

describe('Final refinement pass unit checks', () => {
  beforeEach(() => {
    const fresh = createDefaultProject('Test Project');
    useStudioStore.getState().setLoadedProject(fresh);
  });

  it('maps sampler pads bijectively to MIDI pitches 36..99', () => {
    expect(padIdToMidiPitch('A1')).toBe(36);
    expect(midiPitchToPadId(36)).toBe('A1');
    expect(padIdToMidiPitch('D16')).toBe(99);
    expect(midiPitchToPadId(99)).toBe('D16');
    expect(midiPitchToPadId(35)).toBeNull();
  });

  it('exposes curated playable instruments across categories', () => {
    expect(BUILTIN_INSTRUMENTS.length).toBeGreaterThanOrEqual(10);
    const ids = new Set(BUILTIN_INSTRUMENTS.map((i) => i.id));
    expect(ids.has('piano')).toBe(true);
    expect(ids.has('epiano')).toBe(true);
    expect(ids.has('bass')).toBe(true);
    expect(ids.has('pad')).toBe(true);
    expect(ids.has('strings')).toBe(true);
    expect(ids.has('sampler')).toBe(true);
  });

  it('supports Loop, Extend, Split, Merge, Copy/Paste and Duplicate on MIDI pattern clips', () => {
    const trackId = addTrackAction('Lead', 'instrument')!;
    const s0 = useStudioStore.getState();
    const pc = Object.values(s0.project.daw.patternClips ?? {}).find((p) => p.trackId === trackId)!;
    expect(pc).toBeTruthy();
    expect(pc.durationBeats).toBe(8); // 2 bars

    // Add a note at beat 1
    useStudioStore.getState().mutateProject('Add note', (d) => {
      d.midi.clips[pc.refId]!.notes.push({
        id: 'n1',
        pitch: 60,
        startBeat: 1,
        durationBeats: 1,
        velocity: 0.8,
      });
    });

    // Loop ON expands to 2 cycles (16 beats)
    togglePatternClipLoopAction(pc.id);
    expect(useStudioStore.getState().project.daw.patternClips![pc.id]!.loop).toBe(true);
    expect(useStudioStore.getState().project.daw.patternClips![pc.id]!.durationBeats).toBe(16);

    // Extend adds 1 empty bar (+4 beats) without duplicating notes
    extendPatternClipAction(pc.id, 1);
    const afterExtend = useStudioStore.getState().project.daw.patternClips![pc.id]!;
    expect(afterExtend.durationBeats).toBe(20);
    expect(useStudioStore.getState().project.midi.clips[afterExtend.refId]!.notes).toHaveLength(1);

    // Split at beat 4 produces two independent MIDI clips
    const split = splitPatternClipAtBeatAction(pc.id, 4);
    expect(split).not.toBeNull();
    const [leftId, rightId] = split!;
    const leftClip = useStudioStore.getState().project.daw.patternClips![leftId]!;
    const rightClip = useStudioStore.getState().project.daw.patternClips![rightId]!;
    expect(leftClip.durationBeats).toBe(4);
    expect(rightClip.startBeat).toBe(4);
    expect(useStudioStore.getState().project.midi.clips[leftClip.refId]!.notes).toHaveLength(1);

    // Merge combines them back
    const mergedId = mergePatternClipsAction(leftId, rightId);
    expect(mergedId).toBe(leftId);
    expect(useStudioStore.getState().project.daw.patternClips![rightId]).toBeUndefined();

    // Duplicate & Copy/Paste
    const dupId = duplicatePatternClipAction(leftId);
    expect(dupId).toBeTruthy();
    copyPatternClip(leftId);
    const pastedId = pastePatternClipAtBeatAction(trackId, 32);
    expect(pastedId).toBeTruthy();
    expect(useStudioStore.getState().project.daw.patternClips![pastedId!]!.startBeat).toBe(32);
  });

  it('supports Drum Sequencer kits and extending sequence bars without duplicating hits', () => {
    const seqTrackId = addTrackAction('Drums', 'sequencer')!;
    const seqId = useStudioStore.getState().project.daw.tracks[seqTrackId]!.sequenceId!;

    // Set step 0 on row 0
    useStudioStore.getState().mutateProject('Set step', (d) => {
      d.sequencer.sequences[seqId]!.rows[0]!.steps[0] = 2;
    });

    expect(DRUM_KITS.map((k) => k.id)).toEqual([
      'acoustic',
      'electronic',
      'hiphop',
      'percussion',
      'empty',
    ]);

    applyDrumKitAction(seqId, 'electronic');
    const afterKit = useStudioStore.getState().project.sequencer.sequences[seqId]!;
    expect(afterKit.kitId).toBe('electronic');
    expect(afterKit.rows[0]!.name).toBe('808 Sub Kick');
    expect(afterKit.rows[0]!.steps[0]).toBe(2); // step preserved!

    extendSequenceBarsAction(seqId, 1);
    const afterExtend = useStudioStore.getState().project.sequencer.sequences[seqId]!;
    expect(afterExtend.lengthBars).toBe(2);
    expect(afterExtend.rows[0]!.steps).toHaveLength(32);
    expect(afterExtend.rows[0]!.steps[0]).toBe(2);
    expect(afterExtend.rows[0]!.steps[16]).toBe(0); // empty bar added, not duplicated
  });
});
