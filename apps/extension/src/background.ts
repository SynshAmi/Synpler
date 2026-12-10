import {
  PROTOCOL_NAMESPACE,
  createEnvelope,
  isProtocolEnvelope,
  type CaptureErrorCode,
  type CaptureMode,
  type CaptureSessionState,
  type Envelope,
  type ProtocolPayloads,
} from '@synpler/shared';

export interface ExtensionUiState {
  studioConnected: boolean;
  studioTabId?: number;
  targetTabId?: number;
  sourceTitle?: string;
  sourceUrl?: string;
  captureState: CaptureSessionState;
  elapsedSec: number;
  levelDb: number;
  silentWarning: boolean;
  lastError?: { code: CaptureErrorCode; message: string };
  lastSavedMessage?: string;
}

const DEFAULT_STATE: ExtensionUiState = {
  studioConnected: false,
  captureState: 'idle',
  elapsedSec: 0,
  levelDb: -120,
  silentWarning: false,
};

let state: ExtensionUiState = { ...DEFAULT_STATE };
const studioPorts = new Map<number, chrome.runtime.Port>();
const popupPorts = new Set<chrome.runtime.Port>();
const readyWaiters: Array<(tabId: number) => void> = [];

async function loadState(): Promise<ExtensionUiState> {
  try {
    const res = await chrome.storage.session.get('synplerState');
    if (res['synplerState']) {
      state = { ...DEFAULT_STATE, ...(res['synplerState'] as Partial<ExtensionUiState>) };
    }
  } catch {
    // Session storage unavailable outside SW context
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
  if (!url) return 'No active tab URL.';
  const lower = url.toLowerCase();
  if (
    lower.startsWith('chrome://') ||
    lower.startsWith('edge://') ||
    lower.startsWith('about:') ||
    lower.startsWith('chrome-extension://') ||
    lower.startsWith('https://chrome.google.com/webstore') ||
    lower.startsWith('https://chromewebstore.google.com/')
  ) {
    return 'Capture is not supported on Chrome internal pages, extensions, or the Chrome Web Store.';
  }
  if (lower.endsWith('.pdf') || lower.includes('.pdf?')) {
    return 'Capture is not supported inside PDF viewer tabs.';
  }
  return null;
}

function getPrimaryStudioUrl(): string {
  return chrome.runtime.getURL('studio.html');
}

async function findStudioTab(): Promise<chrome.tabs.Tab | undefined> {
  // Prefer any tab already holding a live Studio bridge connection (dev server or bundled extension page).
  const candidateIds = [
    ...(state.studioTabId !== undefined ? [state.studioTabId] : []),
    ...studioPorts.keys(),
  ];
  for (const tabId of candidateIds) {
    if (!studioPorts.has(tabId)) continue;
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab?.id !== undefined) return tab;
    } catch {
      studioPorts.delete(tabId);
    }
  }

  // Next reuse an already-open bundled extension Studio tab.
  const bundledUrlPattern = `${chrome.runtime.getURL('studio.html')}*`;
  const bundledTabs = await chrome.tabs.query({ url: [bundledUrlPattern] });
  if (bundledTabs[0]) return bundledTabs[0];

  return undefined;
}

function postToStudio(tabId: number, env: Envelope): boolean {
  const port = studioPorts.get(tabId);
  if (!port) return false;
  try {
    port.postMessage(env);
    return true;
  } catch {
    studioPorts.delete(tabId);
    return false;
  }
}

async function ensureStudioReadyTab(): Promise<number> {
  if (state.studioTabId !== undefined && studioPorts.has(state.studioTabId)) {
    return state.studioTabId;
  }

  let studioTab = await findStudioTab();
  if (!studioTab?.id) {
    studioTab = await chrome.tabs.create({ url: getPrimaryStudioUrl(), active: false });
  }
  const tabId = studioTab.id!;
  if (studioPorts.has(tabId)) {
    await saveAndBroadcast({ studioTabId: tabId, studioConnected: true });
    return tabId;
  }

  await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('NO_STUDIO'));
    }, 10_000);
    readyWaiters.push((connectedTabId) => {
      if (connectedTabId === tabId || studioPorts.has(connectedTabId)) {
        clearTimeout(timer);
        resolve(connectedTabId);
      }
    });
  });

  return state.studioTabId ?? tabId;
}

async function requestTabStreamId(targetTabId: number, consumerTabId: number): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    chrome.tabCapture.getMediaStreamId({ targetTabId, consumerTabId }, (streamId) => {
      const err = chrome.runtime.lastError;
      if (err || !streamId) {
        reject(new Error(err?.message || 'Failed to obtain tabCapture stream ID.'));
      } else {
        resolve(streamId);
      }
    });
  });
}

async function startCaptureCommand(mode: CaptureMode, targetTab: chrome.tabs.Tab): Promise<void> {
  const unsupportedReason = isUnsupportedPageUrl(targetTab.url);
  if (unsupportedReason || targetTab.id === undefined) {
    await saveAndBroadcast({
      lastError: {
        code: 'UNSUPPORTED_PAGE',
        message: unsupportedReason ?? 'Cannot capture this tab.',
      },
    });
    return;
  }

  if (
    mode === 'record' &&
    state.captureState === 'listening' &&
    state.studioTabId !== undefined &&
    studioPorts.has(state.studioTabId)
  ) {
    postToStudio(state.studioTabId, createEnvelope('ext', 'RECORD_START', {}));
    return;
  }

  if (state.captureState !== 'idle') {
    await saveAndBroadcast({
      lastError: {
        code: 'ALREADY_CAPTURING',
        message: 'A capture session is already running.',
      },
    });
    return;
  }

  let studioTabId: number;
  try {
    studioTabId = await ensureStudioReadyTab();
  } catch {
    await saveAndBroadcast({
      lastError: {
        code: 'NO_STUDIO',
        message: 'Synpler Studio did not respond within 10 s. Open Studio and try again.',
      },
    });
    return;
  }

  try {
    const streamId = await requestTabStreamId(targetTab.id, studioTabId);
    await saveAndBroadcast({
      studioTabId,
      targetTabId: targetTab.id,
      sourceTitle: targetTab.title ?? 'Tab Audio',
      sourceUrl: targetTab.url ?? '',
      lastError: undefined,
      lastSavedMessage: undefined,
    });
    postToStudio(
      studioTabId,
      createEnvelope('ext', 'CAPTURE_START', {
        streamId,
        mode,
        source: {
          tabId: targetTab.id,
          title: targetTab.title ?? 'Tab Audio',
          url: targetTab.url ?? '',
        },
      }),
    );
  } catch (err) {
    await saveAndBroadcast({
      lastError: {
        code: 'STREAM_FAILED',
        message: err instanceof Error ? err.message : String(err),
      },
    });
  }
}

async function handleStudioMessage(tabId: number, env: Envelope): Promise<void> {
  if (!isProtocolEnvelope(env) || env.ns !== PROTOCOL_NAMESPACE || env.from !== 'studio') return;

  switch (env.type) {
    case 'READY': {
      await saveAndBroadcast({ studioTabId: tabId, studioConnected: true });
      const waiters = readyWaiters.splice(0);
      for (const w of waiters) w(tabId);
      break;
    }
    case 'CAPTURE_STARTED': {
      const p = env.payload as ProtocolPayloads['CAPTURE_STARTED'];
      const nextState: CaptureSessionState =
        p.mode === 'record'
          ? state.captureState === 'listening'
            ? 'recording+listening'
            : 'recording'
          : state.captureState === 'recording'
            ? 'recording+listening'
            : 'listening';
      await saveAndBroadcast({ captureState: nextState, lastError: undefined });
      break;
    }
    case 'STATUS': {
      const s = env.payload as ProtocolPayloads['STATUS'];
      await saveAndBroadcast({
        captureState: s.state,
        elapsedSec: s.elapsedSec,
        levelDb: s.levelDb,
        silentWarning: s.silentWarning,
      });
      break;
    }
    case 'CAPTURE_SAVED': {
      const saved = env.payload as ProtocolPayloads['CAPTURE_SAVED'];
      await saveAndBroadcast({
        lastSavedMessage: `Saved to Captures inbox (${saved.durationSec.toFixed(1)} s${saved.silent ? ', silent' : ''})`,
      });
      break;
    }
    case 'CAPTURE_ERROR': {
      const err = env.payload as ProtocolPayloads['CAPTURE_ERROR'];
      await saveAndBroadcast({
        lastError: { code: err.code, message: err.message },
      });
      if (err.code === 'NEEDS_GESTURE') {
        await chrome.tabs.update(tabId, { active: true });
      }
      break;
    }
    case 'REQUEST_STREAM': {
      const req = env.payload as ProtocolPayloads['REQUEST_STREAM'];
      if (state.targetTabId !== undefined) {
        try {
          const streamId = await requestTabStreamId(state.targetTabId, tabId);
          postToStudio(
            tabId,
            createEnvelope('ext', 'CAPTURE_START', {
              streamId,
              mode: req.mode,
              source: {
                tabId: state.targetTabId,
                title: state.sourceTitle ?? 'Tab Audio',
                url: state.sourceUrl ?? '',
              },
            }),
          );
        } catch (err) {
          await saveAndBroadcast({
            lastError: {
              code: 'STREAM_FAILED',
              message: err instanceof Error ? err.message : String(err),
            },
          });
        }
      }
      break;
    }
    default:
      break;
  }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === 'synpler-studio') {
    const tabId = port.sender?.tab?.id;
    if (tabId === undefined) return;
    studioPorts.set(tabId, port);
    void saveAndBroadcast({ studioTabId: tabId, studioConnected: true });

    port.onMessage.addListener((msg: unknown) => {
      if (isProtocolEnvelope(msg)) {
        void handleStudioMessage(tabId, msg);
      }
    });

    port.onDisconnect.addListener(() => {
      if (studioPorts.get(tabId) === port) {
        studioPorts.delete(tabId);
      }
      if (studioPorts.size === 0) {
        void saveAndBroadcast({
          studioConnected: false,
          studioTabId: undefined,
          captureState: 'idle',
          elapsedSec: 0,
        });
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
      const cmd = raw as { type?: string; tabId?: number };
      void (async () => {
        await loadState();
        if (cmd.type === 'CMD_OPEN_STUDIO') {
          const existing = await findStudioTab();
          if (existing?.id !== undefined) {
            await chrome.tabs.update(existing.id, { active: true });
            if (existing.windowId !== undefined) {
              await chrome.windows.update(existing.windowId, { focused: true });
            }
          } else {
            await chrome.tabs.create({ url: getPrimaryStudioUrl(), active: true });
          }
        } else if (cmd.type === 'CMD_RECORD' && cmd.tabId !== undefined) {
          const tab = await chrome.tabs.get(cmd.tabId);
          await startCaptureCommand('record', tab);
        } else if (cmd.type === 'CMD_STOP_RECORD' && state.studioTabId !== undefined) {
          postToStudio(state.studioTabId, createEnvelope('ext', 'CAPTURE_STOP', {}));
        } else if (cmd.type === 'CMD_LISTEN_START' && cmd.tabId !== undefined) {
          const tab = await chrome.tabs.get(cmd.tabId);
          await startCaptureCommand('listen', tab);
        } else if (cmd.type === 'CMD_LISTEN_SAVE' && state.studioTabId !== undefined) {
          postToStudio(state.studioTabId, createEnvelope('ext', 'LISTEN_SAVE', {}));
        } else if (cmd.type === 'CMD_LISTEN_STOP' && state.studioTabId !== undefined) {
          postToStudio(state.studioTabId, createEnvelope('ext', 'LISTEN_STOP', {}));
        }
      })();
    });

    port.onDisconnect.addListener(() => {
      popupPorts.delete(port);
    });
  }
});

chrome.tabs.onRemoved.addListener((closedTabId) => {
  void loadState().then((cur) => {
    if (cur.targetTabId === closedTabId && cur.studioTabId !== undefined) {
      if (cur.captureState.includes('recording')) {
        postToStudio(cur.studioTabId, createEnvelope('ext', 'CAPTURE_STOP', {}));
      }
      if (cur.captureState.includes('listening')) {
        postToStudio(cur.studioTabId, createEnvelope('ext', 'LISTEN_STOP', {}));
      }
      void saveAndBroadcast({
        targetTabId: undefined,
        captureState: 'idle',
      });
    }
  });
});

chrome.runtime.onInstalled.addListener(() => {
  console.log(`[${PROTOCOL_NAMESPACE}] Synpler Capture extension installed`);
});
