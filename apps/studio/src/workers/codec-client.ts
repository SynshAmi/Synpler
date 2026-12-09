import * as Comlink from 'comlink';
import type { CodecWorkerApi } from './codec.worker.js';

let proxy: Comlink.Remote<CodecWorkerApi> | null = null;

function getCodecWorker(): Comlink.Remote<CodecWorkerApi> {
  if (!proxy) {
    const worker = new Worker(new URL('./codec.worker.ts', import.meta.url), { type: 'module' });
    proxy = Comlink.wrap<CodecWorkerApi>(worker);
  }
  return proxy;
}

export async function encodeWavInWorker(
  channels: Float32Array[],
  sampleRate: number,
  bitDepth: 16 | 24 = 16,
): Promise<Uint8Array> {
  const copies = channels.map((c) => new Float32Array(c));
  return getCodecWorker().encodeWav(
    Comlink.transfer(
      copies,
      copies.map((c) => c.buffer),
    ),
    sampleRate,
    bitDepth,
  );
}

export async function encodeMp3InWorker(
  channels: Float32Array[],
  sampleRate: number,
  kbps: 192 | 320 = 320,
  onProgress?: (fraction: number) => void,
): Promise<Uint8Array> {
  const copies = channels.map((c) => new Float32Array(c));
  return getCodecWorker().encodeMp3(
    Comlink.transfer(
      copies,
      copies.map((c) => c.buffer),
    ),
    sampleRate,
    kbps,
    onProgress ? Comlink.proxy(onProgress) : undefined,
  );
}

export async function computePeaksInWorker(
  channels: Float32Array[],
  framesPerPeak?: number,
): Promise<Uint8Array> {
  const copies = channels.map((c) => new Float32Array(c));
  return getCodecWorker().peaks(
    Comlink.transfer(
      copies,
      copies.map((c) => c.buffer),
    ),
    framesPerPeak,
  );
}
