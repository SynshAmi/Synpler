import { listProjectSummaries, saveProjectRecord, setLastOpenedProjectId } from './idb.js';
import type { Project } from '../state/schema.js';
import { registerAutosaveTrigger, useStudioStore } from '../state/store.js';

const DEBOUNCE_MS = 1000;

let timer: ReturnType<typeof setTimeout> | null = null;
let pendingProject: Project | null = null;
let writeChain: Promise<void> = Promise.resolve();
let initialized = false;

async function persistNow(project: Project): Promise<void> {
  useStudioStore.getState().setUi({ saveStatus: 'saving', saveError: undefined });
  try {
    await saveProjectRecord(project);
    await setLastOpenedProjectId(project.id);
    const list = await listProjectSummaries();
    useStudioStore.getState().setProjectList(list);
    useStudioStore.getState().setUi({ saveStatus: 'saved', saveError: undefined });
  } catch (err) {
    console.error('Autosave failed:', err);
    useStudioStore.getState().setUi({
      saveStatus: 'failed',
      saveError: err instanceof Error ? err.message : String(err),
    });
  }
}

export function enqueueSave(project: Project): Promise<void> {
  const prevPending = pendingProject;
  pendingProject = null;
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (prevPending && prevPending.id !== project.id) {
    writeChain = writeChain.then(() => persistNow(prevPending));
  }
  writeChain = writeChain.then(() => persistNow(project));
  return writeChain;
}

export function scheduleAutosave(project: Project): void {
  pendingProject = project;
  useStudioStore.getState().setUi({ saveStatus: 'saving', saveError: undefined });
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    const toSave = pendingProject;
    pendingProject = null;
    timer = null;
    if (toSave) {
      writeChain = writeChain.then(() => persistNow(toSave));
    }
  }, DEBOUNCE_MS);
}

export function flushAutosave(): Promise<void> {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  const toSave = pendingProject;
  pendingProject = null;
  if (toSave) {
    writeChain = writeChain.then(() => persistNow(toSave));
  }
  return writeChain;
}

export function retryAutosave(): Promise<void> {
  return enqueueSave(useStudioStore.getState().project);
}

export function initAutosave(): void {
  if (initialized) return;
  initialized = true;
  registerAutosaveTrigger(scheduleAutosave);

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        void flushAutosave();
      }
    });
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', () => {
      void flushAutosave();
    });
  }
}
