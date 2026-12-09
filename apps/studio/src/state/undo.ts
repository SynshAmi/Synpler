import { applyPatches, enablePatches, produceWithPatches, type Patch } from 'immer';
import type { Project } from './schema.js';

enablePatches();

export const MAX_UNDO_STEPS = 200;

export interface UndoEntry {
  label: string;
  patches: Patch[];
  inversePatches: Patch[];
}

export interface Transaction {
  label: string;
  patches: Patch[];
  inversePatches: Patch[];
}

export interface UndoState {
  undoStack: UndoEntry[];
  redoStack: UndoEntry[];
  transaction: Transaction | null;
}

export function createInitialUndoState(): UndoState {
  return {
    undoStack: [],
    redoStack: [],
    transaction: null,
  };
}

export function applyProjectMutation(
  project: Project,
  undo: UndoState,
  label: string,
  recipe: (draft: Project) => void,
): { project: Project; undo: UndoState; changed: boolean } {
  const [next, patches, inversePatches] = produceWithPatches(project, recipe);
  if (patches.length === 0) {
    return { project, undo, changed: false };
  }

  if (undo.transaction) {
    return {
      project: next,
      undo: {
        ...undo,
        transaction: {
          label: undo.transaction.label,
          patches: [...undo.transaction.patches, ...patches],
          inversePatches: [...inversePatches, ...undo.transaction.inversePatches],
        },
      },
      changed: true,
    };
  }

  const nextStack = [...undo.undoStack, { label, patches, inversePatches }];
  if (nextStack.length > MAX_UNDO_STEPS) {
    nextStack.splice(0, nextStack.length - MAX_UNDO_STEPS);
  }
  return {
    project: next,
    undo: {
      undoStack: nextStack,
      redoStack: [],
      transaction: null,
    },
    changed: true,
  };
}

export function beginUndoTransaction(undo: UndoState, label: string): UndoState {
  if (undo.transaction) {
    return undo;
  }
  return {
    ...undo,
    transaction: { label, patches: [], inversePatches: [] },
  };
}

export function commitUndoTransaction(undo: UndoState): UndoState {
  const tx = undo.transaction;
  if (!tx) return undo;
  if (tx.patches.length === 0) {
    return { ...undo, transaction: null };
  }
  const nextStack = [...undo.undoStack, { label: tx.label, patches: tx.patches, inversePatches: tx.inversePatches }];
  if (nextStack.length > MAX_UNDO_STEPS) {
    nextStack.splice(0, nextStack.length - MAX_UNDO_STEPS);
  }
  return {
    undoStack: nextStack,
    redoStack: [],
    transaction: null,
  };
}

export function cancelUndoTransaction(project: Project, undo: UndoState): { project: Project; undo: UndoState } {
  const tx = undo.transaction;
  if (!tx) return { project, undo };
  const restored = tx.inversePatches.length > 0 ? applyPatches(project, tx.inversePatches) : project;
  return {
    project: restored,
    undo: { ...undo, transaction: null },
  };
}

export function stepUndo(
  project: Project,
  undo: UndoState,
): { project: Project; undo: UndoState; didUndo: boolean } {
  if (undo.transaction || undo.undoStack.length === 0) {
    return { project, undo, didUndo: false };
  }
  const entry = undo.undoStack[undo.undoStack.length - 1]!;
  const prev = applyPatches(project, entry.inversePatches);
  return {
    project: prev,
    undo: {
      undoStack: undo.undoStack.slice(0, -1),
      redoStack: [...undo.redoStack, entry],
      transaction: null,
    },
    didUndo: true,
  };
}

export function stepRedo(
  project: Project,
  undo: UndoState,
): { project: Project; undo: UndoState; didRedo: boolean } {
  if (undo.transaction || undo.redoStack.length === 0) {
    return { project, undo, didRedo: false };
  }
  const entry = undo.redoStack[undo.redoStack.length - 1]!;
  const next = applyPatches(project, entry.patches);
  const nextStack = [...undo.undoStack, entry];
  if (nextStack.length > MAX_UNDO_STEPS) {
    nextStack.splice(0, nextStack.length - MAX_UNDO_STEPS);
  }
  return {
    project: next,
    undo: {
      undoStack: nextStack,
      redoStack: undo.redoStack.slice(0, -1),
      transaction: null,
    },
    didRedo: true,
  };
}
