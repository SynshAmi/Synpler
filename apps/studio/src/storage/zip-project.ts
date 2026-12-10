import { nanoid } from 'nanoid';
import { AppError, toAppError } from '../errors.js';
import { migrateProject } from '../state/migrations.js';
import type { Project } from '../state/schema.js';
import { useStudioStore } from '../state/store.js';
import { packZipInWorker, unpackZipInWorker, type ZipFileEntry } from '../workers/zip-client.js';
import { flushAutosave } from './autosave.js';
import { openProjectById } from './bootstrap.js';
import { listProjectSummaries, loadProjectRecord, saveProjectRecord } from './idb.js';
import {
  deleteProjectOpfsDir,
  getAssetExtension,
  readAssetBytes,
  readPeaksBytes,
  writeAssetBytes,
  writePeaksBytes,
} from './opfs.js';

export async function exportProjectAsZip(
  projectId: string,
): Promise<{ bytes: Uint8Array; fileName: string }> {
  const store = useStudioStore.getState();
  if (store.project.id === projectId) {
    await flushAutosave();
  }

  const project =
    store.project.id === projectId
      ? store.project
      : await loadProjectRecord(projectId);
  if (!project) {
    throw new AppError('INVALID_PROJECT', 'Project could not be found for export.');
  }

  const entries: ZipFileEntry[] = [];
  const jsonBytes = new TextEncoder().encode(JSON.stringify(project, null, 2));
  entries.push({ name: 'project.json', data: jsonBytes });

  for (const asset of Object.values(project.assets)) {
    const ext = getAssetExtension(asset.file.name);
    const audioBytes = await readAssetBytes(project.id, asset.id, ext);
    // Key by asset ID so same-named imports, crops, or resamples never collide inside the ZIP
    entries.push({ name: `assets/${asset.id}.${ext}`, data: audioBytes });

    const peaks = await readPeaksBytes(project.id, asset.id);
    if (peaks) {
      entries.push({ name: `peaks/${asset.id}.bin`, data: peaks });
    }
  }

  const zipBytes = await packZipInWorker(entries);
  const safeName =
    project.name.replace(/[^a-z0-9\-_ ]+/gi, '_').trim() || 'synpler-project';
  return { bytes: zipBytes, fileName: `${safeName}.zip` };
}

export async function importProjectFromZip(zipBytes: Uint8Array): Promise<Project> {
  let entries: ZipFileEntry[];
  try {
    entries = await unpackZipInWorker(zipBytes);
  } catch (err) {
    throw toAppError(err, 'INVALID_ZIP', 'Could not read project ZIP archive.');
  }

  const fileMap = new Map<string, Uint8Array>();
  for (const e of entries) {
    fileMap.set(e.name, e.data);
  }

  const projectEntry = fileMap.get('project.json');
  if (!projectEntry) {
    throw new AppError('INVALID_PROJECT', 'ZIP archive does not contain project.json.');
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(new TextDecoder().decode(projectEntry));
  } catch (err) {
    throw toAppError(err, 'INVALID_PROJECT', 'project.json inside ZIP is not valid JSON.');
  }

  const validated = migrateProject(parsedRaw);

  // Assign a fresh project ID so importing never overwrites an existing workspace project
  const freshId = nanoid();
  const importedProject: Project = {
    ...validated,
    id: freshId,
    updatedAt: new Date().toISOString(),
  };

  try {
    for (const asset of Object.values(importedProject.assets)) {
      const ext = getAssetExtension(asset.file.name);
      const audioBytes =
        fileMap.get(`assets/${asset.id}.${ext}`) ?? fileMap.get(`assets/${asset.file.name}`);
      if (!audioBytes) {
        throw new AppError(
          'INVALID_PROJECT',
          `ZIP archive is missing audio file "assets/${asset.file.name}".`,
        );
      }
      await writeAssetBytes(freshId, asset.id, ext, audioBytes);

      const peaksBytes = fileMap.get(`peaks/${asset.id}.bin`);
      if (peaksBytes) {
        await writePeaksBytes(freshId, asset.id, peaksBytes);
      }
    }

    await saveProjectRecord(importedProject);
    useStudioStore.getState().setProjectList(await listProjectSummaries());
    await openProjectById(freshId);
    return importedProject;
  } catch (err) {
    await deleteProjectOpfsDir(freshId).catch(() => {});
    if (err instanceof AppError) throw err;
    throw toAppError(err, 'STORAGE_FAILED', 'Failed to import project into browser storage.');
  }
}
