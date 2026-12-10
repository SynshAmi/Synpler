import {
  STAGED_CAPTURE_DIR,
  STAGED_CAPTURE_STORAGE_KEY,
  STUDIO_HANDOFF_STORAGE_KEY,
  type StagedCaptureResult,
  type StudioHandoffRequest,
} from '@synpler/shared';

interface ChromeStorageLike {
  local?: {
    get: (keys: string | string[]) => Promise<Record<string, unknown>>;
    set: (items: Record<string, unknown>) => Promise<void>;
    remove: (keys: string | string[]) => Promise<void>;
  };
}

function getChromeStorage(): ChromeStorageLike | undefined {
  return (globalThis as unknown as { chrome?: { storage?: ChromeStorageLike } }).chrome?.storage;
}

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
  if (!dir) throw new Error('Browser storage (OPFS) unavailable.');
  const fh = await dir.getFileHandle(`${captureId}.wav`, { create: true });
  const writable = await fh.createWritable();
  await writable.write(bytes as unknown as BufferSource);
  await writable.close();
}

export async function readStagedCaptureMeta(): Promise<StagedCaptureResult | null> {
  const cs = getChromeStorage()?.local;
  if (cs) {
    try {
      const res = await cs.get(STAGED_CAPTURE_STORAGE_KEY);
      if (res[STAGED_CAPTURE_STORAGE_KEY]) {
        return res[STAGED_CAPTURE_STORAGE_KEY] as StagedCaptureResult;
      }
    } catch {
      // Fall through
    }
  }
  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(STAGED_CAPTURE_STORAGE_KEY);
      if (raw) return JSON.parse(raw) as StagedCaptureResult;
    } catch {
      // Ignore
    }
  }
  return null;
}

export async function writeStagedCaptureMeta(result: StagedCaptureResult): Promise<void> {
  const cs = getChromeStorage()?.local;
  if (cs) {
    await cs.set({ [STAGED_CAPTURE_STORAGE_KEY]: result }).catch(() => {});
  }
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(STAGED_CAPTURE_STORAGE_KEY, JSON.stringify(result));
    } catch {
      // Ignore
    }
  }
  const rt = (globalThis as unknown as {
    chrome?: { runtime?: { sendMessage?: (msg: unknown) => Promise<unknown> } };
  }).chrome?.runtime;
  if (rt?.sendMessage) {
    void rt.sendMessage({ type: 'SYNPLER_STAGED_UPDATED', result }).catch(() => {});
  }
}

export async function savePendingHandoff(req: StudioHandoffRequest): Promise<void> {
  const cs = getChromeStorage()?.local;
  if (cs) {
    await cs.set({ [STUDIO_HANDOFF_STORAGE_KEY]: req }).catch(() => {});
  }
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(STUDIO_HANDOFF_STORAGE_KEY, JSON.stringify(req));
    } catch {
      // Ignore
    }
  }
}

export async function consumePendingHandoff(): Promise<StudioHandoffRequest | null> {
  const cs = getChromeStorage()?.local;
  if (cs) {
    try {
      const res = await cs.get(STUDIO_HANDOFF_STORAGE_KEY);
      const val = res[STUDIO_HANDOFF_STORAGE_KEY] as StudioHandoffRequest | undefined;
      if (val) {
        await cs.remove(STUDIO_HANDOFF_STORAGE_KEY).catch(() => {});
        return val;
      }
    } catch {
      // Fall through
    }
  }
  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(STUDIO_HANDOFF_STORAGE_KEY);
      if (raw) {
        localStorage.removeItem(STUDIO_HANDOFF_STORAGE_KEY);
        return JSON.parse(raw) as StudioHandoffRequest;
      }
    } catch {
      // Ignore
    }
  }
  return null;
}
