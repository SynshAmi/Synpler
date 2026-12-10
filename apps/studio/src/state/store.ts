import { create } from 'zustand';
import type { CaptureMode, CaptureSessionState, CaptureSourceInfo } from '@synpler/shared';
import { createDefaultProject, type PadBank, type PadId, type Project } from './schema.js';
import {
  applyProjectMutation,
  beginUndoTransaction,
  cancelUndoTransaction,
  commitUndoTransaction,
  createInitialUndoState,
  stepRedo,
  stepUndo,
  type UndoState,
} from './undo.js';

export type StudioTab = 'lab' | 'sampler' | 'sequencer' | 'midi' | 'daw';
export type BottomEditorMode = 'editor' | 'mix';
export type SaveStatus = 'saved' | 'saving' | 'failed';

export interface ProjectSummary {
  id: string;
  name: string;
  updatedAt: string;
  assetCount: number;
}

export interface UiState {
  activeTab: StudioTab;
  activeScreen: 'studio' | 'projects';
  sidebarOpen: boolean;
  bottomEditorOpen: boolean;
  bottomEditorHeight: number;
  bottomEditorExpanded: boolean;
  bottomEditorMode: BottomEditorMode;
  selectedAssetId?: string;
  selectedTrackId?: string;
  selectedClipIds: string[];
  librarySearch: string;
  importError?: string;
  saveStatus: SaveStatus;
  saveError?: string;
  transportPlaying: boolean;
  transportBeat: number;
  metronomeEnabled: boolean;
  loopEnabled: boolean;
  hasActiveProject: boolean;
  extConnected: boolean;
  mlOnline: boolean;
  storageUsedBytes?: number;
  storageQuotaBytes?: number;
  storagePersisted?: boolean;
  previewAssetId?: string;
  labPositionSec: number;
  labLoopSelection: boolean;
  labRegionByAsset: Record<string, { startSec: number; endSec: number }>;
  captureSessionState: CaptureSessionState;
  captureSourceTitle?: string;
  captureSourceUrl?: string;
  captureElapsedSec: number;
  captureLevelDb: number;
  captureSilentWarning: boolean;
  captureNeedsGesture?: { mode: CaptureMode; source: CaptureSourceInfo };
  captureNotice?: string;
  pendingCaptureRecoveries: Array<{
    sessionId: string;
    durationSec: number;
    startedAt: string;
    title: string;
  }>;
  samplerSelectedPadId: PadId;
  samplerActiveBank: PadBank;
  samplerRecording: boolean;
  samplerCountInText?: string;
  sequencerCurrentStep: number | null;
}

export interface StudioStore {
  project: Project;
  undoState: UndoState;
  projectList: ProjectSummary[];
  ui: UiState;

  mutateProject: (label: string, recipe: (draft: Project) => void) => boolean;
  mutateProjectSilent: (recipe: (draft: Project) => void) => void;
  setLoadedProject: (project: Project) => void;
  setProjectList: (list: ProjectSummary[]) => void;
  beginTransaction: (label: string) => void;
  commitTransaction: () => void;
  cancelTransaction: () => void;
  undo: () => boolean;
  redo: () => boolean;
  setUi: (patch: Partial<UiState>) => void;
}

type AutosaveTrigger = (project: Project) => void;
let autosaveTrigger: AutosaveTrigger | null = null;
let tabSwitchStopHandler: (() => void) | null = null;

export function registerAutosaveTrigger(fn: AutosaveTrigger): void {
  autosaveTrigger = fn;
}

export function registerTabSwitchStopHandler(fn: (() => void) | null): void {
  tabSwitchStopHandler = fn;
}

export const useStudioStore = create<StudioStore>((set, get) => ({
  project: createDefaultProject('Untitled Project'),
  undoState: createInitialUndoState(),
  projectList: [],
  ui: {
    activeTab: 'daw',
    activeScreen: 'studio',
    sidebarOpen: false,
    bottomEditorOpen: false,
    bottomEditorHeight: 340,
    bottomEditorExpanded: false,
    bottomEditorMode: 'editor',
    selectedTrackId: undefined,
    selectedClipIds: [],
    librarySearch: '',
    saveStatus: 'saved',
    transportPlaying: false,
    transportBeat: 0,
    metronomeEnabled: false,
    loopEnabled: true,
    hasActiveProject: true,
    extConnected: false,
    mlOnline: false,
    labPositionSec: 0,
    labLoopSelection: false,
    labRegionByAsset: {},
    captureSessionState: 'idle',
    captureElapsedSec: 0,
    captureLevelDb: -120,
    captureSilentWarning: false,
    pendingCaptureRecoveries: [],
    samplerSelectedPadId: 'A1',
    samplerActiveBank: 'A',
    samplerRecording: false,
    sequencerCurrentStep: null,
  },

  mutateProject: (label, recipe) => {
    const state = get();
    const res = applyProjectMutation(state.project, state.undoState, label, (draft) => {
      recipe(draft);
      draft.updatedAt = new Date().toISOString();
    });
    if (!res.changed) return false;
    set({ project: res.project, undoState: res.undo });
    autosaveTrigger?.(res.project);
    return true;
  },

  mutateProjectSilent: (recipe) => {
    const state = get();
    const res = applyProjectMutation(state.project, createInitialUndoState(), 'internal', recipe);
    if (!res.changed) return;
    set({ project: res.project });
    autosaveTrigger?.(res.project);
  },

  setLoadedProject: (project) => {
    tabSwitchStopHandler?.();
    set((s) => ({
      project,
      undoState: createInitialUndoState(),
      ui: {
        ...s.ui,
        activeTab: 'daw',
        hasActiveProject: true,
        bottomEditorOpen: false,
        bottomEditorExpanded: false,
        bottomEditorMode: 'editor',
        selectedAssetId: Object.keys(project.assets)[0],
        selectedTrackId: project.daw.trackOrder[0],
        selectedClipIds: [],
        importError: undefined,
        transportPlaying: false,
        transportBeat: 0,
        sequencerCurrentStep: null,
        saveStatus: 'saved',
        saveError: undefined,
      },
    }));
  },

  setProjectList: (projectList) => set({ projectList }),

  beginTransaction: (label) => {
    set((s) => ({ undoState: beginUndoTransaction(s.undoState, label) }));
  },

  commitTransaction: () => {
    const state = get();
    const nextUndo = commitUndoTransaction(state.undoState);
    set({ undoState: nextUndo });
    autosaveTrigger?.(state.project);
  },

  cancelTransaction: () => {
    const state = get();
    const res = cancelUndoTransaction(state.project, state.undoState);
    set({ project: res.project, undoState: res.undo });
  },

  undo: () => {
    const state = get();
    const res = stepUndo(state.project, state.undoState);
    if (!res.didUndo) return false;
    set({ project: res.project, undoState: res.undo });
    autosaveTrigger?.(res.project);
    return true;
  },

  redo: () => {
    const state = get();
    const res = stepRedo(state.project, state.undoState);
    if (!res.didRedo) return false;
    set({ project: res.project, undoState: res.undo });
    autosaveTrigger?.(res.project);
    return true;
  },

  setUi: (patch) => {
    const prev = get().ui;
    const leavingTab = patch.activeTab !== undefined && patch.activeTab !== prev.activeTab;
    const openingProjects =
      patch.activeScreen !== undefined &&
      patch.activeScreen === 'projects' &&
      prev.activeScreen !== 'projects';
    if (leavingTab || openingProjects) {
      tabSwitchStopHandler?.();
    }
    set((s) => ({ ui: { ...s.ui, ...patch } }));
  },
}));
