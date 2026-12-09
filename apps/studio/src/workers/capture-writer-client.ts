import * as Comlink from 'comlink';
import type {
  CaptureSessionMeta,
  CaptureWriterWorkerApi,
  FinalizedCapture,
} from './capture-writer.worker.js';

let proxy: Comlink.Remote<CaptureWriterWorkerApi> | null = null;

function getCaptureWriter(): Comlink.Remote<CaptureWriterWorkerApi> {
  if (!proxy) {
    const worker = new Worker(new URL('./capture-writer.worker.ts', import.meta.url), {
      type: 'module',
    });
    proxy = Comlink.wrap<CaptureWriterWorkerApi>(worker);
  }
  return proxy;
}

export async function openCaptureSession(
  meta: Omit<CaptureSessionMeta, 'framesWritten' | 'maxPeakAbs'>,
): Promise<void> {
  return getCaptureWriter().open(meta);
}

export async function appendCaptureChunk(
  sessionId: string,
  int16Chunk: Int16Array,
): Promise<{ framesWritten: number }> {
  return getCaptureWriter().append(
    sessionId,
    Comlink.transfer(int16Chunk, [int16Chunk.buffer]),
  );
}

export async function finalizeCaptureSession(sessionId: string): Promise<FinalizedCapture | null> {
  return getCaptureWriter().finalize(sessionId);
}

export async function listCaptureRecoveries(): Promise<CaptureSessionMeta[]> {
  return getCaptureWriter().listRecoveries();
}

export async function recoverCaptureSession(
  sessionId: string,
  targetProjectId?: string,
): Promise<FinalizedCapture | null> {
  return getCaptureWriter().recover(sessionId, targetProjectId);
}

export async function discardCaptureRecovery(sessionId: string): Promise<void> {
  return getCaptureWriter().discardRecovery(sessionId);
}

export type { CaptureSessionMeta, FinalizedCapture };
