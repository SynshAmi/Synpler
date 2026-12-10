import { nanoid } from 'nanoid';
import { createDefaultProject, type Project } from '../state/schema.js';
import { useStudioStore } from '../state/store.js';
import { enqueueSave, flushAutosave, initAutosave } from './autosave.js';
import { runStartupGc } from './gc.js';
import {
  clearLastOpenedProjectId,
  deleteProjectRecord,
  getLastOpenedProjectId,
  listProjectSummaries,
  loadAllProjectRecords,
  loadProjectRecord,
  setLastOpenedProjectId,
} from './idb.js';
import { copyProjectOpfsAssets, deleteProjectOpfsDir } from './opfs.js';
import { getStorageQuotaInfo, requestPersistentStorage } from './quota.js';

export async function refreshQuotaInfo(): Promise<void> {
  const info = await getStorageQuotaInfo();
  useStudioStore.getState().setUi({
    storageUsedBytes: info.usedBytes,
    storageQuotaBytes: info.quotaBytes,
    storagePersisted: info.persisted,
  });
}

export async function bootstrapStudio(): Promise<void> {
  initAutosave();

  const allProjects = await loadAllProjectRecords();
  const lastId = await getLastOpenedProjectId();

  let activeProject: Project | null = null;
  if (lastId) {
    activeProject = allProjects.find((p) => p.id === lastId) ?? null;
  }
  if (!activeProject && allProjects.length > 0) {
    activeProject = [...allProjects].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]!;
  }
  if (!activeProject) {
    activeProject = createDefaultProject('Untitled Project');
    await requestPersistentStorage();
    await enqueueSave(activeProject);
  } else {
    await setLastOpenedProjectId(activeProject.id);
  }

  // Startup GC after projects are loaded and undo history is empty
  const refreshedAll = await loadAllProjectRecords();
  await runStartupGc(refreshedAll);

  useStudioStore.getState().setLoadedProject(activeProject);
  useStudioStore.getState().setProjectList(await listProjectSummaries());
  await refreshQuotaInfo();
}

export async function createNewProject(name = 'Untitled Project'): Promise<void> {
  await flushAutosave();
  const project = createDefaultProject(name);
  await requestPersistentStorage();
  await enqueueSave(project);
  useStudioStore.getState().setLoadedProject(project);
  useStudioStore.getState().setUi({ activeScreen: 'studio' });
  await refreshQuotaInfo();
}

export async function openProjectById(projectId: string): Promise<void> {
  await flushAutosave();
  const loaded = await loadProjectRecord(projectId);
  if (!loaded) return;
  await setLastOpenedProjectId(loaded.id);
  useStudioStore.getState().setLoadedProject(loaded);
  useStudioStore.getState().setUi({ activeScreen: 'studio' });
}

export async function deleteProjectById(projectId: string): Promise<void> {
  const currentId = useStudioStore.getState().project.id;
  await deleteProjectRecord(projectId);
  await deleteProjectOpfsDir(projectId);
  const summaries = await listProjectSummaries();

  if (currentId === projectId) {
    await clearLastOpenedProjectId();
    useStudioStore.getState().setUi({
      hasActiveProject: false,
      activeScreen: 'projects',
      transportPlaying: false,
    });
  }
  useStudioStore.getState().setProjectList(summaries);
  await refreshQuotaInfo();
}

export async function saveCurrentProjectNow(): Promise<void> {
  const project = useStudioStore.getState().project;
  await enqueueSave(project);
  await refreshQuotaInfo();
}

export async function saveProjectAs(newName: string): Promise<Project> {
  await flushAutosave();
  const source = useStudioStore.getState().project;
  const now = new Date().toISOString();
  const trimmed = newName.trim() || `${source.name} (Copy)`;
  const copy: Project = {
    ...structuredClone(source),
    id: nanoid(),
    name: trimmed,
    createdAt: now,
    updatedAt: now,
  };
  await copyProjectOpfsAssets(source.id, copy.id, copy.assets);
  await requestPersistentStorage();
  await enqueueSave(copy);
  useStudioStore.getState().setLoadedProject(copy);
  useStudioStore.getState().setUi({ activeScreen: 'studio' });
  await refreshQuotaInfo();
  return copy;
}
