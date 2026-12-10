import { nanoid } from 'nanoid';
import type { MidiClip, PatternClip, Sequence } from '../schema.js';
import { useStudioStore } from '../store.js';

let copiedPatternClipId: string | null = null;

export function getCopiedPatternClipId(): string | null {
  return copiedPatternClipId;
}

export function copyPatternClip(patternClipId: string): void {
  copiedPatternClipId = patternClipId;
}

function getPatternBaseBeats(
  project: { midi: { clips: Record<string, MidiClip> }; sequencer: { sequences: Record<string, Sequence> } },
  pc: Pick<PatternClip, 'kind' | 'refId'>,
): number {
  if (pc.kind === 'midi') {
    const mc = project.midi.clips[pc.refId];
    return Math.max(4, (mc?.lengthBars ?? 1) * 4);
  }
  const seq = project.sequencer.sequences[pc.refId];
  return Math.max(4, (seq?.lengthBars ?? 1) * 4);
}

export function movePatternClipAction(patternClipId: string, startBeat: number): void {
  const safe = Math.max(0, Math.round(startBeat * 1000) / 1000);
  useStudioStore.getState().mutateProject('Move pattern clip', (draft) => {
    const pc = draft.daw.patternClips?.[patternClipId];
    if (pc) pc.startBeat = safe;
  });
}

export function resizePatternClipAction(patternClipId: string, durationBeats: number): void {
  const safe = Math.max(0.25, Math.round(durationBeats * 1000) / 1000);
  useStudioStore.getState().mutateProject('Resize pattern clip', (draft) => {
    const pc = draft.daw.patternClips?.[patternClipId];
    if (pc) pc.durationBeats = safe;
  });
}

export function togglePatternClipLoopAction(patternClipId: string): void {
  useStudioStore.getState().mutateProject('Toggle pattern loop', (draft) => {
    const pc = draft.daw.patternClips?.[patternClipId];
    if (!pc) return;
    pc.loop = !pc.loop;
    const baseBeats = getPatternBaseBeats(draft, pc);
    if (pc.loop && pc.durationBeats <= baseBeats + 0.01) {
      pc.durationBeats = baseBeats * 2;
    }
  });
}

export function extendPatternClipAction(patternClipId: string, addBars = 1): void {
  const safeAdd = Math.max(1, Math.round(addBars));
  useStudioStore.getState().mutateProject('Extend pattern duration', (draft) => {
    const pc = draft.daw.patternClips?.[patternClipId];
    if (!pc) return;
    if (pc.kind === 'midi') {
      const mc = draft.midi.clips[pc.refId];
      if (mc) {
        const nextBars = Math.min(64, mc.lengthBars + safeAdd);
        const deltaBars = nextBars - mc.lengthBars;
        mc.lengthBars = nextBars;
        pc.durationBeats += deltaBars * 4;
      }
    } else {
      const seq = draft.sequencer.sequences[pc.refId];
      if (seq) {
        const curBars = seq.lengthBars ?? 1;
        const nextBars = Math.min(16, curBars + safeAdd);
        const deltaBars = nextBars - curBars;
        seq.lengthBars = nextBars;
        const targetSteps = nextBars * 16;
        for (const row of seq.rows) {
          while (row.steps.length < targetSteps) {
            row.steps.push(0);
          }
        }
        pc.durationBeats += deltaBars * 4;
      }
    }
  });
}

export function duplicatePatternClipAction(patternClipId: string): string | null {
  let newId: string | null = null;
  useStudioStore.getState().mutateProject('Duplicate pattern clip', (draft) => {
    const orig = draft.daw.patternClips?.[patternClipId];
    if (!orig) return;
    if (!draft.daw.patternClips) draft.daw.patternClips = {};
    newId = nanoid();
    draft.daw.patternClips[newId] = {
      ...orig,
      id: newId,
      startBeat: Math.round((orig.startBeat + orig.durationBeats) * 1000) / 1000,
    };
  });
  return newId;
}

export function pastePatternClipAtBeatAction(trackId: string, startBeat: number): string | null {
  if (!copiedPatternClipId) return null;
  let newId: string | null = null;
  useStudioStore.getState().mutateProject('Paste pattern clip', (draft) => {
    const src = draft.daw.patternClips?.[copiedPatternClipId!];
    if (!src) return;
    if (!draft.daw.patternClips) draft.daw.patternClips = {};
    newId = nanoid();
    draft.daw.patternClips[newId] = {
      ...src,
      id: newId,
      trackId,
      startBeat: Math.max(0, Math.round(startBeat * 1000) / 1000),
    };
  });
  return newId;
}

export function deletePatternClipAction(patternClipId: string): void {
  useStudioStore.getState().mutateProject('Delete pattern clip', (draft) => {
    if (draft.daw.patternClips) {
      delete draft.daw.patternClips[patternClipId];
    }
  });
}

export function splitPatternClipAtBeatAction(
  patternClipId: string,
  splitBeat: number,
): [string, string] | null {
  let result: [string, string] | null = null;
  useStudioStore.getState().mutateProject('Split pattern clip', (draft) => {
    const pc = draft.daw.patternClips?.[patternClipId];
    if (!pc || !draft.daw.patternClips) return;
    const localSplit = splitBeat - pc.startBeat;
    if (localSplit <= 0.125 || localSplit >= pc.durationBeats - 0.125) return;

    const leftDur = Math.round(localSplit * 1000) / 1000;
    const rightDur = Math.round((pc.durationBeats - leftDur) * 1000) / 1000;
    const baseBeats = getPatternBaseBeats(draft, pc);

    if (pc.kind === 'midi') {
      const srcMc = draft.midi.clips[pc.refId];
      if (!srcMc) return;
      const leftRefId = nanoid();
      const rightRefId = nanoid();

      const expandNotes = (fromLocal: number, untilLocal: number) => {
        const span = untilLocal - fromLocal;
        const out = [];
        const totalCycles = pc.loop ? Math.ceil(untilLocal / baseBeats) : 1;
        for (let c = 0; c < totalCycles; c++) {
          const cycleStart = c * baseBeats;
          for (const n of srcMc.notes) {
            const absLocal = cycleStart + n.startBeat;
            if (absLocal >= fromLocal - 1e-6 && absLocal < untilLocal - 1e-6) {
              out.push({
                ...n,
                id: nanoid(),
                startBeat: Math.max(0, Math.round((absLocal - fromLocal) * 10000) / 10000),
                durationBeats: Math.min(n.durationBeats, Math.max(0.0625, span - (absLocal - fromLocal))),
              });
            }
          }
        }
        return out;
      };

      draft.midi.clips[leftRefId] = {
        ...srcMc,
        id: leftRefId,
        name: `${srcMc.name} (A)`,
        lengthBars: Math.max(1, Math.ceil(leftDur / 4)),
        notes: expandNotes(0, leftDur),
      };
      draft.midi.clips[rightRefId] = {
        ...srcMc,
        id: rightRefId,
        name: `${srcMc.name} (B)`,
        lengthBars: Math.max(1, Math.ceil(rightDur / 4)),
        notes: expandNotes(leftDur, pc.durationBeats),
      };

      const rightClipId = nanoid();
      pc.refId = leftRefId;
      pc.durationBeats = leftDur;
      pc.loop = false;

      draft.daw.patternClips[rightClipId] = {
        id: rightClipId,
        trackId: pc.trackId,
        kind: 'midi',
        refId: rightRefId,
        startBeat: Math.round((pc.startBeat + leftDur) * 1000) / 1000,
        durationBeats: rightDur,
        loop: false,
        gainDb: pc.gainDb,
      };
      result = [pc.id, rightClipId];
      return;
    }

    // Sequence split into two independent Sequence objects
    const srcSeq = draft.sequencer.sequences[pc.refId];
    if (!srcSeq) return;
    const leftRefId = nanoid();
    const rightRefId = nanoid();
    const leftBars = Math.max(1, Math.ceil(leftDur / 4));
    const rightBars = Math.max(1, Math.ceil(rightDur / 4));
    const totalSrcSteps = Math.max(16, (srcSeq.lengthBars ?? 1) * 16);
    const splitStep = Math.max(1, Math.round(leftDur * 4));

    const sliceSteps = (fromStep: number, barCount: number): ((rowIdx: number) => (0 | 1 | 2)[]) => {
      const targetSteps = barCount * 16;
      return (rowIdx: number) => {
        const row = srcSeq.rows[rowIdx]!;
        const out: (0 | 1 | 2)[] = [];
        for (let s = 0; s < targetSteps; s++) {
          const absStep = fromStep + s;
          if (!pc.loop && absStep >= totalSrcSteps) {
            out.push(0);
          } else {
            out.push(row.steps[absStep % totalSrcSteps] ?? 0);
          }
        }
        return out;
      };
    };

    const leftSlicer = sliceSteps(0, leftBars);
    const rightSlicer = sliceSteps(splitStep, rightBars);

    draft.sequencer.sequences[leftRefId] = {
      ...srcSeq,
      id: leftRefId,
      name: `${srcSeq.name} (A)`,
      lengthBars: leftBars,
      rows: srcSeq.rows.map((r, i) => ({
        ...r,
        id: nanoid(),
        source: { ...r.source },
        steps: leftSlicer(i),
      })),
    };
    draft.sequencer.sequences[rightRefId] = {
      ...srcSeq,
      id: rightRefId,
      name: `${srcSeq.name} (B)`,
      lengthBars: rightBars,
      rows: srcSeq.rows.map((r, i) => ({
        ...r,
        id: nanoid(),
        source: { ...r.source },
        steps: rightSlicer(i),
      })),
    };

    const rightClipId = nanoid();
    pc.refId = leftRefId;
    pc.durationBeats = leftDur;
    pc.loop = false;

    draft.daw.patternClips[rightClipId] = {
      id: rightClipId,
      trackId: pc.trackId,
      kind: 'sequence',
      refId: rightRefId,
      startBeat: Math.round((pc.startBeat + leftDur) * 1000) / 1000,
      durationBeats: rightDur,
      loop: false,
      gainDb: pc.gainDb,
    };
    result = [pc.id, rightClipId];
  });
  return result;
}

export function mergePatternClipsAction(firstClipId: string, secondClipId: string): string | null {
  let mergedId: string | null = null;
  useStudioStore.getState().mutateProject('Merge pattern clips', (draft) => {
    const map = draft.daw.patternClips;
    if (!map) return;
    const a = map[firstClipId];
    const b = map[secondClipId];
    if (!a || !b || a.id === b.id || a.kind !== b.kind || a.trackId !== b.trackId) return;

    const [first, second] = a.startBeat <= b.startBeat ? [a, b] : [b, a];
    const totalDur = Math.max(
      first.durationBeats,
      second.startBeat + second.durationBeats - first.startBeat,
    );
    const mergedBars = Math.max(1, Math.min(64, Math.ceil(totalDur / 4)));

    if (first.kind === 'midi') {
      const mc1 = draft.midi.clips[first.refId];
      const mc2 = draft.midi.clips[second.refId];
      if (!mc1 || !mc2) return;
      const newRefId = nanoid();
      const offsetB = second.startBeat - first.startBeat;
      const notes = [
        ...mc1.notes
          .filter((n) => n.startBeat < first.durationBeats)
          .map((n) => ({ ...n, id: nanoid() })),
        ...mc2.notes
          .filter((n) => n.startBeat < second.durationBeats)
          .map((n) => ({
            ...n,
            id: nanoid(),
            startBeat: Math.round((n.startBeat + offsetB) * 10000) / 10000,
          })),
      ];
      draft.midi.clips[newRefId] = {
        ...mc1,
        id: newRefId,
        name: `${mc1.name} Merged`,
        lengthBars: mergedBars,
        notes,
      };
      first.refId = newRefId;
      first.durationBeats = Math.round(totalDur * 1000) / 1000;
      first.loop = false;
      delete map[second.id];
      mergedId = first.id;
      return;
    }

    const seq1 = draft.sequencer.sequences[first.refId];
    const seq2 = draft.sequencer.sequences[second.refId];
    if (!seq1 || !seq2) return;
    const newRefId = nanoid();
    const targetSteps = mergedBars * 16;
    const offsetSteps = Math.max(0, Math.round((second.startBeat - first.startBeat) * 4));
    const rows = seq1.rows.map((r1, idx) => {
      const steps: (0 | 1 | 2)[] = Array(targetSteps).fill(0) as (0 | 1 | 2)[];
      const firstStepLimit = Math.min(targetSteps, Math.round(first.durationBeats * 4));
      for (let s = 0; s < firstStepLimit; s++) {
        steps[s] = r1.steps[s % r1.steps.length] ?? 0;
      }
      const r2 = seq2.rows[idx];
      if (r2) {
        const secondStepLimit = Math.round(second.durationBeats * 4);
        for (let s = 0; s < secondStepLimit; s++) {
          const dest = offsetSteps + s;
          if (dest < targetSteps) {
            const v = r2.steps[s % r2.steps.length] ?? 0;
            if (v > 0) steps[dest] = v;
          }
        }
      }
      return { ...r1, id: nanoid(), source: { ...r1.source }, steps };
    });

    draft.sequencer.sequences[newRefId] = {
      ...seq1,
      id: newRefId,
      name: `${seq1.name} Merged`,
      lengthBars: mergedBars,
      rows,
    };
    first.refId = newRefId;
    first.durationBeats = Math.round(totalDur * 1000) / 1000;
    first.loop = false;
    delete map[second.id];
    mergedId = first.id;
  });
  return mergedId;
}
