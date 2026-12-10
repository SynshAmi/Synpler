import {
  PROTOCOL_NAMESPACE,
  createEnvelope,
  isProtocolEnvelope,
  type CaptureMode,
  type CaptureSourceInfo,
  type Envelope,
  type MessageType,
  type ProtocolPayloads,
  type StudioHandoffRequest,
} from '@synpler/shared';

export type CaptureBridgeHandlers = {
  onCaptureStart: (payload: {
    streamId: string;
    mode: CaptureMode;
    source: CaptureSourceInfo;
  }) => void;
  onRecordStart: () => void;
  onCaptureStop: () => void;
  onListenSave: () => void;
  onListenStop: () => void;
  onExtPresent: () => void;
  onHandoffImport?: (req: StudioHandoffRequest) => void;
};

interface ChromeRuntimePort {
  postMessage: (msg: unknown) => void;
  onMessage: { addListener: (cb: (msg: unknown) => void) => void };
  onDisconnect: { addListener: (cb: () => void) => void };
}

interface ChromeGlobal {
  runtime?: {
    id?: string;
    connect?: (info: { name: string }) => ChromeRuntimePort;
  };
}

let initialized = false;
let currentHandlers: CaptureBridgeHandlers | null = null;
let directPort: ChromeRuntimePort | null = null;
let reconnectTimer: number | null = null;

function isExtensionPage(): boolean {
  if (typeof window === 'undefined') return false;
  const g = globalThis as unknown as { chrome?: ChromeGlobal };
  return (
    window.location.protocol === 'chrome-extension:' &&
    typeof g.chrome?.runtime?.connect === 'function'
  );
}

function dispatchExtEnvelope(env: Envelope): void {
  const h = currentHandlers;
  if (!h) return;

  switch (env.type) {
    case 'EXT_PRESENT':
      h.onExtPresent();
      sendToExtension('READY', { appVersion: '0.1.0', projectOpen: true });
      break;
    case 'CAPTURE_START':
      h.onCaptureStart(env.payload as ProtocolPayloads['CAPTURE_START']);
      break;
    case 'RECORD_START':
      h.onRecordStart();
      break;
    case 'CAPTURE_STOP':
      h.onCaptureStop();
      break;
    case 'LISTEN_SAVE':
      h.onListenSave();
      break;
    case 'LISTEN_STOP':
      h.onListenStop();
      break;
    case 'HANDOFF_IMPORT':
      h.onHandoffImport?.(env.payload as ProtocolPayloads['HANDOFF_IMPORT']);
      break;
    default:
      break;
  }
}

function connectDirectPort(): void {
  const g = globalThis as unknown as { chrome?: ChromeGlobal };
  const connectFn = g.chrome?.runtime?.connect;
  if (!connectFn) return;

  try {
    const port = connectFn({ name: 'synpler-studio' });
    directPort = port;

    port.onMessage.addListener((msg: unknown) => {
      if (!isProtocolEnvelope(msg)) return;
      if (msg.ns !== PROTOCOL_NAMESPACE || msg.from !== 'ext') return;
      dispatchExtEnvelope(msg);
    });

    port.onDisconnect.addListener(() => {
      if (directPort === port) {
        directPort = null;
      }
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
      }
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        if (currentHandlers) {
          connectDirectPort();
        }
      }, 400);
    });

    currentHandlers?.onExtPresent();
    sendToExtension('READY', { appVersion: '0.1.0', projectOpen: true });
  } catch {
    directPort = null;
  }
}

export function sendToExtension<T extends MessageType>(
  type: T,
  payload: ProtocolPayloads[T],
  id?: string,
): void {
  if (typeof window === 'undefined') return;
  const env = createEnvelope('studio', type, payload, id);
  if (isExtensionPage()) {
    if (!directPort) {
      connectDirectPort();
    }
    try {
      directPort?.postMessage(env);
    } catch {
      directPort = null;
    }
    return;
  }
  window.postMessage(env, window.location.origin);
}

export function initCaptureBridge(handlers: CaptureBridgeHandlers): void {
  currentHandlers = handlers;
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  if (isExtensionPage()) {
    connectDirectPort();
    return;
  }

  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    if (!isProtocolEnvelope(event.data)) return;
    const env: Envelope = event.data;
    if (env.ns !== PROTOCOL_NAMESPACE || env.from !== 'ext') return;
    dispatchExtEnvelope(env);
  });

  // Proactively announce READY in case EXT_PRESENT arrived before React mount
  sendToExtension('READY', { appVersion: '0.1.0', projectOpen: true });
}
