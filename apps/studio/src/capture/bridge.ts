import {
  PROTOCOL_NAMESPACE,
  createEnvelope,
  isProtocolEnvelope,
  type CaptureMode,
  type CaptureSourceInfo,
  type Envelope,
  type MessageType,
  type ProtocolPayloads,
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
};

let initialized = false;
let currentHandlers: CaptureBridgeHandlers | null = null;

export function sendToExtension<T extends MessageType>(
  type: T,
  payload: ProtocolPayloads[T],
  id?: string,
): void {
  if (typeof window === 'undefined') return;
  const env = createEnvelope('studio', type, payload, id);
  window.postMessage(env, window.location.origin);
}

export function initCaptureBridge(handlers: CaptureBridgeHandlers): void {
  currentHandlers = handlers;
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    if (!isProtocolEnvelope(event.data)) return;
    const env: Envelope = event.data;
    if (env.ns !== PROTOCOL_NAMESPACE || env.from !== 'ext') return;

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
      default:
        break;
    }
  });

  // Proactively announce READY in case EXT_PRESENT arrived before React mount
  sendToExtension('READY', { appVersion: '0.1.0', projectOpen: true });
}
