import { createDefaultProject, type Project } from '../state/schema.js';
import { useStudioStore } from '../state/store.js';
import { enqueueSave, flushAutosave, initAutosave } from './autosave.js';
import { runStartupGc } from './gc.js';
import {
  deleteProjectRecord,
  getLastOpenedProjectId,
  listProjectSummaries,
  loadAllProjectRecords,
  loadProjectRecord,
  setLastOpenedProjectId,
} from './idb.js';
import { deleteProjectOpfsDir } from './opfs.js';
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
    if (summaries.length > 0) {
      await openProjectById(summaries[0]!.id);
    } else {
      await createNewProject('Untitled Project');
      return;
    }
  }
  useStudioStore.getState().setProjectList(summaries);
  await refreshQuotaInfo();
}
