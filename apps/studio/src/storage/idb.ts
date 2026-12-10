import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { AppError, toAppError } from '../errors.js';
import { migrateProject } from '../state/migrations.js';
import type { Project } from '../state/schema.js';
import type { ProjectSummary } from '../state/store.js';

const DB_NAME = 'synpler';
const DB_VERSION = 1;

interface SynplerDbSchema extends DBSchema {
  projects: {
    key: string;
    value: Project;
  };
  meta: {
    key: string;
    value: string;
  };
}

let dbPromise: Promise<IDBPDatabase<SynplerDbSchema>> | null = null;

function getDb(): Promise<IDBPDatabase<SynplerDbSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<SynplerDbSchema>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('projects')) {
          db.createObjectStore('projects', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta');
        }
      },
    });
  }
  return dbPromise;
}

export async function saveProjectRecord(project: Project): Promise<void> {
  try {
    const db = await getDb();
    await db.put('projects', project);
  } catch (err) {
    throw toAppError(err, 'STORAGE_FAILED', 'Failed to save project metadata.');
  }
}

export async function loadProjectRecord(projectId: string): Promise<Project | null> {
  try {
    const db = await getDb();
    const raw = await db.get('projects', projectId);
    if (!raw) return null;
    return migrateProject(raw);
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw toAppError(err, 'STORAGE_FAILED', 'Failed to load project.');
  }
}

export async function loadAllProjectRecords(): Promise<Project[]> {
  try {
    const db = await getDb();
    const all = await db.getAll('projects');
    const out: Project[] = [];
    for (const raw of all) {
      try {
        out.push(migrateProject(raw));
      } catch (err) {
        console.error('Skipping corrupted project record', err);
      }
    }
    return out;
  } catch (err) {
    throw toAppError(err, 'STORAGE_FAILED', 'Failed to read project list.');
  }
}

export async function listProjectSummaries(): Promise<ProjectSummary[]> {
  const projects = await loadAllProjectRecords();
  return projects
    .map((p) => ({
      id: p.id,
      name: p.name,
      updatedAt: p.updatedAt,
      assetCount: Object.keys(p.assets).length,
    }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function deleteProjectRecord(projectId: string): Promise<void> {
  try {
    const db = await getDb();
    await db.delete('projects', projectId);
  } catch (err) {
    throw toAppError(err, 'STORAGE_FAILED', 'Failed to delete project.');
  }
}

export async function getLastOpenedProjectId(): Promise<string | null> {
  try {
    const db = await getDb();
    return (await db.get('meta', 'lastProjectId')) ?? null;
  } catch {
    return null;
  }
}

export async function setLastOpenedProjectId(projectId: string): Promise<void> {
  try {
    const db = await getDb();
    await db.put('meta', projectId, 'lastProjectId');
  } catch {
    // Non-fatal
  }
}

export async function clearLastOpenedProjectId(): Promise<void> {
  try {
    const db = await getDb();
    await db.delete('meta', 'lastProjectId');
  } catch {
    // Non-fatal
  }
}
