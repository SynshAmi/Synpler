import {
  PROTOCOL_NAMESPACE,
  STUDIO_HANDOFF_STORAGE_KEY,
  createEnvelope,
  type CaptureErrorCode,
  type RecordingPhase,
  type StagedCaptureResult,
  type StudioHandoffRequest,
} from '@synpler/shared';
import { getStagedCaptureMeta, savePendingStudioHandoff, setStagedCaptureMeta } from './lib/staged-opfs.js';

export interface ExtensionUiState {
  phase: RecordingPhase;
  countdownLeft?: number;
  targetTabId?: number;
  sourceTitle?: string;
  sourceUrl?: string;
  elapsedSec: number;
  levelDb: number;
  liveWaveBars: number[];
  silentWarning: boolean;
  result?: StagedCaptureResult;
  lastError?: { code: CaptureErrorCode; message: string };
}

const DEFAULT_STATE: ExtensionUiState = {
  phase: 'idle',
  elapsedSec: 0,
  levelDb: -120,
  liveWaveBars: [],
  silentWarning: false,
};

let state: ExtensionUiState = { ...DEFAULT_STATE };
let offscreenPort: chrome.runtime.Port | null = null;
const studioPorts = new Map<number, chrome.runtime.Port>();
const popupPorts = new Set<chrome.runtime.Port>();

async function hasOffscreenContext(): Promise<boolean> {
  try {
    const fn = (chrome.runtime as unknown as {
      getContexts?: (filter: { contextTypes: string[] }) => Promise<Array<{ contextType: string }>>;
    }).getContexts;
    if (fn) {
      const ctxs = await fn({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
      return ctxs.length > 0;
    }
  } catch {
    // Ignore
  }
  return offscreenPort !== null;
}

async function ensureOffscreenDocument(): Promise<void> {
  if (await hasOffscreenContext()) return;
  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: [chrome.offscreen.Reason.USER_MEDIA, chrome.offscreen.Reason.AUDIO_PLAYBACK],
    justification: 'Capture browser tab audio continuously across popup and tab switches.',
  });
}

async function closeOffscreenIfIdle(): Promise<void> {
  try {
    if (await hasOffscreenContext()) {
      await chrome.offscreen.closeDocument();
    }
  } catch {
    // Ignore
  }
}

async function loadState(): Promise<ExtensionUiState> {
  try {
    const res = await chrome.storage.session.get('synplerState');
    if (res['synplerState']) {
      state = { ...DEFAULT_STATE, ...(res['synplerState'] as Partial<ExtensionUiState>) };
    }
  } catch {
    // Session storage unavailable outside SW context
  }

  // Reconcile active capture vs SW restarts using real offscreen existence
  if (state.phase === 'countdown' || state.phase === 'recording') {
    const exists = await hasOffscreenContext();
    if (!exists) {
      const staged = await getStagedCaptureMeta();
      state = staged
        ? { ...DEFAULT_STATE, phase: 'result', result: staged }
        : { ...DEFAULT_STATE, phase: 'idle' };
    } else if (offscreenPort) {
      try {
        offscreenPort.postMessage({ type: 'OFFSCREEN_PING' });
      } catch {
        // Ignore
      }
    }
  } else {
    const staged = await getStagedCaptureMeta();
    if (staged && !state.result) {
      state = { ...state, result: staged, phase: state.phase === 'idle' ? 'result' : state.phase };
    }
  }
  return state;
}

async function saveAndBroadcast(patch: Partial<ExtensionUiState>): Promise<void> {
  state = { ...state, ...patch };
  try {
    await chrome.storage.session.set({ synplerState: state });
  } catch {
    // Ignore
  }
  for (const p of popupPorts) {
    try {
      p.postMessage({ type: 'STATE_UPDATE', state });
    } catch {
      popupPorts.delete(p);
    }
  }
}

export function isUnsupportedPageUrl(url?: string): string | null {
  if (!url) return null;
  const lower = url.toLowerCase();
  if (
    lower.startsWith('chrome://') ||
    lower.startsWith('edge://') ||
    lower.startsWith('about:') ||
    lower.startsWith('chrome-extension://') ||
    lower.startsWith('https://chrome.google.com/webstore') ||
    lower.startsWith('https://chromewebstore.google.com/')
  ) {
    return 'Capture is unavailable on browser internal pages, extensions, or Chrome Web Store.';
  }
  if (lower.endsWith('.pdf') || lower.includes('.pdf?')) {
    return 'Capture is unavailable inside PDF viewer tabs.';
  }
  return null;
}

async function requestTabStreamId(targetTabId: number): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    chrome.tabCapture.getMediaStreamId({ targetTabId }, (streamId) => {
      const err = chrome.runtime.lastError;
      if (err || !streamId) {
        reject(new Error(err?.message || 'Failed to obtain tabCapture stream ID.'));
      } else {
        resolve(streamId);
      }
    });
  });
}

async function startOffscreenRecording(params: {
  tabId: number;
  title?: string;
  url?: string;
  streamId?: string;
  countdownSec?: number;
}): Promise<void> {
  let tabTitle = params.title ?? 'Browser Tab';
  let tabUrl = params.url ?? '';
  if (!tabUrl) {
    try {
      const tab = await chrome.tabs.get(params.tabId);
      tabTitle = tab.title ?? tabTitle;
      tabUrl = tab.url ?? '';
    } catch {
      // Ignore
    }
  }

  const unsupported = isUnsupportedPageUrl(tabUrl);
  if (unsupported) {
    await saveAndBroadcast({
      lastError: { code: 'UNSUPPORTED_PAGE', message: unsupported },
    });
    return;
  }

  if (state.phase === 'countdown' || state.phase === 'recording') {
    await saveAndBroadcast({
      lastError: { code: 'ALREADY_CAPTURING', message: 'A recording is already in progress.' },
    });
    return;
  }

  try {
    const streamId = params.streamId ?? (await requestTabStreamId(params.tabId));
    await ensureOffscreenDocument();
    const captureId = `cap-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    await saveAndBroadcast({
      phase: 'countdown',
      countdownLeft: params.countdownSec ?? 3,
      targetTabId: params.tabId,
      sourceTitle: tabTitle,
      sourceUrl: tabUrl,
      elapsedSec: 0,
      levelDb: -120,
      liveWaveBars: [],
      silentWarning: false,
      lastError: undefined,
    });

    const msg = {
      target: 'offscreen',
      type: 'OFFSCREEN_START',
      captureId,
      streamId,
      tabId: params.tabId,
      title: tabTitle,
      url: tabUrl,
      countdownSec: params.countdownSec ?? 3,
    };
    if (offscreenPort) {
      offscreenPort.postMessage(msg);
    } else {
      await chrome.runtime.sendMessage(msg);
    }
  } catch (err) {
    await saveAndBroadcast({
      phase: state.result ? 'result' : 'idle',
      lastError: {
        code: 'STREAM_FAILED',
        message: err instanceof Error ? err.message : String(err),
      },
    });
  }
}

async function openEditorPage(captureId: string): Promise<void> {
  const editorUrl = chrome.runtime.getURL(`editor.html?captureId=${encodeURIComponent(captureId)}`);
  const existing = await chrome.tabs.query({ url: [`${chrome.runtime.getURL('editor.html')}*`] });
  const target = existing[0];
  if (target?.id !== undefined) {
    await chrome.tabs.update(target.id, { url: editorUrl, active: true });
    if (target.windowId !== undefined) {
      await chrome.windows.update(target.windowId, { focused: true });
    }
  } else {
    await chrome.tabs.create({ url: editorUrl, active: true });
  }
}

async function openStudioWithHandoff(req: StudioHandoffRequest): Promise<void> {
  await savePendingStudioHandoff(req);
  const query = new URLSearchParams({
    handoff: req.captureId,
    mode: req.mode,
  });
  if (req.projectId) query.set('projectId', req.projectId);
  if (req.projectName) query.set('projectName', req.projectName);

  const studioUrl = `${chrome.runtime.getURL('studio.html')}?${query.toString()}`;
  const studioTabs = await chrome.tabs.query({ url: [`${chrome.runtime.getURL('studio.html')}*`] });
  const openTab = studioTabs[0];

  if (openTab?.id !== undefined) {
    const port = studioPorts.get(openTab.id);
    if (port) {
      try {
        port.postMessage(createEnvelope('ext', 'HANDOFF_IMPORT', req));
        await chrome.tabs.update(openTab.id, { active: true });
        if (openTab.windowId !== undefined) {
          await chrome.windows.update(openTab.windowId, { focused: true });
        }
        return;
      } catch {
        studioPorts.delete(openTab.id);
      }
    }
    await chrome.tabs.update(openTab.id, { url: studioUrl, active: true });
    if (openTab.windowId !== undefined) {
      await chrome.windows.update(openTab.windowId, { focused: true });
    }
  } else {
    await chrome.tabs.create({ url: studioUrl, active: true });
  }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === 'synpler-offscreen') {
    offscreenPort = port;
    port.onMessage.addListener((raw: unknown) => {
      const m = raw as {
        type?: string;
        state?: Partial<ExtensionUiState>;
        result?: StagedCaptureResult;
        code?: CaptureErrorCode;
        message?: string;
      };
      if (!m?.type) return;

      void (async () => {
        if (m.type === 'OFFSCREEN_STATE' && m.state) {
          await saveAndBroadcast(m.state);
        } else if (m.type === 'OFFSCREEN_COMPLETED' && m.result) {
          await setStagedCaptureMeta(m.result);
          await saveAndBroadcast({
            phase: 'result',
            countdownLeft: undefined,
            elapsedSec: m.result.durationSec,
            levelDb: -120,
            silentWarning: m.result.silent,
            result: m.result,
            lastError: undefined,
          });
          await closeOffscreenIfIdle();
        } else if (m.type === 'OFFSCREEN_CANCELLED') {
          const prevResult = state.result ?? (await getStagedCaptureMeta()) ?? undefined;
          await saveAndBroadcast({
            phase: prevResult ? 'result' : 'idle',
            countdownLeft: undefined,
            elapsedSec: 0,
            levelDb: -120,
            liveWaveBars: [],
            silentWarning: false,
            result: prevResult,
          });
          await closeOffscreenIfIdle();
        } else if (m.type === 'OFFSCREEN_ERROR') {
          const prevResult = state.result ?? (await getStagedCaptureMeta()) ?? undefined;
          await saveAndBroadcast({
            phase: prevResult ? 'result' : 'idle',
            countdownLeft: undefined,
            elapsedSec: 0,
            levelDb: -120,
            liveWaveBars: [],
            silentWarning: false,
            result: prevResult,
            lastError: {
              code: m.code ?? 'STREAM_FAILED',
              message: m.message ?? 'Recording failed.',
            },
          });
          await closeOffscreenIfIdle();
        }
      })();
    });

    port.onDisconnect.addListener(() => {
      if (offscreenPort === port) offscreenPort = null;
    });
    return;
  }

  if (port.name === 'synpler-studio') {
    const tabId = port.sender?.tab?.id;
    if (tabId === undefined) return;
    studioPorts.set(tabId, port);
    port.postMessage(createEnvelope('ext', 'EXT_PRESENT', { extVersion: '0.1.0' }));
    port.onDisconnect.addListener(() => {
      if (studioPorts.get(tabId) === port) {
        studioPorts.delete(tabId);
      }
    });
    return;
  }

  if (port.name === 'synpler-popup') {
    popupPorts.add(port);
    void loadState().then((s) => {
      port.postMessage({ type: 'STATE_UPDATE', state: s });
    });

    port.onMessage.addListener((raw: unknown) => {
      const cmd = raw as {
        type?: string;
        tabId?: number;
        title?: string;
        url?: string;
        streamId?: string;
        countdownSec?: number;
        captureId?: string;
        handoff?: StudioHandoffRequest;
      };
      void (async () => {
        await loadState();
        if (cmd.type === 'CMD_START_RECORD' && cmd.tabId !== undefined) {
          await startOffscreenRecording({
            tabId: cmd.tabId,
            title: cmd.title,
            url: cmd.url,
            streamId: cmd.streamId,
            countdownSec: cmd.countdownSec,
          });
        } else if (cmd.type === 'CMD_STOP_RECORD') {
          const msg = { target: 'offscreen', type: 'OFFSCREEN_STOP' };
          if (offscreenPort) offscreenPort.postMessage(msg);
          else await chrome.runtime.sendMessage(msg).catch(() => {});
        } else if (cmd.type === 'CMD_CANCEL_COUNTDOWN') {
          const msg = { target: 'offscreen', type: 'OFFSCREEN_CANCEL' };
          if (offscreenPort) offscreenPort.postMessage(msg);
          else await chrome.runtime.sendMessage(msg).catch(() => {});
        } else if (cmd.type === 'CMD_RECORD_AGAIN') {
          await setStagedCaptureMeta(null);
          await chrome.storage.local.remove(STUDIO_HANDOFF_STORAGE_KEY).catch(() => {});
          await saveAndBroadcast({
            phase: 'idle',
            result: undefined,
            lastError: undefined,
            elapsedSec: 0,
            liveWaveBars: [],
            silentWarning: false,
          });
        } else if (cmd.type === 'CMD_OPEN_EDITOR' && cmd.captureId) {
          await openEditorPage(cmd.captureId);
        } else if (cmd.type === 'CMD_OPEN_STUDIO' && cmd.handoff) {
          await openStudioWithHandoff(cmd.handoff);
        }
      })();
    });

    port.onDisconnect.addListener(() => {
      popupPorts.delete(port);
    });
  }
});

chrome.runtime.onMessage.addListener((raw: unknown, _sender, sendResponse) => {
  const m = raw as { type?: string; handoff?: StudioHandoffRequest; result?: StagedCaptureResult } | null;
  if (!m?.type) return;
  if (m.type === 'SYNPLER_OPEN_STUDIO_FROM_EDITOR' && m.handoff) {
    void openStudioWithHandoff(m.handoff).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (m.type === 'SYNPLER_STAGED_UPDATED' && m.result) {
    void (async () => {
      await setStagedCaptureMeta(m.result!);
      await saveAndBroadcast({ result: m.result!, phase: 'result' });
      sendResponse({ ok: true });
    })();
    return true;
  }
  if (m.type === 'SYNPLER_ENSURE_ML') {
    chrome.runtime.sendNativeMessage(
      'com.synpler.ml_host',
      { action: 'ensure_started' },
      (nativeResp: unknown) => {
        const err = chrome.runtime.lastError;
        if (err) {
          const msg = err.message || 'Local AI launcher is not registered.';
          sendResponse({
            ok: false,
            needsSetup: true,
            extensionId: chrome.runtime.id,
            error: msg,
          });
          return;
        }
        sendResponse(
          (nativeResp as Record<string, unknown> | undefined) ?? {
            ok: false,
            error: 'Empty response from native host.',
          },
        );
      },
    );
    return true;
  }
});

chrome.tabs.onRemoved.addListener((closedTabId) => {
  void loadState().then(async (cur) => {
    if (cur.targetTabId !== closedTabId) return;
    if (cur.phase === 'recording') {
      const msg = { target: 'offscreen', type: 'OFFSCREEN_STOP' };
      if (offscreenPort) offscreenPort.postMessage(msg);
      else await chrome.runtime.sendMessage(msg).catch(() => {});
    } else if (cur.phase === 'countdown') {
      const msg = { target: 'offscreen', type: 'OFFSCREEN_CANCEL' };
      if (offscreenPort) offscreenPort.postMessage(msg);
      else await chrome.runtime.sendMessage(msg).catch(() => {});
    }
  });
});

chrome.runtime.onInstalled.addListener(() => {
  console.log(`[${PROTOCOL_NAMESPACE}] Synpler Capture extension installed`);
});
