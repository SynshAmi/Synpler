import type { StudioHandoffRequest } from './staged-capture.js';

export const PROTOCOL_NAMESPACE = 'synpler' as const;
export const PROTOCOL_VERSION = 1 as const;

export type CaptureMode = 'record' | 'listen';

export type CaptureErrorCode =
  | 'NO_STUDIO'
  | 'NEEDS_GESTURE'
  | 'STREAM_FAILED'
  | 'ALREADY_CAPTURING'
  | 'TAB_CLOSED'
  | 'MAX_DURATION'
  | 'UNSUPPORTED_PAGE'
  | 'STORAGE_FULL';

export type CaptureSessionState = 'idle' | 'recording' | 'listening' | 'recording+listening';

export interface CaptureSourceInfo {
  tabId: number;
  title: string;
  url: string;
}

export interface ProtocolPayloads {
  EXT_PRESENT: { extVersion: string };
  READY: { appVersion: string; projectOpen: boolean };
  CAPTURE_START: { streamId: string; mode: CaptureMode; source: CaptureSourceInfo };
  CAPTURE_STARTED: { mode: CaptureMode };
  RECORD_START: Record<string, never>;
  CAPTURE_STOP: Record<string, never>;
  LISTEN_SAVE: Record<string, never>;
  LISTEN_STOP: Record<string, never>;
  CAPTURE_SAVED: { assetId: string; durationSec: number; silent: boolean };
  STATUS: {
    state: CaptureSessionState;
    elapsedSec: number;
    levelDb: number;
    silentWarning: boolean;
  };
  REQUEST_STREAM: { mode: CaptureMode };
  CAPTURE_ERROR: { code: CaptureErrorCode; message: string };
  HANDOFF_IMPORT: StudioHandoffRequest;
}

export type MessageType = keyof ProtocolPayloads;

export type MessageSender = 'studio' | 'ext';

export interface Envelope<T extends MessageType = MessageType> {
  ns: typeof PROTOCOL_NAMESPACE;
  v: typeof PROTOCOL_VERSION;
  from: MessageSender;
  type: T;
  id?: string;
  payload: ProtocolPayloads[T];
}

const VALID_TYPES = new Set<string>([
  'EXT_PRESENT',
  'READY',
  'CAPTURE_START',
  'CAPTURE_STARTED',
  'RECORD_START',
  'CAPTURE_STOP',
  'LISTEN_SAVE',
  'LISTEN_STOP',
  'CAPTURE_SAVED',
  'STATUS',
  'REQUEST_STREAM',
  'CAPTURE_ERROR',
  'HANDOFF_IMPORT',
]);

export function createEnvelope<T extends MessageType>(
  from: MessageSender,
  type: T,
  payload: ProtocolPayloads[T],
  id?: string,
): Envelope<T> {
  return id !== undefined
    ? { ns: PROTOCOL_NAMESPACE, v: PROTOCOL_VERSION, from, type, id, payload }
    : { ns: PROTOCOL_NAMESPACE, v: PROTOCOL_VERSION, from, type, payload };
}

export function isProtocolEnvelope(data: unknown): data is Envelope {
  if (typeof data !== 'object' || data === null) return false;
  const record = data as Record<string, unknown>;
  return (
    record['ns'] === PROTOCOL_NAMESPACE &&
    record['v'] === PROTOCOL_VERSION &&
    (record['from'] === 'studio' || record['from'] === 'ext') &&
    typeof record['type'] === 'string' &&
    VALID_TYPES.has(record['type']) &&
    typeof record['payload'] === 'object' &&
    record['payload'] !== null
  );
}
