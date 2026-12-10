import type { Asset } from '../../state/schema.js';
import { getAssetExtension, readAssetBytes } from '../../storage/opfs.js';
import { loadSettings } from '../../storage/settings.js';
import { getAudioContext } from './context.js';

interface CacheEntry {
  key: string;
  buffer: AudioBuffer;
  bytes: number;
  lastUsed: number;
}

export interface BufferLookup {
  get(assetId: string, reversed?: boolean): AudioBuffer | undefined;
}

function estimateBufferBytes(buf: AudioBuffer): number {
  return buf.length * buf.numberOfChannels * 4;
}

export function reverseAudioBuffer(ctx: BaseAudioContext, src: AudioBuffer): AudioBuffer {
  const out = ctx.createBuffer(src.numberOfChannels, src.length, src.sampleRate);
  for (let ch = 0; ch < src.numberOfChannels; ch++) {
    const srcData = src.getChannelData(ch);
    const dstData = out.getChannelData(ch);
    const last = src.length - 1;
    for (let i = 0; i < src.length; i++) {
      dstData[i] = srcData[last - i]!;
    }
  }
  return out;
}

class DecodedBufferCache {
  private entries = new Map<string, CacheEntry>();
  private pinnedKeys = new Set<string>();
  private totalBytes = 0;
  private tick = 0;

  private getBudgetBytes(): number {
    const mb = loadSettings().decodedBufferBudgetMb;
    return Math.max(64, mb) * 1024 * 1024;
  }

  private evictIfNeeded(): void {
    const budget = this.getBudgetBytes();
    if (this.totalBytes <= budget) return;

    const candidates = Array.from(this.entries.values())
      .filter((e) => !this.pinnedKeys.has(e.key))
      .sort((a, b) => a.lastUsed - b.lastUsed);

    for (const c of candidates) {
      if (this.totalBytes <= budget) break;
      this.entries.delete(c.key);
      this.totalBytes -= c.bytes;
    }
  }

  pinAssets(projectId: string, assetIds: Iterable<string>): void {
    this.pinnedKeys.clear();
    for (const id of assetIds) {
      this.pinnedKeys.add(`${projectId}:${id}:fwd`);
      this.pinnedKeys.add(`${projectId}:${id}:rev`);
    }
  }

  getCached(projectId: string, assetId: string, reversed = false): AudioBuffer | undefined {
    const key = `${projectId}:${assetId}:${reversed ? 'rev' : 'fwd'}`;
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    hit.lastUsed = ++this.tick;
    if (this.totalBytes > this.getBudgetBytes()) {
      this.evictIfNeeded();
    }
    return this.entries.has(key) ? hit.buffer : hit.buffer;
  }

  async getBuffer(projectId: string, asset: Asset): Promise<AudioBuffer> {
    const cached = this.getCached(projectId, asset.id, false);
    if (cached) return cached;

    const ext = getAssetExtension(asset.file.name);
    const bytes = await readAssetBytes(projectId, asset.id, ext);
    const ctx = getAudioContext();
    const copy = bytes.slice().buffer;
    const decoded = await ctx.decodeAudioData(copy);

    const key = `${projectId}:${asset.id}:fwd`;
    const entryBytes = estimateBufferBytes(decoded);
    this.entries.set(key, { key, buffer: decoded, bytes: entryBytes, lastUsed: ++this.tick });
    this.totalBytes += entryBytes;
    this.evictIfNeeded();
    return decoded;
  }

  async getBufferWithReverse(projectId: string, asset: Asset, reversed: boolean): Promise<AudioBuffer> {
    const fwd = await this.getBuffer(projectId, asset);
    if (!reversed) return fwd;
    const cachedRev = this.getCached(projectId, asset.id, true);
    if (cachedRev) return cachedRev;

    const rev = reverseAudioBuffer(getAudioContext(), fwd);
    const key = `${projectId}:${asset.id}:rev`;
    const entryBytes = estimateBufferBytes(rev);
    this.entries.set(key, { key, buffer: rev, bytes: entryBytes, lastUsed: ++this.tick });
    this.totalBytes += entryBytes;
    this.evictIfNeeded();
    return rev;
  }

  clearProject(projectId: string): void {
    for (const [key, entry] of this.entries.entries()) {
      if (key.startsWith(`${projectId}:`)) {
        this.entries.delete(key);
        this.totalBytes -= entry.bytes;
      }
    }
  }

  evictAsset(projectId: string, assetId: string): void {
    for (const suffix of ['fwd', 'rev']) {
      const key = `${projectId}:${assetId}:${suffix}`;
      const entry = this.entries.get(key);
      if (entry) {
        this.entries.delete(key);
        this.totalBytes = Math.max(0, this.totalBytes - entry.bytes);
      }
    }
  }

  getStats(): { totalBytes: number; entryCount: number; budgetBytes: number } {
    return {
      totalBytes: this.totalBytes,
      entryCount: this.entries.size,
      budgetBytes: this.getBudgetBytes(),
    };
  }

  clearAll(): void {
    this.entries.clear();
    this.pinnedKeys.clear();
    this.totalBytes = 0;
  }
}

export const bufferCache = new DecodedBufferCache();

export async function buildBufferLookupForProject(
  projectId: string,
  assets: Record<string, Asset>,
  needed: Array<{ assetId: string; reverse: boolean }>,
): Promise<BufferLookup> {
  const fwdMap = new Map<string, AudioBuffer>();
  const revMap = new Map<string, AudioBuffer>();

  await Promise.all(
    needed.map(async ({ assetId, reverse }) => {
      const asset = assets[assetId];
      if (!asset) return;
      const buf = await bufferCache.getBufferWithReverse(projectId, asset, reverse);
      if (reverse) {
        revMap.set(assetId, buf);
      } else {
        fwdMap.set(assetId, buf);
      }
    }),
  );

  return {
    get(assetId: string, reversed = false) {
      return reversed ? revMap.get(assetId) : fwdMap.get(assetId);
    },
  };
}
