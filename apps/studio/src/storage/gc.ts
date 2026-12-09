import type { Project } from '../state/schema.js';
import { getAssetExtension, listOpfsDirEntries, removeOpfsEntry } from './opfs.js';

/**
 * Startup garbage collector (02-ARCHITECTURE.md §5.3).
 * Never deletes any file referenced by an existing project and leaves /capture-tmp untouched.
 */
export async function runStartupGc(projects: readonly Project[]): Promise<void> {
  const byId = new Map(projects.map((p) => [p.id, p]));
  let projectDirs: Array<{ name: string; kind: 'file' | 'directory' }>;
  try {
    projectDirs = await listOpfsDirEntries(['projects']);
  } catch {
    return;
  }

  for (const entry of projectDirs) {
    if (entry.kind !== 'directory') continue;
    const project = byId.get(entry.name);
    if (!project) {
      await removeOpfsEntry(['projects'], entry.name, true);
      continue;
    }

    const expectedAssetFiles = new Set<string>();
    const expectedPeakFiles = new Set<string>();
    for (const asset of Object.values(project.assets)) {
      const ext = getAssetExtension(asset.file.name);
      expectedAssetFiles.add(`${asset.id}.${ext}`);
      expectedPeakFiles.add(`${asset.id}.bin`);
    }

    const assetEntries = await listOpfsDirEntries(['projects', project.id, 'assets']);
    for (const f of assetEntries) {
      if (f.kind === 'file' && !expectedAssetFiles.has(f.name)) {
        await removeOpfsEntry(['projects', project.id, 'assets'], f.name);
      }
    }

    const peakEntries = await listOpfsDirEntries(['projects', project.id, 'peaks']);
    for (const f of peakEntries) {
      if (f.kind === 'file' && !expectedPeakFiles.has(f.name)) {
        await removeOpfsEntry(['projects', project.id, 'peaks'], f.name);
      }
    }
  }
}
