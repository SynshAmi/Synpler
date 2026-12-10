import { AppError, toAppError } from '../errors.js';

export function getAssetExtension(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  if (dot >= 0 && dot < fileName.length - 1) {
    return fileName.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, '') || 'bin';
  }
  return 'bin';
}

async function getRoot(): Promise<FileSystemDirectoryHandle> {
  if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) {
    throw new AppError('STORAGE_FAILED', 'OPFS storage is not supported in this browser.');
  }
  return navigator.storage.getDirectory();
}

async function ensureDir(
  parent: FileSystemDirectoryHandle,
  segments: string[],
): Promise<FileSystemDirectoryHandle> {
  let cur = parent;
  for (const seg of segments) {
    cur = await cur.getDirectoryHandle(seg, { create: true });
  }
  return cur;
}

async function tryGetDir(
  parent: FileSystemDirectoryHandle,
  segments: string[],
): Promise<FileSystemDirectoryHandle | null> {
  let cur = parent;
  for (const seg of segments) {
    try {
      cur = await cur.getDirectoryHandle(seg, { create: false });
    } catch {
      return null;
    }
  }
  return cur;
}

export async function writeAssetBytes(
  projectId: string,
  assetId: string,
  ext: string,
  bytes: Uint8Array,
): Promise<void> {
  try {
    const root = await getRoot();
    const dir = await ensureDir(root, ['projects', projectId, 'assets']);
    const fh = await dir.getFileHandle(`${assetId}.${ext}`, { create: true });
    const writable = await fh.createWritable();
    await writable.write(bytes as unknown as BufferSource);
    await writable.close();
  } catch (err) {
    throw toAppError(err, 'STORAGE_FAILED', 'Failed to write audio asset to browser storage.');
  }
}

export async function readAssetBytes(
  projectId: string,
  assetId: string,
  ext: string,
): Promise<Uint8Array> {
  try {
    const root = await getRoot();
    const dir = await tryGetDir(root, ['projects', projectId, 'assets']);
    if (!dir) {
      throw new AppError('STORAGE_FAILED', 'Project asset directory is missing.');
    }
    const fh = await dir.getFileHandle(`${assetId}.${ext}`, { create: false });
    const file = await fh.getFile();
    return new Uint8Array(await file.arrayBuffer());
  } catch (err) {
    throw toAppError(err, 'STORAGE_FAILED', 'Failed to read audio asset from browser storage.');
  }
}

export async function writePeaksBytes(
  projectId: string,
  assetId: string,
  bytes: Uint8Array,
): Promise<void> {
  try {
    const root = await getRoot();
    const dir = await ensureDir(root, ['projects', projectId, 'peaks']);
    const fh = await dir.getFileHandle(`${assetId}.bin`, { create: true });
    const writable = await fh.createWritable();
    await writable.write(bytes as unknown as BufferSource);
    await writable.close();
  } catch (err) {
    throw toAppError(err, 'STORAGE_FAILED', 'Failed to write waveform peaks.');
  }
}

export async function readPeaksBytes(
  projectId: string,
  assetId: string,
): Promise<Uint8Array | null> {
  try {
    const root = await getRoot();
    const dir = await tryGetDir(root, ['projects', projectId, 'peaks']);
    if (!dir) return null;
    const fh = await dir.getFileHandle(`${assetId}.bin`, { create: false });
    const file = await fh.getFile();
    return new Uint8Array(await file.arrayBuffer());
  } catch {
    return null;
  }
}

export async function deleteProjectOpfsDir(projectId: string): Promise<void> {
  try {
    const root = await getRoot();
    const projectsDir = await tryGetDir(root, ['projects']);
    if (!projectsDir) return;
    await projectsDir.removeEntry(projectId, { recursive: true });
  } catch {
    // Ignore if already absent
  }
}

export async function listOpfsDirEntries(
  segments: string[],
): Promise<Array<{ name: string; kind: 'file' | 'directory' }>> {
  const root = await getRoot();
  const dir = await tryGetDir(root, segments);
  if (!dir) return [];
  const entries: Array<{ name: string; kind: 'file' | 'directory' }> = [];
  const iter = (dir as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries();
  for await (const [name, handle] of iter) {
    entries.push({ name, kind: handle.kind });
  }
  return entries;
}

export async function removeOpfsEntry(segments: string[], name: string, recursive = false): Promise<void> {
  const root = await getRoot();
  const dir = await tryGetDir(root, segments);
  if (!dir) return;
  try {
    await dir.removeEntry(name, { recursive });
  } catch {
    // Ignore missing entry
  }
}

export async function copyProjectOpfsAssets(
  fromProjectId: string,
  toProjectId: string,
  assets: Record<string, { id: string; file: { name: string } }>,
): Promise<void> {
  for (const asset of Object.values(assets)) {
    const ext = getAssetExtension(asset.file.name);
    const bytes = await readAssetBytes(fromProjectId, asset.id, ext);
    await writeAssetBytes(toProjectId, asset.id, ext, bytes);
    const peaks = await readPeaksBytes(fromProjectId, asset.id);
    if (peaks) {
      await writePeaksBytes(toProjectId, asset.id, peaks);
    }
  }
}
