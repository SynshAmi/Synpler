export interface StorageQuotaInfo {
  usedBytes: number;
  quotaBytes: number;
  ratio: number;
  persisted: boolean;
}

export async function requestPersistentStorage(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.storage?.persist) return false;
  try {
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

export async function getStorageQuotaInfo(): Promise<StorageQuotaInfo> {
  let usedBytes = 0;
  let quotaBytes = 0;
  let persisted = false;

  if (typeof navigator !== 'undefined' && navigator.storage) {
    try {
      const est = await navigator.storage.estimate();
      usedBytes = est.usage ?? 0;
      quotaBytes = est.quota ?? 0;
    } catch {
      // Ignore
    }
    try {
      persisted = (await navigator.storage.persisted?.()) ?? false;
    } catch {
      // Ignore
    }
  }

  const ratio = quotaBytes > 0 ? usedBytes / quotaBytes : 0;
  return { usedBytes, quotaBytes, ratio, persisted };
}
