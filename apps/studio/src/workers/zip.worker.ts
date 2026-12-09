import * as Comlink from 'comlink';
import { zipSync, unzipSync, type Zippable } from 'fflate';

export interface ZipFileEntry {
  name: string;
  data: Uint8Array;
}

const zipApi = {
  packFiles(entries: ZipFileEntry[]): Uint8Array {
    const tree: Zippable = {};
    for (const e of entries) {
      tree[e.name] = [e.data, { level: 1 }];
    }
    const archive = zipSync(tree);
    return Comlink.transfer(archive, [archive.buffer]);
  },

  unpackFiles(archiveBytes: Uint8Array): ZipFileEntry[] {
    const files = unzipSync(archiveBytes);
    const out: ZipFileEntry[] = [];
    const transfers: ArrayBuffer[] = [];
    for (const [name, data] of Object.entries(files)) {
      const copy = new Uint8Array(data);
      out.push({ name, data: copy });
      transfers.push(copy.buffer);
    }
    return Comlink.transfer(out, transfers);
  },
};

export type ZipWorkerApi = typeof zipApi;

Comlink.expose(zipApi);
