import { nanoid } from 'nanoid';
import type { CaptureMode, CaptureSessionState, CaptureSourceInfo } from '@synpler/shared';
import { getAudioContext } from '../audio/engine/context.js';
import { useJobsStore } from '../jobs/registry.js';
import { addAssetAction, openAssetInAudioTrackAction } from '../state/actions/project.js';
import { MAX_ASSET_DURATION_SEC, type Asset } from '../state/schema.js';
import { useStudioStore } from '../state/store.js';
import { enqueueSave } from '../storage/autosave.js';
import { readAssetBytes, writeAssetBytes, writePeaksBytes } from '../storage/opfs.js';
import {
  appendCaptureChunk,
  discardCaptureRecovery,
  finalizeCaptureSession,
  listCaptureRecoveries,
  openCaptureSession,
  recoverCaptureSession,
} from '../workers/capture-writer-client.js';
import { computePeaksInWorker, encodeWavInWorker } from '../workers/codec-client.js';
import { initCaptureBridge, sendToExtension } from './bridge.js';
import { executeStudioHandoff } from './handoff.js';

const SILENCE_DB_THRESHOLD = -60;
const SILENCE_WARNING_AFTER_SEC = 3.0;

type OnAssetCapturedCb = (assetId: string) => void;
let onAssetCapturedCb: OnAssetCapturedCb | null = null;

export function registerOnCaptureSaved(cb: OnAssetCapturedCb): void {
  onAssetCapturedCb = cb;
}

const loadedWorkletContexts = new WeakSet<AudioContext>();

async function ensureCaptureWorkletLoaded(ctx: AudioContext): Promise<void> {
  if (loadedWorkletContexts.has(ctx)) return;
  await ctx.audioWorklet.addModule('/worklets/capture.worklet.js');
  loadedWorkletContexts.add(ctx);
}

interface CaptureGraph {
  stream: MediaStream;
  sourceNode: MediaStreamAudioSourceNode;
  workletNode: AudioWorkletNode;
  monitorGain: GainNode;
  silentSink: GainNode;
  sourceInfo: CaptureSourceInfo;
  recording: boolean;
  listening: boolean;
  recordSessionId?: string;
  recordStartedMs?: number;
  maxDurationSec: number;
  silentStreakSec: number;
  lastLevelTickMs: number;
  lastLevelDb: number;
  silentWarning: boolean;
  stopping: boolean;
  statusTimer: ReturnType<typeof setInterval>;
}

class CaptureManager {
  private graph: CaptureGraph | null = null;
  private snapshotCounter = 0;
  private pendingSnapshots = new Map<
    number,
    (data: { left: Float32Array; right: Float32Array; frames: number; sampleRate: number }) => void
  >();
  private flushWaiters: Array<() => void> = [];
  private initDone = false;

  init(): void {
    if (this.initDone) return;
    this.initDone = true;
    initCaptureBridge({
      onExtPresent: () => {
        useStudioStore.getState().setUi({ extConnected: true });
      },
      onCaptureStart: ({ streamId, mode, source }) => {
        void this.startFromExtensionStreamId(streamId, mode, source);
      },
      onRecordStart: () => {
        void this.recordStartWhileListening();
      },
      onCaptureStop: () => {
        void this.stopRecording();
      },
      onListenSave: () => {
        void this.saveListenSnapshot();
      },
      onListenStop: () => {
        void this.stopListening();
      },
      onHandoffImport: (req) => {
        void executeStudioHandoff(req);
      },
    });
  }

  async checkRecoveriesOnStartup(): Promise<void> {
    const items = await listCaptureRecoveries();
    useStudioStore.getState().setUi({
      pendingCaptureRecoveries: items.map((m) => ({
        sessionId: m.sessionId,
        durationSec: m.framesWritten / m.sampleRate,
        startedAt: m.startedAt,
        title: m.source.title || 'Tab Capture',
      })),
    });
  }

  async recoverPendingCapture(sessionId: string): Promise<string | null> {
    const projectId = useStudioStore.getState().project.id;
    const finalized = await recoverCaptureSession(sessionId, projectId);
    if (!finalized) {
      await this.checkRecoveriesOnStartup();
      return null;
    }

    const asset = await this.finalizeAssetRegistration(finalized, 'Recovered Capture');
    await this.checkRecoveriesOnStartup();
    return asset.id;
  }

  async discardPendingCapture(sessionId: string): Promise<void> {
    await discardCaptureRecovery(sessionId);
    await this.checkRecoveriesOnStartup();
  }

  async startFromExtensionStreamId(
    streamId: string,
    mode: CaptureMode,
    source: CaptureSourceInfo,
  ): Promise<void> {
    if (this.graph) {
      sendToExtension('CAPTURE_ERROR', {
        code: 'ALREADY_CAPTURING',
        message: 'A capture session is already active.',
      });
      return;
    }

    const ctx = getAudioContext();
    if (ctx.state === 'suspended') {
      try {
        await Promise.race([
          ctx.resume(),
          new Promise((_, rej) => setTimeout(() => rej(new Error('AUTOPLAY_SUSPENDED')), 150)),
        ]);
      } catch {
        useStudioStore.getState().setUi({ captureNeedsGesture: { mode, source } });
        sendToExtension('CAPTURE_ERROR', {
          code: 'NEEDS_GESTURE',
          message: 'Click "Click to start capture" in Synpler Studio to allow audio capture.',
        });
        return;
      }
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          mandatory: {
            chromeMediaSource: 'tab',
            chromeMediaSourceId: streamId,
          },
        } as unknown as MediaTrackConstraints,
        video: false,
      });

      await this.startWithStream(stream, mode, source, { monitorAudio: true });
      sendToExtension('CAPTURE_STARTED', { mode });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      sendToExtension('CAPTURE_ERROR', {
        code: 'STREAM_FAILED',
        message: `Could not start tab audio capture: ${msg}`,
      });
    }
  }

  requestGestureResolvedCapture(): void {
    const pending = useStudioStore.getState().ui.captureNeedsGesture;
    if (!pending) return;
    void getAudioContext().resume().then(() => {
      useStudioStore.getState().setUi({ captureNeedsGesture: undefined });
      sendToExtension('REQUEST_STREAM', { mode: pending.mode });
    });
  }

  async startWithStream(
    stream: MediaStream,
    mode: CaptureMode,
    source: CaptureSourceInfo,
    opts: { monitorAudio?: boolean; maxDurationSec?: number } = {},
  ): Promise<void> {
    if (this.graph) {
      if (mode === 'record' && this.graph.listening && !this.graph.recording) {
        await this.recordStartWhileListening();
        return;
      }
      throw new Error('Capture session already active');
    }

    const ctx = getAudioContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    await ensureCaptureWorkletLoaded(ctx);

    const sourceNode = ctx.createMediaStreamSource(stream);
    const workletNode = new AudioWorkletNode(ctx, 'synpler-capture-processor', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 2,
      channelCountMode: 'explicit',
      outputChannelCount: [2],
    });
    const monitorGain = ctx.createGain();
    monitorGain.gain.value = opts.monitorAudio === false ? 0 : 1;
    const silentSink = ctx.createGain();
    silentSink.gain.value = 0;

    sourceNode.connect(workletNode);
    workletNode.connect(silentSink);
    silentSink.connect(ctx.destination);
    if (opts.monitorAudio !== false) {
      sourceNode.connect(monitorGain);
      monitorGain.connect(ctx.destination);
    }

    const g: CaptureGraph = {
      stream,
      sourceNode,
      workletNode,
      monitorGain,
      silentSink,
      sourceInfo: source,
      recording: mode === 'record',
      listening: mode === 'listen',
      maxDurationSec: opts.maxDurationSec ?? MAX_ASSET_DURATION_SEC,
      silentStreakSec: 0,
      lastLevelTickMs: performance.now(),
      lastLevelDb: -120,
      silentWarning: false,
      stopping: false,
      statusTimer: setInterval(() => this.emitStatusTick(), 250),
    };
    this.graph = g;

    if (mode === 'record') {
      await this.openRecordOnGraph(g);
    }

    workletNode.port.onmessage = (event: MessageEvent) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'chunk') {
        const samples = msg.samples as Int16Array;
        if (g.recordSessionId) {
          void appendCaptureChunk(g.recordSessionId, samples);
        }
      } else if (msg.type === 'flushed') {
        const waiters = this.flushWaiters.splice(0);
        for (const w of waiters) w();
      } else if (msg.type === 'snapshot') {
        const resolver = this.pendingSnapshots.get(msg.requestId as number);
        if (resolver) {
          this.pendingSnapshots.delete(msg.requestId as number);
          resolver({
            left: msg.left as Float32Array,
            right: msg.right as Float32Array,
            frames: msg.frames as number,
            sampleRate: msg.sampleRate as number,
          });
        }
      } else if (msg.type === 'level') {
        this.handleLevelUpdate(g, msg.peakDb as number);
      }
    };

    workletNode.port.postMessage({
      type: 'set-mode',
      recording: g.recording,
      listening: g.listening,
    });

    for (const track of stream.getAudioTracks()) {
      track.addEventListener('ended', () => {
        if (this.graph === g && !g.stopping) {
          void this.handleStreamEndedUnexpectedly();
        }
      });
    }

    this.syncUiState();
  }

  private async openRecordOnGraph(g: CaptureGraph): Promise<void> {
    const ctx = getAudioContext();
    const projectId = useStudioStore.getState().project.id;
    const sessionId = nanoid();
    const assetId = nanoid();
    g.recordSessionId = sessionId;
    g.recordStartedMs = performance.now();

    await openCaptureSession({
      sessionId,
      projectId,
      assetId,
      sampleRate: ctx.sampleRate,
      channels: 2,
      startedAt: new Date().toISOString(),
      source: {
        title: g.sourceInfo.title || 'Tab Capture',
        url: g.sourceInfo.url || '',
      },
    });
  }

  async recordStartWhileListening(): Promise<void> {
    const g = this.graph;
    if (!g || g.recording) return;
    await this.openRecordOnGraph(g);
    g.recording = true;
    g.workletNode.port.postMessage({
      type: 'set-mode',
      recording: true,
      listening: g.listening,
    });
    this.syncUiState();
    sendToExtension('CAPTURE_STARTED', { mode: 'record' });
  }

  private handleLevelUpdate(g: CaptureGraph, peakDb: number): void {
    const now = performance.now();
    const dt = Math.max(0, (now - g.lastLevelTickMs) / 1000);
    g.lastLevelTickMs = now;
    g.lastLevelDb = peakDb;

    if (peakDb < SILENCE_DB_THRESHOLD) {
      g.silentStreakSec += dt;
      if (g.silentStreakSec >= SILENCE_WARNING_AFTER_SEC) {
        g.silentWarning = true;
      }
    } else {
      g.silentStreakSec = 0;
      g.silentWarning = false;
    }

    if (g.recording && g.recordStartedMs !== undefined && !g.stopping) {
      const elapsedSec = (now - g.recordStartedMs) / 1000;
      if (elapsedSec >= g.maxDurationSec) {
        useStudioStore
          .getState()
          .setUi({ captureNotice: 'Capture reached the 10-minute maximum and was saved.' });
        void this.stopRecording();
      }
    }
  }

  private getSessionState(g: CaptureGraph | null): CaptureSessionState {
    if (!g) return 'idle';
    if (g.recording && g.listening) return 'recording+listening';
    if (g.recording) return 'recording';
    if (g.listening) return 'listening';
    return 'idle';
  }

  private emitStatusTick(): void {
    const g = this.graph;
    if (!g) return;
    const elapsedSec =
      g.recording && g.recordStartedMs !== undefined
        ? (performance.now() - g.recordStartedMs) / 1000
        : 0;
    const sessionState = this.getSessionState(g);

    useStudioStore.getState().setUi({
      captureSessionState: sessionState,
      captureSourceTitle: g.sourceInfo.title,
      captureSourceUrl: g.sourceInfo.url,
      captureElapsedSec: elapsedSec,
      captureLevelDb: g.lastLevelDb,
      captureSilentWarning: g.silentWarning,
    });

    sendToExtension('STATUS', {
      state: sessionState,
      elapsedSec,
      levelDb: g.lastLevelDb,
      silentWarning: g.silentWarning,
    });
  }

  private syncUiState(): void {
    const g = this.graph;
    const sessionState = this.getSessionState(g);
    useStudioStore.getState().setUi({
      captureSessionState: sessionState,
      captureSourceTitle: g?.sourceInfo.title,
      captureSourceUrl: g?.sourceInfo.url,
      captureElapsedSec:
        g?.recording && g.recordStartedMs !== undefined
          ? (performance.now() - g.recordStartedMs) / 1000
          : 0,
      captureLevelDb: g?.lastLevelDb ?? -120,
      captureSilentWarning: g?.silentWarning ?? false,
    });
  }

  private waitForFlush(g: CaptureGraph): Promise<void> {
    return new Promise((resolve) => {
      const timeout = setTimeout(resolve, 400);
      this.flushWaiters.push(() => {
        clearTimeout(timeout);
        resolve();
      });
      g.workletNode.port.postMessage({ type: 'flush' });
    });
  }

  private async handleStreamEndedUnexpectedly(): Promise<void> {
    const g = this.graph;
    if (!g) return;
    if (g.recording) {
      await this.stopRecording();
    }
    if (this.graph === g) {
      this.teardownGraph();
    }
  }

  async stopRecording(): Promise<string | null> {
    const g = this.graph;
    if (!g || !g.recording || !g.recordSessionId) return null;

    g.recording = false;
    g.stopping = true;
    const sessionId = g.recordSessionId;
    g.recordSessionId = undefined;
    g.recordStartedMs = undefined;

    g.workletNode.port.postMessage({
      type: 'set-mode',
      recording: false,
      listening: g.listening,
    });
    await this.waitForFlush(g);

    const finalized = await finalizeCaptureSession(sessionId);
    g.stopping = false;

    if (!g.listening) {
      this.teardownGraph();
    } else {
      this.syncUiState();
    }

    if (!finalized) return null;

    const asset = await this.finalizeAssetRegistration(finalized);
    sendToExtension('CAPTURE_SAVED', {
      assetId: asset.id,
      durationSec: asset.durationSec,
      silent: finalized.silent,
    });
    sendToExtension('STATUS', {
      state: this.getSessionState(this.graph),
      elapsedSec: 0,
      levelDb: -120,
      silentWarning: false,
    });
    return asset.id;
  }

  async stopListening(): Promise<void> {
    const g = this.graph;
    if (!g || !g.listening) return;
    g.listening = false;
    g.workletNode.port.postMessage({
      type: 'set-mode',
      recording: g.recording,
      listening: false,
    });
    if (!g.recording) {
      this.teardownGraph();
    } else {
      this.syncUiState();
    }
  }

  async saveListenSnapshot(): Promise<string | null> {
    const g = this.graph;
    if (!g || !g.listening) return null;

    const requestId = ++this.snapshotCounter;
    const snap = await new Promise<{
      left: Float32Array;
      right: Float32Array;
      frames: number;
      sampleRate: number;
    }>((resolve) => {
      const timeout = setTimeout(
        () =>
          resolve({
            left: new Float32Array(0),
            right: new Float32Array(0),
            frames: 0,
            sampleRate: getAudioContext().sampleRate,
          }),
        1000,
      );
      this.pendingSnapshots.set(requestId, (res) => {
        clearTimeout(timeout);
        resolve(res);
      });
      g.workletNode.port.postMessage({ type: 'snapshot', requestId });
    });

    if (snap.frames <= 0) return null;

    const jobId = useJobsStore.getState().startJob({
      kind: 'capture',
      label: 'Saving Listen Mode buffer',
      progress: 0.3,
    });

    try {
      const wavBytes = await encodeWavInWorker([snap.left, snap.right], snap.sampleRate, 16);
      const peaksBytes = await computePeaksInWorker([snap.left, snap.right]);

      let maxPeakAbs = 0;
      for (let i = 0; i < snap.left.length; i += 4) {
        const l = Math.abs(snap.left[i]!);
        const r = Math.abs(snap.right[i]!);
        if (l > maxPeakAbs) maxPeakAbs = l;
        if (r > maxPeakAbs) maxPeakAbs = r;
      }

      const projectId = useStudioStore.getState().project.id;
      const assetId = nanoid();
      await writeAssetBytes(projectId, assetId, 'wav', wavBytes);
      await writePeaksBytes(projectId, assetId, peaksBytes);

      const silent = maxPeakAbs < 0.001;
      const asset: Asset = {
        id: assetId,
        name: g.sourceInfo.title ? `${g.sourceInfo.title} (Last 30s)` : 'Listen Buffer (30s)',
        kind: 'capture',
        file: {
          name: `${assetId}.wav`,
          mime: 'audio/wav',
          bytes: wavBytes.byteLength,
        },
        durationSec: snap.frames / snap.sampleRate,
        sampleRate: snap.sampleRate,
        channels: 2,
        inbox: true,
        createdAt: new Date().toISOString(),
        origin: {
          capture: {
            title: g.sourceInfo.title || 'Tab Capture',
            url: g.sourceInfo.url || '',
            startedAt: new Date().toISOString(),
            silent,
          },
        },
      };

      addAssetAction(asset, false);
      onAssetCapturedCb?.(asset.id);
      sendToExtension('CAPTURE_SAVED', {
        assetId: asset.id,
        durationSec: asset.durationSec,
        silent,
      });
      useJobsStore.getState().completeJob(jobId, {
        actionLabel: 'Open in Audio Track',
        onAction: () => openAssetInAudioTrackAction(asset.id),
      });
      return asset.id;
    } catch (err) {
      useJobsStore.getState().failJob(
        jobId,
        'Failed to save Listen Mode capture',
        err instanceof Error ? err.message : String(err),
      );
      return null;
    }
  }

  private async finalizeAssetRegistration(
    finalized: NonNullable<Awaited<ReturnType<typeof finalizeCaptureSession>>>,
    fallbackTitle = 'Tab Capture',
  ): Promise<Asset> {
    const rawWav = await readAssetBytes(finalized.projectId, finalized.assetId, 'wav');
    if (rawWav) {
      try {
        const wavCopy = new Uint8Array(rawWav.byteLength);
        wavCopy.set(rawWav);
        const decoded = await getAudioContext().decodeAudioData(wavCopy.buffer);
        const chs: Float32Array[] = [];
        for (let i = 0; i < Math.min(2, decoded.numberOfChannels); i++) {
          chs.push(decoded.getChannelData(i));
        }
        const peaksBytes = await computePeaksInWorker(chs);
        await writePeaksBytes(finalized.projectId, finalized.assetId, peaksBytes);
      } catch {
        // Non-fatal; Lab will decode on demand if peaks missing
      }
    }

    const baseTitle = finalized.source.title || fallbackTitle;
    const asset: Asset = {
      id: finalized.assetId,
      name: baseTitle,
      kind: 'capture',
      file: {
        name: finalized.fileName,
        mime: 'audio/wav',
        bytes: finalized.bytes,
      },
      durationSec: finalized.durationSec,
      sampleRate: finalized.sampleRate,
      channels: finalized.channels,
      inbox: true,
      createdAt: new Date().toISOString(),
      origin: {
        capture: {
          title: baseTitle,
          url: finalized.source.url || '',
          startedAt: finalized.startedAt,
          silent: finalized.silent,
        },
      },
    };

    addAssetAction(asset, false);
    await enqueueSave(useStudioStore.getState().project);
    onAssetCapturedCb?.(asset.id);
    return asset;
  }

  private teardownGraph(): void {
    const g = this.graph;
    if (!g) return;
    this.graph = null;
    clearInterval(g.statusTimer);
    try {
      g.sourceNode.disconnect();
      g.workletNode.disconnect();
      g.monitorGain.disconnect();
      g.silentSink.disconnect();
    } catch {
      // Ignore
    }
    for (const t of g.stream.getTracks()) {
      t.stop();
    }
    this.syncUiState();
  }
}

export const captureManager = new CaptureManager();
