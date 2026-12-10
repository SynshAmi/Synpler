import {
  computeWaveformBars,
  type RecordingPhase,
  type SanitizedMusicAnalysis,
  type StagedCaptureResult,
} from '@synpler/shared';
import { readStagedCaptureWav } from '../lib/staged-opfs.js';

const MAX_CAPTURE_SEC = 600;
const SILENCE_DB_THRESHOLD = -60;
const SILENCE_WARNING_AFTER_SEC = 3.0;
const LIVE_BAR_COUNT = 32;

interface WriterResult {
  captureId: string;
  bytes: number;
  framesWritten: number;
  durationSec: number;
  sampleRate: number;
  channels: 1 | 2;
  silent: boolean;
}

class StagedWriterClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (val: unknown) => void; reject: (err: Error) => void }
  >();

  private getWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker(new URL('./staged-writer.worker.ts', import.meta.url), {
        type: 'module',
      });
      this.worker.onmessage = (e: MessageEvent) => {
        const msg = e.data as { id?: number; ok?: boolean; result?: unknown; framesWritten?: number; error?: string };
        if (!msg || typeof msg.id !== 'number') return;
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        if (msg.ok === false) {
          entry.reject(new Error(msg.error || 'Staged writer worker error'));
        } else {
          entry.resolve(msg.result ?? msg.framesWritten ?? true);
        }
      };
    }
    return this.worker;
  }

  private call<T>(payload: Record<string, unknown>, transfer: Transferable[] = []): Promise<T> {
    const id = this.nextId++;
    const w = this.getWorker();
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (val: unknown) => void,
        reject,
      });
      w.postMessage({ ...payload, id }, transfer);
    });
  }

  open(captureId: string, sampleRate: number, channels: 1 | 2 = 2): Promise<void> {
    return this.call({ action: 'open', captureId, sampleRate, channels });
  }

  append(captureId: string, samples: Int16Array): Promise<number> {
    return this.call({ action: 'append', captureId, samples }, [samples.buffer]);
  }

  finalize(captureId: string): Promise<WriterResult> {
    return this.call({ action: 'finalize', captureId });
  }

  discard(captureId: string): Promise<void> {
    return this.call({ action: 'discard', captureId });
  }
}

const writer = new StagedWriterClient();

interface ActiveOffscreenCapture {
  captureId: string;
  tabId: number;
  title: string;
  url: string;
  phase: Extract<RecordingPhase, 'countdown' | 'recording'>;
  countdownLeft: number;
  startedAt: string;
  recordStartedMs?: number;
  stream: MediaStream;
  ctx: AudioContext;
  sourceNode: MediaStreamAudioSourceNode;
  workletNode: AudioWorkletNode;
  monitorGain: GainNode;
  silentSink: GainNode;
  levelDb: number;
  liveWaveBars: number[];
  silentStreakSec: number;
  lastLevelMs: number;
  silentWarning: boolean;
  stopping: boolean;
  countdownTimer?: number;
  tickTimer?: number;
  writeChain: Promise<unknown>;
  flushResolvers: Array<() => void>;
}

let active: ActiveOffscreenCapture | null = null;
let bgPort: chrome.runtime.Port | null = null;

function ensureBgPort(): chrome.runtime.Port {
  if (bgPort) return bgPort;
  const p = chrome.runtime.connect({ name: 'synpler-offscreen' });
  p.onMessage.addListener((raw: unknown) => {
    const cmd = raw as {
      type?: string;
      captureId?: string;
      streamId?: string;
      tabId?: number;
      title?: string;
      url?: string;
      countdownSec?: number;
    };
    if (!cmd?.type) return;
    if (cmd.type === 'OFFSCREEN_START' && cmd.streamId && cmd.captureId && cmd.tabId !== undefined) {
      void startCaptureSession({
        captureId: cmd.captureId,
        streamId: cmd.streamId,
        tabId: cmd.tabId,
        title: cmd.title ?? 'Browser Tab',
        url: cmd.url ?? '',
        countdownSec: cmd.countdownSec ?? 3,
      });
    } else if (cmd.type === 'OFFSCREEN_STOP') {
      void stopCaptureSession(false);
    } else if (cmd.type === 'OFFSCREEN_CANCEL') {
      void stopCaptureSession(true);
    } else if (cmd.type === 'OFFSCREEN_PING') {
      emitLiveState();
    }
  });
  p.onDisconnect.addListener(() => {
    if (bgPort === p) bgPort = null;
    if (active) {
      setTimeout(() => {
        ensureBgPort();
        emitLiveState();
      }, 250);
    }
  });
  bgPort = p;
  return p;
}

function sendBg(msg: unknown): void {
  try {
    ensureBgPort().postMessage(msg);
  } catch {
    // Ignore transient port reconnect
  }
}

function dbToNormalizedBar(db: number): number {
  if (!Number.isFinite(db) || db <= -65) return 0.05;
  return Number(Math.max(0.06, Math.min(1, (db + 65) / 65)).toFixed(3));
}

function emitLiveState(): void {
  if (!active) {
    sendBg({ type: 'OFFSCREEN_IDLE' });
    return;
  }
  const elapsedSec =
    active.phase === 'recording' && active.recordStartedMs !== undefined
      ? Math.max(0, (performance.now() - active.recordStartedMs) / 1000)
      : 0;
  sendBg({
    type: 'OFFSCREEN_STATE',
    state: {
      phase: active.phase,
      countdownLeft: active.phase === 'countdown' ? active.countdownLeft : undefined,
      targetTabId: active.tabId,
      sourceTitle: active.title,
      sourceUrl: active.url,
      elapsedSec,
      levelDb: active.levelDb,
      liveWaveBars: active.liveWaveBars,
      silentWarning: active.silentWarning,
    },
  });
}

async function analyzeWithEssentiaWorker(
  pcmMono: Float32Array,
  sampleRate: number,
): Promise<SanitizedMusicAnalysis> {
  return new Promise<SanitizedMusicAnalysis>((resolve) => {
    let settled = false;
    let worker: Worker | null = null;
    const finish = (out: SanitizedMusicAnalysis) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker?.terminate();
      resolve(out);
    };

    const timer = window.setTimeout(() => {
      finish({ note: 'Audio analysis timed out — playback is ready.' });
    }, 15_000);

    try {
      const workerUrl = chrome.runtime.getURL('workers/analysis.worker.js');
      worker = new Worker(workerUrl, { type: 'module' });
      const id = `an-${Date.now()}`;
      worker.onmessage = (ev: MessageEvent) => {
        const data = ev.data as {
          type?: string;
          id?: string;
          ok?: boolean;
          result?: SanitizedMusicAnalysis;
          error?: string;
        };
        if (data?.type !== 'synpler:analyze-result' || data.id !== id) return;
        if (data.ok && data.result) {
          finish(data.result);
        } else {
          finish({ note: data.error || 'Could not detect tempo or key reliably.' });
        }
      };
      worker.onerror = () => {
        finish({ note: 'Analysis unavailable — audio preview is ready.' });
      };
      const copy = new Float32Array(pcmMono);
      worker.postMessage({ type: 'synpler:analyze', id, pcmMono: copy, sampleRate }, [
        copy.buffer,
      ]);
    } catch {
      finish({ note: 'Analysis unavailable — audio preview is ready.' });
    }
  });
}

async function startCaptureSession(params: {
  captureId: string;
  streamId: string;
  tabId: number;
  title: string;
  url: string;
  countdownSec: number;
}): Promise<void> {
  if (active) {
    sendBg({
      type: 'OFFSCREEN_ERROR',
      code: 'ALREADY_CAPTURING',
      message: 'A recording session is already active.',
    });
    return;
  }

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: params.streamId,
        },
      } as unknown as MediaTrackConstraints,
      video: false,
    });
  } catch (err) {
    sendBg({
      type: 'OFFSCREEN_ERROR',
      code: 'STREAM_FAILED',
      message: `Could not access tab audio: ${err instanceof Error ? err.message : String(err)}`,
    });
    return;
  }

  const ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
  if (ctx.state === 'suspended') {
    await ctx.resume().catch(() => {});
  }

  try {
    await ctx.audioWorklet.addModule(chrome.runtime.getURL('worklets/capture.worklet.js'));
  } catch (err) {
    stream.getTracks().forEach((t) => t.stop());
    await ctx.close().catch(() => {});
    sendBg({
      type: 'OFFSCREEN_ERROR',
      code: 'STREAM_FAILED',
      message: `Failed loading audio worklet: ${err instanceof Error ? err.message : String(err)}`,
    });
    return;
  }

  const sourceNode = ctx.createMediaStreamSource(stream);
  const workletNode = new AudioWorkletNode(ctx, 'synpler-capture-processor', {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    channelCount: 2,
    channelCountMode: 'explicit',
    outputChannelCount: [2],
  });
  const monitorGain = ctx.createGain();
  monitorGain.gain.value = 1;
  const silentSink = ctx.createGain();
  silentSink.gain.value = 0;

  sourceNode.connect(workletNode);
  workletNode.connect(silentSink);
  silentSink.connect(ctx.destination);
  // Keep tab audio audible to the user while capturing
  sourceNode.connect(monitorGain);
  monitorGain.connect(ctx.destination);

  const initialBars = new Array<number>(LIVE_BAR_COUNT).fill(0.05);
  const session: ActiveOffscreenCapture = {
    captureId: params.captureId,
    tabId: params.tabId,
    title: params.title,
    url: params.url,
    phase: params.countdownSec > 0 ? 'countdown' : 'recording',
    countdownLeft: Math.max(0, Math.round(params.countdownSec)),
    startedAt: new Date().toISOString(),
    stream,
    ctx,
    sourceNode,
    workletNode,
    monitorGain,
    silentSink,
    levelDb: -120,
    liveWaveBars: initialBars,
    silentStreakSec: 0,
    lastLevelMs: performance.now(),
    silentWarning: false,
    stopping: false,
    writeChain: Promise.resolve(),
    flushResolvers: [],
  };
  active = session;

  workletNode.port.onmessage = (event: MessageEvent) => {
    const msg = event.data as {
      type?: string;
      samples?: Int16Array;
      peakDb?: number;
    };
    if (!msg || !msg.type) return;

    if (msg.type === 'chunk' && msg.samples && session.phase === 'recording' && !session.stopping) {
      const chunk = msg.samples;
      session.writeChain = session.writeChain
        .then(() => writer.append(session.captureId, chunk))
        .catch(() => {});
    } else if (msg.type === 'flushed') {
      const list = session.flushResolvers.splice(0);
      for (const fn of list) fn();
    } else if (msg.type === 'level' && typeof msg.peakDb === 'number') {
      const now = performance.now();
      const dt = Math.max(0, (now - session.lastLevelMs) / 1000);
      session.lastLevelMs = now;
      session.levelDb = msg.peakDb;

      if (session.phase === 'recording' && !session.stopping) {
        session.liveWaveBars = [...session.liveWaveBars.slice(1), dbToNormalizedBar(msg.peakDb)];
        if (msg.peakDb < SILENCE_DB_THRESHOLD) {
          session.silentStreakSec += dt;
          if (session.silentStreakSec >= SILENCE_WARNING_AFTER_SEC) {
            session.silentWarning = true;
          }
        } else {
          session.silentStreakSec = 0;
          session.silentWarning = false;
        }

        if (
          session.recordStartedMs !== undefined &&
          (now - session.recordStartedMs) / 1000 >= MAX_CAPTURE_SEC
        ) {
          void stopCaptureSession(false);
        }
      }
    }
  };

  for (const track of stream.getAudioTracks()) {
    track.addEventListener('ended', () => {
      if (active === session && !session.stopping) {
        void stopCaptureSession(session.phase === 'countdown');
      }
    });
  }

  const beginRecording = async () => {
    if (active !== session || session.stopping) return;
    await writer.open(session.captureId, ctx.sampleRate, 2);
    if (active !== session || session.stopping) {
      await writer.discard(session.captureId).catch(() => {});
      return;
    }
    session.phase = 'recording';
    session.countdownLeft = 0;
    session.startedAt = new Date().toISOString();
    session.recordStartedMs = performance.now();
    session.lastLevelMs = performance.now();
    session.silentStreakSec = 0;
    session.silentWarning = false;
    workletNode.port.postMessage({ type: 'set-mode', recording: true, listening: false });
    emitLiveState();
  };

  session.tickTimer = window.setInterval(() => {
    if (active === session && session.phase === 'recording' && !session.stopping) {
      emitLiveState();
    }
  }, 200);

  if (session.phase === 'countdown') {
    emitLiveState();
    session.countdownTimer = window.setInterval(() => {
      if (active !== session || session.stopping) return;
      if (session.countdownLeft > 1) {
        session.countdownLeft -= 1;
        emitLiveState();
      } else {
        if (session.countdownTimer !== undefined) {
          clearInterval(session.countdownTimer);
          session.countdownTimer = undefined;
        }
        void beginRecording();
      }
    }, 850);
  } else {
    await beginRecording();
  }
}

async function teardownNodes(session: ActiveOffscreenCapture): Promise<void> {
  if (session.countdownTimer !== undefined) clearInterval(session.countdownTimer);
  if (session.tickTimer !== undefined) clearInterval(session.tickTimer);
  try {
    session.sourceNode.disconnect();
    session.workletNode.disconnect();
    session.monitorGain.disconnect();
    session.silentSink.disconnect();
  } catch {
    // Ignore
  }
  for (const track of session.stream.getTracks()) {
    track.stop();
  }
}

async function stopCaptureSession(cancelOnly: boolean): Promise<void> {
  const session = active;
  if (!session || session.stopping) return;
  session.stopping = true;

  if (cancelOnly || session.phase === 'countdown') {
    active = null;
    await teardownNodes(session);
    await session.ctx.close().catch(() => {});
    await writer.discard(session.captureId).catch(() => {});
    sendBg({ type: 'OFFSCREEN_CANCELLED' });
    return;
  }

  session.workletNode.port.postMessage({ type: 'set-mode', recording: false, listening: false });
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 400);
    session.flushResolvers.push(() => {
      clearTimeout(timer);
      resolve();
    });
    session.workletNode.port.postMessage({ type: 'flush' });
  });

  await session.writeChain;
  await teardownNodes(session);

  let finalized: WriterResult;
  try {
    finalized = await writer.finalize(session.captureId);
  } catch (err) {
    active = null;
    await session.ctx.close().catch(() => {});
    sendBg({
      type: 'OFFSCREEN_ERROR',
      code: 'STREAM_FAILED',
      message: `Failed finalizing recording: ${err instanceof Error ? err.message : String(err)}`,
    });
    return;
  }

  if (finalized.framesWritten <= 0 || finalized.durationSec < 0.05) {
    active = null;
    await session.ctx.close().catch(() => {});
    sendBg({
      type: 'OFFSCREEN_ERROR',
      code: 'STREAM_FAILED',
      message: 'Recording stopped before audio frames were captured.',
    });
    return;
  }

  let waveformBars = session.liveWaveBars;
  let sanitized: SanitizedMusicAnalysis = { note: 'Audio ready.' };
  let analysisStatus: 'done' | 'failed' = 'done';

  try {
    const wavBytes = await readStagedCaptureWav(session.captureId);
    if (wavBytes) {
      const copy = new Uint8Array(wavBytes.byteLength);
      copy.set(wavBytes);
      const decoded = await session.ctx.decodeAudioData(copy.buffer);
      const left = decoded.getChannelData(0);
      const right = decoded.numberOfChannels >= 2 ? decoded.getChannelData(1) : left;
      waveformBars = computeWaveformBars(left, right, 96);

      const mono = new Float32Array(left.length);
      if (decoded.numberOfChannels >= 2) {
        for (let i = 0; i < left.length; i++) mono[i] = 0.5 * (left[i]! + right[i]!);
      } else {
        mono.set(left);
      }
      sanitized = await analyzeWithEssentiaWorker(mono, decoded.sampleRate);
    }
  } catch {
    analysisStatus = 'failed';
    sanitized = { note: 'Could not analyse recording — audio preview is ready.' };
  }

  await session.ctx.close().catch(() => {});
  active = null;

  const result: StagedCaptureResult = {
    captureId: session.captureId,
    title: session.title,
    url: session.url,
    startedAt: session.startedAt,
    durationSec: finalized.durationSec,
    sampleRate: finalized.sampleRate,
    channels: finalized.channels,
    bytes: finalized.bytes,
    silent: finalized.silent,
    waveformBars,
    bpm: sanitized.bpm,
    bpmConfidence: sanitized.bpmConfidence,
    key: sanitized.key,
    scale: sanitized.scale,
    keyStrength: sanitized.keyStrength,
    analysisStatus,
    analysisNote: sanitized.note,
  };

  sendBg({ type: 'OFFSCREEN_COMPLETED', result });
}

chrome.runtime.onMessage.addListener((msg: unknown) => {
  const m = msg as {
    target?: string;
    type?: string;
    captureId?: string;
    streamId?: string;
    tabId?: number;
    title?: string;
    url?: string;
    countdownSec?: number;
  } | null;
  if (!m || m.target !== 'offscreen') return;

  if (m.type === 'OFFSCREEN_START' && m.streamId && m.captureId && m.tabId !== undefined) {
    ensureBgPort();
    void startCaptureSession({
      captureId: m.captureId,
      streamId: m.streamId,
      tabId: m.tabId,
      title: m.title ?? 'Browser Tab',
      url: m.url ?? '',
      countdownSec: m.countdownSec ?? 3,
    });
  } else if (m.type === 'OFFSCREEN_STOP') {
    void stopCaptureSession(false);
  } else if (m.type === 'OFFSCREEN_CANCEL') {
    void stopCaptureSession(true);
  } else if (m.type === 'OFFSCREEN_PING') {
    ensureBgPort();
    emitLiveState();
  }
});

ensureBgPort();
