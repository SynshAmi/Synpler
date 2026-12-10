import { AppError } from '../errors.js';
import { loadSettings } from '../storage/settings.js';

export type StemModelId = 'htdemucs' | 'htdemucs_6s';
export type StemType = 'vocals' | 'drums' | 'bass' | 'other' | 'guitar' | 'piano';

export interface MlHealthResponse {
  status: 'ok';
  version: string;
  device: 'cuda' | 'cpu';
  gpu?: { name: string; vramTotalMb: number };
  busy: boolean;
  queueLength: number;
  models: Array<{ id: StemModelId; stems: StemType[] }>;
  limits: { maxDurationSec: number; maxUploadMb: number };
  benchmark?: {
    secondsPerAudioMinute: Partial<Record<StemModelId, number>>;
  };
}

export interface MlJobStatus {
  jobId: string;
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  queuePosition?: number;
  progress: number;
  stage: string;
  error?: { code: string; message: string };
  stems?: Array<{ name: StemType; url: string; bytes: number }>;
}

function getBaseUrl(): string {
  return loadSettings().mlBaseUrl.replace(/\/+$/, '');
}

function authHeaders(): Record<string, string> {
  const token = loadSettings().mlApiToken.trim();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export async function fetchMlHealth(timeoutMs = 3000): Promise<MlHealthResponse | null> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(`${getBaseUrl()}/health`, {
      headers: authHeaders(),
      signal: ac.signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as MlHealthResponse;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function createStemJobXhr(
  wavBlob: Blob,
  model: StemModelId,
  onUploadProgress: (fraction: number) => void,
  signal: AbortSignal,
): Promise<{ jobId: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${getBaseUrl()}/jobs`);
    const token = loadSettings().mlApiToken.trim();
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);

    const onAbort = () => xhr.abort();
    signal.addEventListener('abort', onAbort, { once: true });

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        onUploadProgress(ev.loaded / ev.total);
      }
    };

    xhr.onload = () => {
      signal.removeEventListener('abort', onAbort);
      let body: { jobId?: string; code?: string; message?: string; detail?: string } = {};
      try {
        body = JSON.parse(xhr.responseText || '{}');
      } catch {
        // Ignore parse error
      }
      if (xhr.status >= 200 && xhr.status < 300 && body.jobId) {
        resolve({ jobId: body.jobId });
        return;
      }
      if (xhr.status === 413) {
        reject(new AppError('FILE_TOO_LONG', body.message || 'Audio exceeds ML service limits.'));
      } else if (xhr.status === 429) {
        reject(new AppError('ML_ERROR', body.message || 'ML queue is full. Please retry.'));
      } else if (xhr.status === 401) {
        reject(new AppError('ML_ERROR', 'ML service rejected API token (401). Check Settings.'));
      } else {
        reject(
          new AppError(
            'ML_ERROR',
            body.message || body.detail || `ML service error (${xhr.status})`,
          ),
        );
      }
    };

    xhr.onerror = () => {
      signal.removeEventListener('abort', onAbort);
      reject(new AppError('ML_OFFLINE', 'Network error contacting ML service. Please retry.'));
    };

    xhr.onabort = () => {
      signal.removeEventListener('abort', onAbort);
      reject(new DOMException('Cancelled', 'AbortError'));
    };

    const form = new FormData();
    form.append('file', wavBlob, 'input.wav');
    form.append('model', model);
    xhr.send(form);
  });
}

export async function pollStemJob(jobId: string, signal?: AbortSignal): Promise<MlJobStatus> {
  const res = await fetch(`${getBaseUrl()}/jobs/${jobId}`, {
    headers: authHeaders(),
    signal,
  });
  if (res.status === 404) {
    throw new AppError('ML_ERROR', 'Job was lost (backend may have restarted). Please retry.');
  }
  if (!res.ok) {
    throw new AppError('ML_ERROR', `Polling ML job failed (${res.status}).`);
  }
  return (await res.json()) as MlJobStatus;
}

export function downloadStemWavXhr(
  relativeOrFullUrl: string,
  onProgress: (fraction: number) => void,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const url = relativeOrFullUrl.startsWith('http')
    ? relativeOrFullUrl
    : `${getBaseUrl()}${relativeOrFullUrl.startsWith('/') ? '' : '/'}${relativeOrFullUrl}`;

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', url);
    xhr.responseType = 'arraybuffer';
    const token = loadSettings().mlApiToken.trim();
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);

    const onAbort = () => xhr.abort();
    signal.addEventListener('abort', onAbort, { once: true });

    xhr.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        onProgress(ev.loaded / ev.total);
      }
    };

    xhr.onload = () => {
      signal.removeEventListener('abort', onAbort);
      if (xhr.status >= 200 && xhr.status < 300 && xhr.response instanceof ArrayBuffer) {
        resolve(new Uint8Array(xhr.response));
      } else {
        reject(new AppError('ML_ERROR', `Failed to download stem (${xhr.status}).`));
      }
    };

    xhr.onerror = () => {
      signal.removeEventListener('abort', onAbort);
      reject(new AppError('ML_OFFLINE', 'Network error downloading stem.'));
    };

    xhr.onabort = () => {
      signal.removeEventListener('abort', onAbort);
      reject(new DOMException('Cancelled', 'AbortError'));
    };

    xhr.send();
  });
}

export async function deleteMlJob(jobId: string): Promise<void> {
  try {
    await fetch(`${getBaseUrl()}/jobs/${jobId}`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
  } catch {
    // Ignore cleanup errors
  }
}

export interface EnsureMlResult {
  ok: boolean;
  health?: MlHealthResponse | null;
  needsSetup?: boolean;
  extensionId?: string;
  error?: string;
}

export async function ensureMlServiceOnline(): Promise<EnsureMlResult> {
  const existing = await fetchMlHealth(1200);
  if (existing) {
    return { ok: true, health: existing };
  }

  const rt = (globalThis as unknown as {
    chrome?: { runtime?: { id?: string; sendMessage?: (msg: unknown) => Promise<unknown> } };
  }).chrome?.runtime;

  if (typeof window !== 'undefined' && window.location.protocol === 'chrome-extension:' && rt?.sendMessage) {
    try {
      const resp = (await rt.sendMessage({ type: 'SYNPLER_ENSURE_ML' })) as {
        ok?: boolean;
        running?: boolean;
        needsSetup?: boolean;
        extensionId?: string;
        error?: string;
      } | null;
      if (resp?.ok && resp?.running) {
        const health = await fetchMlHealth(2500);
        if (health) {
          return { ok: true, health };
        }
      }
      return {
        ok: false,
        needsSetup: Boolean(resp?.needsSetup),
        extensionId: resp?.extensionId ?? rt.id,
        error: resp?.error || 'Could not start the local AI service.',
      };
    } catch (err) {
      return {
        ok: false,
        needsSetup: true,
        extensionId: rt.id,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  return {
    ok: false,
    needsSetup: false,
    error: 'Local ML backend is offline on the configured URL.',
  };
}
