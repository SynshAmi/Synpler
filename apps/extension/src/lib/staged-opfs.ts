import {
  STAGED_CAPTURE_DIR,
  STAGED_CAPTURE_STORAGE_KEY,
  STUDIO_HANDOFF_STORAGE_KEY,
  STUDIO_IDB_NAME,
  STUDIO_IDB_VERSION,
  type StagedCaptureResult,
  type StudioHandoffRequest,
  type StudioProjectSummaryLite,
} from '@synpler/shared';

async function getStagedDir(create = false): Promise<FileSystemDirectoryHandle | null> {
  if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return null;
  try {
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle(STAGED_CAPTURE_DIR, { create });
  } catch {
    return null;
  }
}

export async function readStagedCaptureWav(captureId: string): Promise<Uint8Array | null> {
  const dir = await getStagedDir(false);
  if (!dir) return null;
  try {
    const fh = await dir.getFileHandle(`${captureId}.wav`, { create: false });
    const file = await fh.getFile();
    return new Uint8Array(await file.arrayBuffer());
  } catch {
    return null;
  }
}

export async function writeStagedCaptureWav(captureId: string, bytes: Uint8Array): Promise<void> {
  const dir = await getStagedDir(true);
  if (!dir) throw new Error('OPFS storage unavailable.');
  const fh = await dir.getFileHandle(`${captureId}.wav`, { create: true });
  const writable = await fh.createWritable();
  await writable.write(bytes as unknown as BufferSource);
  await writable.close();
}

export async function deleteStagedCaptureWav(captureId: string): Promise<void> {
  const dir = await getStagedDir(false);
  if (!dir) return;
  try {
    await dir.removeEntry(`${captureId}.wav`);
  } catch {
    // Ignore missing entry
  }
}

export async function getStagedCaptureMeta(): Promise<StagedCaptureResult | null> {
  try {
    const res = await chrome.storage.local.get(STAGED_CAPTURE_STORAGE_KEY);
    return (res[STAGED_CAPTURE_STORAGE_KEY] as StagedCaptureResult | undefined) ?? null;
  } catch {
    return null;
  }
}

export async function setStagedCaptureMeta(result: StagedCaptureResult | null): Promise<void> {
  try {
    if (result) {
      await chrome.storage.local.set({ [STAGED_CAPTURE_STORAGE_KEY]: result });
    } else {
      await chrome.storage.local.remove(STAGED_CAPTURE_STORAGE_KEY);
    }
  } catch {
    // Ignore
  }
}

export async function savePendingStudioHandoff(req: StudioHandoffRequest): Promise<void> {
  await chrome.storage.local.set({ [STUDIO_HANDOFF_STORAGE_KEY]: req });
}

export async function listExistingStudioProjects(): Promise<StudioProjectSummaryLite[]> {
  if (typeof indexedDB === 'undefined') return [];
  try {
    if (typeof indexedDB.databases === 'function') {
      const dbs = await indexedDB.databases();
      if (!dbs.some((d) => d.name === STUDIO_IDB_NAME)) {
        return [];
      }
    }
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(STUDIO_IDB_NAME, STUDIO_IDB_VERSION);
      req.onupgradeneeded = () => {
        const database = req.result;
        if (!database.objectStoreNames.contains('projects')) {
          database.createObjectStore('projects', { keyPath: 'id' });
        }
        if (!database.objectStoreNames.contains('meta')) {
          database.createObjectStore('meta');
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('Failed to open projects DB'));
    });

    try {
      if (!db.objectStoreNames.contains('projects')) return [];
      const records = await new Promise<
        Array<{
          id: string;
          name?: string;
          updatedAt?: string;
          assets?: Record<string, unknown>;
        }>
      >((resolve, reject) => {
        const tx = db.transaction('projects', 'readonly');
        const store = tx.objectStore('projects');
        const getAll = store.getAll();
        getAll.onsuccess = () => resolve(getAll.result ?? []);
        getAll.onerror = () => reject(getAll.error ?? new Error('Failed reading projects'));
      });
      return records
        .filter((p) => p && typeof p.id === 'string')
        .map((p) => ({
          id: p.id,
          name: p.name || 'Untitled Project',
          updatedAt: p.updatedAt || '',
          assetCount: p.assets ? Object.keys(p.assets).length : 0,
        }))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}
