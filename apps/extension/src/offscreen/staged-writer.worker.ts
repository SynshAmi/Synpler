import { STAGED_CAPTURE_DIR } from '@synpler/shared';

const SILENCE_PEAK_THRESHOLD = 0.001; // -60 dBFS

interface SyncHandleLike {
  getSize(): number;
  truncate(newSize: number): void;
  read(buffer: ArrayBufferView, options?: { at?: number }): number;
  write(buffer: ArrayBufferView, options?: { at?: number }): number;
  flush(): void;
  close(): void;
}

interface ActiveWriter {
  captureId: string;
  sampleRate: number;
  channels: 1 | 2;
  pcmHandle: SyncHandleLike;
  bytesWritten: number;
  framesWritten: number;
  maxPeakAbs: number;
}

const activeWriters = new Map<string, ActiveWriter>();

async function openSync(fh: FileSystemFileHandle): Promise<SyncHandleLike> {
  return (
    fh as unknown as { createSyncAccessHandle(): Promise<SyncHandleLike> }
  ).createSyncAccessHandle();
}

async function getStagedDir(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(STAGED_CAPTURE_DIR, { create: true });
}

function buildWavHeader(dataBytes: number, sampleRate: number, channels: 1 | 2): Uint8Array {
  const header = new Uint8Array(44);
  const view = new DataView(header.buffer);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) header[off + i] = s.charCodeAt(i);
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);
  return header;
}

self.addEventListener('message', (event: MessageEvent) => {
  const msg = event.data as {
    id: number;
    action: 'open' | 'append' | 'finalize' | 'discard';
    captureId: string;
    sampleRate?: number;
    channels?: 1 | 2;
    samples?: Int16Array;
  };
  if (!msg || !msg.action || !msg.captureId) return;

  void (async () => {
    try {
      const dir = await getStagedDir();

      if (msg.action === 'open') {
        const channels: 1 | 2 = msg.channels ?? 2;
        const sampleRate = msg.sampleRate ?? 48000;
        const fh = await dir.getFileHandle(`${msg.captureId}.pcm`, { create: true });
        const pcmHandle = await openSync(fh);
        pcmHandle.truncate(0);
        activeWriters.set(msg.captureId, {
          captureId: msg.captureId,
          sampleRate,
          channels,
          pcmHandle,
          bytesWritten: 0,
          framesWritten: 0,
          maxPeakAbs: 0,
        });
        self.postMessage({ id: msg.id, ok: true });
        return;
      }

      if (msg.action === 'append') {
        const w = activeWriters.get(msg.captureId);
        const samples = msg.samples;
        if (!w || !samples) {
          self.postMessage({ id: msg.id, ok: true, framesWritten: w?.framesWritten ?? 0 });
          return;
        }
        const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
        w.pcmHandle.write(bytes, { at: w.bytesWritten });
        w.bytesWritten += bytes.byteLength;
        w.framesWritten += Math.floor(samples.length / w.channels);

        let maxInt = 0;
        for (let i = 0; i < samples.length; i += 4) {
          const a = samples[i]!;
          const abs = a < 0 ? -a : a;
          if (abs > maxInt) maxInt = abs;
        }
        const peakAbs = maxInt / 32768;
        if (peakAbs > w.maxPeakAbs) w.maxPeakAbs = peakAbs;

        self.postMessage({ id: msg.id, ok: true, framesWritten: w.framesWritten });
        return;
      }

      if (msg.action === 'finalize') {
        const w = activeWriters.get(msg.captureId);
        if (!w) {
          self.postMessage({ id: msg.id, ok: false, error: 'Capture writer missing' });
          return;
        }
        activeWriters.delete(msg.captureId);
        w.pcmHandle.flush();

        const totalPcmBytes = w.pcmHandle.getSize();
        const actualFrames = Math.floor(totalPcmBytes / (w.channels * 2));
        const dataBytes = actualFrames * w.channels * 2;

        const wavFh = await dir.getFileHandle(`${w.captureId}.wav`, { create: true });
        const wavSync = await openSync(wavFh);
        try {
          wavSync.truncate(0);
          wavSync.write(buildWavHeader(dataBytes, w.sampleRate, w.channels), { at: 0 });
          const buf = new Uint8Array(256 * 1024);
          let readPos = 0;
          let writePos = 44;
          while (readPos < dataBytes) {
            const toRead = Math.min(buf.byteLength, dataBytes - readPos);
            const slice = buf.subarray(0, toRead);
            const read = w.pcmHandle.read(slice, { at: readPos });
            if (read <= 0) break;
            wavSync.write(slice.subarray(0, read), { at: writePos });
            readPos += read;
            writePos += read;
          }
          wavSync.flush();
        } finally {
          wavSync.close();
          w.pcmHandle.close();
        }

        await dir.removeEntry(`${w.captureId}.pcm`).catch(() => {});

        self.postMessage({
          id: msg.id,
          ok: true,
          result: {
            captureId: w.captureId,
            bytes: 44 + dataBytes,
            framesWritten: actualFrames,
            durationSec: actualFrames / w.sampleRate,
            sampleRate: w.sampleRate,
            channels: w.channels,
            silent: w.maxPeakAbs < SILENCE_PEAK_THRESHOLD,
          },
        });
        return;
      }

      if (msg.action === 'discard') {
        const w = activeWriters.get(msg.captureId);
        if (w) {
          activeWriters.delete(msg.captureId);
          try {
            w.pcmHandle.close();
          } catch {
            // Ignore
          }
        }
        await dir.removeEntry(`${msg.captureId}.pcm`).catch(() => {});
        self.postMessage({ id: msg.id, ok: true });
      }
    } catch (err) {
      self.postMessage({
        id: msg.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  })();
});
