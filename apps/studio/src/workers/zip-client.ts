import * as Comlink from 'comlink';
import type { ZipFileEntry, ZipWorkerApi } from './zip.worker.js';

let proxy: Comlink.Remote<ZipWorkerApi> | null = null;

function getZipWorker(): Comlink.Remote<ZipWorkerApi> {
  if (!proxy) {
    const worker = new Worker(new URL('./zip.worker.ts', import.meta.url), { type: 'module' });
    proxy = Comlink.wrap<ZipWorkerApi>(worker);
  }
  return proxy;
}

export async function packZipInWorker(entries: ZipFileEntry[]): Promise<Uint8Array> {
  const copies = entries.map((e) => ({ name: e.name, data: new Uint8Array(e.data) }));
  return getZipWorker().packFiles(
    Comlink.transfer(
      copies,
      copies.map((c) => c.data.buffer),
    ),
  );
}

export async function unpackZipInWorker(archiveBytes: Uint8Array): Promise<ZipFileEntry[]> {
  const copy = new Uint8Array(archiveBytes);
  return getZipWorker().unpackFiles(Comlink.transfer(copy, [copy.buffer]));
}

export type { ZipFileEntry };
