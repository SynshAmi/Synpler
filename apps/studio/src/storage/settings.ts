export interface AppSettings {
  mlBaseUrl: string;
  mlApiToken: string;
  latencyOffsetMs: number;
  decodedBufferBudgetMb: number;
  metronomeVolume: number;
  waveformStereo: boolean;
  captureNoticeSeen: boolean;
}

const STORAGE_KEY = 'synpler.settings.v1';

export function getDefaultSettings(): AppSettings {
  return {
    mlBaseUrl: import.meta.env.VITE_ML_BASE_URL || 'http://127.0.0.1:8765',
    mlApiToken: import.meta.env.VITE_ML_API_TOKEN || '',
    latencyOffsetMs: 0,
    decodedBufferBudgetMb: 768,
    metronomeVolume: 0.7,
    waveformStereo: true,
    captureNoticeSeen: false,
  };
}

export function loadSettings(): AppSettings {
  const defaults = getDefaultSettings();
  if (typeof localStorage === 'undefined') return defaults;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return { ...defaults, ...parsed };
  } catch {
    return defaults;
  }
}

export function saveSettings(patch: Partial<AppSettings>): AppSettings {
  const next = { ...loadSettings(), ...patch };
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  }
  return next;
}
