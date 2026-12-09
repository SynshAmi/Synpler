import * as Comlink from 'comlink';

const SILENCE_PEAK_THRESHOLD = 0.001; // -60 dBFS

interface SyncAccessHandleLike {
  getSize(): number;
  truncate(newSize: number): void;
  read(buffer: ArrayBufferView, options?: { at?: number }): number;
  write(buffer: ArrayBufferView, options?: { at?: number }): number;
  flush(): void;
  close(): void;
}

async function openSyncHandle(fh: FileSystemFileHandle): Promise<SyncAccessHandleLike> {
  return (
    fh as unknown as { createSyncAccessHandle(): Promise<SyncAccessHandleLike> }
  ).createSyncAccessHandle();
}

export interface CaptureSessionMeta {
  sessionId: string;
  projectId: string;
  assetId: string;
  sampleRate: number;
  channels: 1 | 2;
  framesWritten: number;
  maxPeakAbs: number;
  startedAt: string;
  source: {
    title: string;
    url: string;
  };
}

export interface FinalizedCapture {
  sessionId: string;
  projectId: string;
  assetId: string;
  fileName: string;
  bytes: number;
  framesWritten: number;
  durationSec: number;
  sampleRate: number;
  channels: 1 | 2;
  silent: boolean;
  startedAt: string;
  source: {
    title: string;
    url: string;
  };
}

interface ActiveSession {
  meta: CaptureSessionMeta;
  pcmHandle: SyncAccessHandleLike;
  bytesWritten: number;
  lastMetaWriteMs: number;
}

const sessions = new Map<string, ActiveSession>();

async function getCaptureTmpDir(create = false): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle('capture-tmp', { create });
}

async function getProjectAssetsDir(projectId: string): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  const projects = await root.getDirectoryHandle('projects', { create: true });
  const proj = await projects.getDirectoryHandle(projectId, { create: true });
  return proj.getDirectoryHandle('assets', { create: true });
}

function buildWavHeader(dataBytes: number, sampleRate: number, channels: 1 | 2): Uint8Array {
  const header = new Uint8Array(44);
  const view = new DataView(header.buffer);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) header[off + i] = s.charCodeAt(i);
  };
  const byteRate = sampleRate * channels * 2;
  const blockAlign = channels * 2;

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);
  return header;
}

async function writeMetaFile(meta: CaptureSessionMeta): Promise<void> {
  const dir = await getCaptureTmpDir(true);
  const fh = await dir.getFileHandle(`${meta.sessionId}.json`, { create: true });
  const sync = await openSyncHandle(fh);
  try {
    const encoded = new TextEncoder().encode(JSON.stringify(meta));
    sync.truncate(0);
    sync.write(encoded, { at: 0 });
    sync.flush();
  } finally {
    sync.close();
  }
}

async function finalizePcmToWav(
  meta: CaptureSessionMeta,
  targetProjectId: string,
  pcmHandle?: SyncAccessHandleLike,
): Promise<FinalizedCapture> {
  const dir = await getCaptureTmpDir(true);
  const pcmName = `${meta.sessionId}.pcm`;
  const handle =
    pcmHandle ?? (await openSyncHandle(await dir.getFileHandle(pcmName, { create: false })));

  const totalPcmBytes = handle.getSize();
  const actualFrames = Math.floor(totalPcmBytes / (meta.channels * 2));
  const dataBytes = actualFrames * meta.channels * 2;

  const assetsDir = await getProjectAssetsDir(targetProjectId);
  const wavFileName = `${meta.assetId}.wav`;
  const wavFh = await assetsDir.getFileHandle(wavFileName, { create: true });
  const wavSync = await openSyncHandle(wavFh);

  try {
    wavSync.truncate(0);
    const header = buildWavHeader(dataBytes, meta.sampleRate, meta.channels);
    wavSync.write(header, { at: 0 });

    const buf = new Uint8Array(256 * 1024);
    let readPos = 0;
    let writePos = 44;
    while (readPos < dataBytes) {
      const toRead = Math.min(buf.byteLength, dataBytes - readPos);
      const slice = buf.subarray(0, toRead);
      const read = handle.read(slice, { at: readPos });
      if (read <= 0) break;
      wavSync.write(slice.subarray(0, read), { at: writePos });
      readPos += read;
      writePos += read;
    }
    wavSync.flush();
  } finally {
    wavSync.close();
    handle.close();
  }

  // Clean temp files
  try {
    await dir.removeEntry(pcmName);
  } catch {
    // Ignore
  }
  try {
    await dir.removeEntry(`${meta.sessionId}.json`);
  } catch {
    // Ignore
  }

  return {
    sessionId: meta.sessionId,
    projectId: targetProjectId,
    assetId: meta.assetId,
    fileName: wavFileName,
    bytes: 44 + dataBytes,
    framesWritten: actualFrames,
    durationSec: actualFrames / meta.sampleRate,
    sampleRate: meta.sampleRate,
    channels: meta.channels,
    silent: meta.maxPeakAbs < SILENCE_PEAK_THRESHOLD,
    startedAt: meta.startedAt,
    source: meta.source,
  };
}

const captureWriterApi = {
  async open(meta: Omit<CaptureSessionMeta, 'framesWritten' | 'maxPeakAbs'>): Promise<void> {
    const dir = await getCaptureTmpDir(true);
    const fh = await dir.getFileHandle(`${meta.sessionId}.pcm`, { create: true });
    const pcmHandle = await openSyncHandle(fh);
    pcmHandle.truncate(0);

    const fullMeta: CaptureSessionMeta = {
      ...meta,
      framesWritten: 0,
      maxPeakAbs: 0,
    };
    await writeMetaFile(fullMeta);
    sessions.set(meta.sessionId, {
      meta: fullMeta,
      pcmHandle,
      bytesWritten: 0,
      lastMetaWriteMs: Date.now(),
    });
  },

  async append(sessionId: string, int16Chunk: Int16Array): Promise<{ framesWritten: number }> {
    const session = sessions.get(sessionId);
    if (!session) {
      return { framesWritten: 0 };
    }
    const bytes = new Uint8Array(int16Chunk.buffer, int16Chunk.byteOffset, int16Chunk.byteLength);
    session.pcmHandle.write(bytes, { at: session.bytesWritten });
    session.bytesWritten += bytes.byteLength;
    const frames = Math.floor(int16Chunk.length / session.meta.channels);
    const wasFirstWrite = session.meta.framesWritten === 0 && frames > 0;
    session.meta.framesWritten += frames;

    let maxInt = 0;
    for (let i = 0; i < int16Chunk.length; i += 4) {
      const a = int16Chunk[i]!;
      const abs = a < 0 ? -a : a;
      if (abs > maxInt) maxInt = abs;
    }
    const peakAbs = maxInt / 32768;
    if (peakAbs > session.meta.maxPeakAbs) {
      session.meta.maxPeakAbs = peakAbs;
    }

    const now = Date.now();
    if (wasFirstWrite || now - session.lastMetaWriteMs >= 1000) {
      session.pcmHandle.flush();
      await writeMetaFile(session.meta);
      session.lastMetaWriteMs = now;
    }

    return { framesWritten: session.meta.framesWritten };
  },

  async finalize(sessionId: string): Promise<FinalizedCapture | null> {
    const session = sessions.get(sessionId);
    if (!session) return null;
    sessions.delete(sessionId);
    session.pcmHandle.flush();
    return finalizePcmToWav(session.meta, session.meta.projectId, session.pcmHandle);
  },

  async listRecoveries(): Promise<CaptureSessionMeta[]> {
    const out: CaptureSessionMeta[] = [];
    try {
      const dir = await getCaptureTmpDir(false);
      for await (const [name, handle] of (
        dir as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }
      ).entries()) {
        if (handle.kind !== 'file' || !name.endsWith('.json')) continue;
        try {
          const file = await (handle as FileSystemFileHandle).getFile();
          const parsed = JSON.parse(await file.text()) as CaptureSessionMeta;
          if (parsed.sessionId) {
            if (parsed.framesWritten <= 0) {
              try {
                const pcmFh = await dir.getFileHandle(`${parsed.sessionId}.pcm`, { create: false });
                const pcmFile = await pcmFh.getFile();
                parsed.framesWritten = Math.floor(pcmFile.size / (parsed.channels * 2));
              } catch {
                // No PCM file
              }
            }
            if (parsed.framesWritten > 0) {
              out.push(parsed);
            } else {
              await this.discardRecovery(parsed.sessionId);
            }
          }
        } catch {
          // Ignore malformed entry
        }
      }
    } catch {
      // No capture-tmp directory yet
    }
    return out;
  },

  async recover(sessionId: string, targetProjectId?: string): Promise<FinalizedCapture | null> {
    try {
      const dir = await getCaptureTmpDir(false);
      const fh = await dir.getFileHandle(`${sessionId}.json`, { create: false });
      const file = await fh.getFile();
      const meta = JSON.parse(await file.text()) as CaptureSessionMeta;
      return await finalizePcmToWav(meta, targetProjectId ?? meta.projectId);
    } catch {
      return null;
    }
  },

  async discardRecovery(sessionId: string): Promise<void> {
    try {
      const dir = await getCaptureTmpDir(false);
      for (const ext of ['.pcm', '.json']) {
        try {
          await dir.removeEntry(`${sessionId}${ext}`);
        } catch {
          // Ignore
        }
      }
    } catch {
      // Ignore
    }
  },
};

export type CaptureWriterWorkerApi = typeof captureWriterApi;

Comlink.expose(captureWriterApi);
