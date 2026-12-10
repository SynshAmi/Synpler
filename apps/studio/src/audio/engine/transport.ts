import type { Asset, Project } from '../../state/schema.js';
import { useStudioStore } from '../../state/store.js';
import { loadSettings } from '../../storage/settings.js';
import { mapPlayedBeatsToTimelineBeat, sliceLoopPlaybackSegments } from '../dsp/daw-helpers.js';
import { beatsToSec, dbToGain, secToBeats } from '../dsp/time.js';
import { bufferCache, buildBufferLookupForProject } from './buffer-cache.js';
import { ensureAudioContextRunning, getAudioContext, getToneContext } from './context.js';
import {
  buildDawGraph,
  collectDawAssetRefs,
  isTrackAudible,
  scheduleDaw,
  type DawGraph,
  type ScheduledSourceHandle,
} from './graph.js';
import { LabPlayer } from './lab-player.js';
import { createMasterChain, type MasterChainNodes } from './master.js';
import { triggerMetronomeClick } from './metronome.js';
import { loadPianoSampleBuffers } from './midi-instruments.js';
import { stopAllSamplerVoices } from './sampler-engine.js';
import { samplerTransport } from './sampler-transport.js';
import { sequencerTransport } from './sequencer-transport.js';
import { midiTransport } from './midi-transport.js';

const LOOKAHEAD_SEC = 2.0;
const REFRESH_MS = 250;

class TransportEngine {
  private moduleMaster: MasterChainNodes | null = null;
  private previewSource: AudioBufferSourceNode | null = null;
  private labPlayer = new LabPlayer();

  private dawGraph: DawGraph | null = null;
  private storeUnsub: (() => void) | null = null;
  private activeHandles: ScheduledSourceHandle[] = [];
  private pianoBuffers: Map<number, AudioBuffer> | undefined;
  private schedulerTimer: ReturnType<typeof setInterval> | null = null;
  private rafId: number | null = null;

  private playOriginBeat = 0;
  private anchorCtxTime = 0;
  private anchorBeat = 0;
  private scheduledPlayedBeats = 0;
  private lastLoopState = { enabled: false, startBeat: 0, endBeat: 0 };
  private isPlaying = false;

  // Test-only master tap for playback/export parity tests (04-ENGINEERING.md §5.3)
  private tapNode: AudioWorkletNode | null = null;
  private tapLeft: Float32Array[] = [];
  private tapRight: Float32Array[] = [];
  private tapStopResolve: (() => void) | null = null;

  private tapPendingStart = false;
  private externalStopHandlers = new Set<() => void>();

  registerExternalStopHandler(fn: () => void): () => void {
    this.externalStopHandlers.add(fn);
    return () => {
      this.externalStopHandlers.delete(fn);
    };
  }

  private stopExternalPlayers(): void {
    for (const fn of this.externalStopHandlers) {
      fn();
    }
  }

  async resetForTest(): Promise<void> {
    this.pause();
    this.labPlayer.stop(0);
    samplerTransport.stop();
    sequencerTransport.stop();
    midiTransport.stop();
    stopAllSamplerVoices(0);
    this.seek(0);
    this.stopPreview();
    if (this.moduleMaster) {
      this.moduleMaster.dispose();
      this.moduleMaster = null;
    }
    this.tapNode?.disconnect();
    this.tapNode = null;
    this.tapPendingStart = false;
  }

  private async ensureTapNode(ctx: AudioContext): Promise<AudioNode> {
    const testHook = (window as unknown as Record<string, unknown>)['__SYNPLER_TEST__'];
    if (!testHook) return ctx.destination;

    if (!this.tapNode) {
      await ctx.audioWorklet.addModule('/worklets/tap.worklet.js');
      this.tapNode = new AudioWorkletNode(ctx, 'synpler-tap-processor');
      const muteSink = ctx.createGain();
      muteSink.gain.value = 0;
      this.tapNode.connect(muteSink);
      muteSink.connect(ctx.destination);
      this.tapNode.port.onmessage = (e) => {
        if (e.data.type === 'block') {
          this.tapLeft.push(e.data.left);
          this.tapRight.push(e.data.right);
        } else if (e.data.type === 'stopped') {
          this.tapStopResolve?.();
          this.tapStopResolve = null;
        }
      };
    }
    return this.tapNode;
  }

  private flushTapStart(): void {
    if (this.tapPendingStart && this.tapNode) {
      this.tapPendingStart = false;
      this.tapNode.port.postMessage('start');
    }
  }

  startTestTap(): void {
    this.tapLeft = [];
    this.tapRight = [];
    this.tapPendingStart = true;
  }

  async stopTestTap(): Promise<{ left: Float32Array; right: Float32Array; sampleRate: number }> {
    const ctx = getAudioContext();
    if (!this.tapNode) {
      return { left: new Float32Array(0), right: new Float32Array(0), sampleRate: ctx.sampleRate };
    }
    await new Promise<void>((resolve) => {
      this.tapStopResolve = resolve;
      this.tapNode!.port.postMessage('stop');
    });
    const total = this.tapLeft.reduce((sum, c) => sum + c.length, 0);
    const left = new Float32Array(total);
    const right = new Float32Array(total);
    let off = 0;
    for (let i = 0; i < this.tapLeft.length; i++) {
      left.set(this.tapLeft[i]!, off);
      right.set(this.tapRight[i]!, off);
      off += this.tapLeft[i]!.length;
    }
    return { left, right, sampleRate: ctx.sampleRate };
  }

  private async ensureModuleMaster(): Promise<MasterChainNodes> {
    const ctx = await ensureAudioContextRunning();
    const out = await this.ensureTapNode(ctx);
    if (!this.moduleMaster) {
      const masterDb = useStudioStore.getState().project.daw.masterGainDb;
      this.moduleMaster = createMasterChain(ctx, getToneContext(), masterDb, out, {
        withLiveBuses: true,
      });
    }
    return this.moduleMaster;
  }

  async getModuleBuses(): Promise<{ moduleBus: GainNode; metronomeBus?: GainNode }> {
    const master = await this.ensureModuleMaster();
    this.flushTapStart();
    return { moduleBus: master.moduleBus, metronomeBus: master.metronomeBus };
  }

  async previewAsset(projectId: string, asset: Asset): Promise<void> {
    this.stopPreview();
    const master = await this.ensureModuleMaster();
    const ctx = getAudioContext();
    const buf = await bufferCache.getBuffer(projectId, asset);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(master.moduleBus);
    src.onended = () => {
      if (this.previewSource === src) {
        this.previewSource = null;
        useStudioStore.getState().setUi({ previewAssetId: undefined });
      }
    };
    this.previewSource = src;
    useStudioStore.getState().setUi({ previewAssetId: asset.id });
    src.start(ctx.currentTime);
  }

  stopPreview(): void {
    if (this.previewSource) {
      try {
        this.previewSource.stop();
      } catch {
        // Ignore
      }
      this.previewSource.disconnect();
      this.previewSource = null;
    }
    useStudioStore.getState().setUi({ previewAssetId: undefined });
  }

  async play(): Promise<void> {
    if (this.isPlaying) return;
    const store = useStudioStore.getState();
    const { project, ui } = store;

    if (this.labPlayer.isPlaying()) this.labPlayer.pause();
    if (samplerTransport.isPlaying()) samplerTransport.stop();
    if (sequencerTransport.isPlaying()) sequencerTransport.stop();
    if (midiTransport.isPlaying()) midiTransport.stop();
    this.stopPreview();

    const ctx = await ensureAudioContextRunning();
    const out = await this.ensureTapNode(ctx);

    // Pre-decode referenced buffers
    const needed = collectDawAssetRefs(project);
    bufferCache.pinAssets(project.id, needed.map((n) => n.assetId));
    const lookup = await buildBufferLookupForProject(project.id, project.assets, needed);
    const hasPianoPattern = Object.values(project.daw.patternClips ?? {}).some((pc) => {
      if (pc.kind !== 'midi') return false;
      const tr = project.daw.tracks[pc.trackId];
      const mc = project.midi.clips[pc.refId];
      return (tr?.instrument ?? mc?.instrument) === 'piano';
    });
    if (hasPianoPattern) {
      this.pianoBuffers = await loadPianoSampleBuffers(ctx);
    }

    this.cleanupDawGraph();
    this.dawGraph = buildDawGraph(ctx, getToneContext(), project, out, {
      withLiveBuses: true,
    });
    this.storeUnsub = useStudioStore.subscribe((state, prev) => {
      if (state.project !== prev.project) {
        this.syncLiveMix(state.project);
      }
    });

    this.flushTapStart();
    this.playOriginBeat = ui.transportBeat;
    this.anchorBeat = ui.transportBeat;
    this.anchorCtxTime = ctx.currentTime + 0.08;
    this.scheduledPlayedBeats = 0;
    this.lastLoopState = {
      enabled: Boolean(project.daw.loopRegion.enabled),
      startBeat: project.daw.loopRegion.startBeat,
      endBeat: project.daw.loopRegion.endBeat,
    };
    this.isPlaying = true;
    store.setUi({ transportPlaying: true });

    const pump = () => {
      if (!this.isPlaying || !this.dawGraph) return;
      const curProject = useStudioStore.getState().project;
      const now = ctx.currentTime;
      const loopRegion = curProject.daw.loopRegion;
      const loopChanged =
        Boolean(loopRegion.enabled) !== this.lastLoopState.enabled ||
        Math.abs(loopRegion.startBeat - this.lastLoopState.startBeat) > 1e-6 ||
        Math.abs(loopRegion.endBeat - this.lastLoopState.endBeat) > 1e-6;

      if (loopChanged) {
        const curPlayed = secToBeats(Math.max(0, now - this.anchorCtxTime), curProject.bpm);
        const currentTimelineBeat = mapPlayedBeatsToTimelineBeat({
          startOriginBeat: this.anchorBeat,
          playedBeats: curPlayed,
          loopActive: this.lastLoopState.enabled,
          loopStart: this.lastLoopState.startBeat,
          loopEnd: this.lastLoopState.endBeat,
        });
        for (const h of this.activeHandles) {
          h.stop();
        }
        this.activeHandles = [];
        this.anchorBeat = currentTimelineBeat;
        this.anchorCtxTime = now + 0.03;
        this.scheduledPlayedBeats = 0;
        this.lastLoopState = {
          enabled: Boolean(loopRegion.enabled),
          startBeat: loopRegion.startBeat,
          endBeat: loopRegion.endBeat,
        };
      }

      const playedNow = secToBeats(Math.max(0, now - this.anchorCtxTime), curProject.bpm);
      const lookaheadBeats = secToBeats(LOOKAHEAD_SEC, curProject.bpm);
      const untilPlayed = playedNow + lookaheadBeats;

      if (untilPlayed > this.scheduledPlayedBeats) {
        const segments = sliceLoopPlaybackSegments({
          startOriginBeat: this.anchorBeat,
          fromPlayedBeat: this.scheduledPlayedBeats,
          untilPlayedBeat: untilPlayed,
          loopActive: Boolean(loopRegion.enabled),
          loopStart: loopRegion.startBeat,
          loopEnd: loopRegion.endBeat,
        });
        for (const seg of segments) {
          const startAt = this.anchorCtxTime + beatsToSec(seg.playedStartOffset, curProject.bpm);
          this.scheduleWindow(lookup, seg.fromBeat, seg.untilBeat, startAt);
        }
        this.scheduledPlayedBeats = untilPlayed;
      }
    };

    pump();
    this.schedulerTimer = setInterval(pump, REFRESH_MS);

    const tickUi = () => {
      if (!this.isPlaying) return;
      const curProject = useStudioStore.getState().project;
      const now = ctx.currentTime;
      const playedBeats = secToBeats(Math.max(0, now - this.anchorCtxTime), curProject.bpm);
      const beat = mapPlayedBeatsToTimelineBeat({
        startOriginBeat: this.anchorBeat,
        playedBeats,
        loopActive: Boolean(curProject.daw.loopRegion.enabled),
        loopStart: curProject.daw.loopRegion.startBeat,
        loopEnd: curProject.daw.loopRegion.endBeat,
      });
      useStudioStore.getState().setUi({ transportBeat: beat });
      this.rafId = requestAnimationFrame(tickUi);
    };
    this.rafId = requestAnimationFrame(tickUi);
  }

  private scheduleWindow(
    lookup: Awaited<ReturnType<typeof buildBufferLookupForProject>>,
    fromBeat: number,
    untilBeat: number,
    startAt: number,
  ): void {
    if (!this.dawGraph || untilBeat <= fromBeat) return;
    const project = useStudioStore.getState().project;
    const ui = useStudioStore.getState().ui;
    const handles = scheduleDaw(
      this.dawGraph,
      project,
      lookup,
      fromBeat,
      untilBeat,
      startAt,
      this.pianoBuffers,
    );
    this.activeHandles.push(...handles);

    if (ui.metronomeEnabled && this.dawGraph.master.metronomeBus) {
      const vol = loadSettings().metronomeVolume;
      const firstWholeBeat = Math.ceil(fromBeat - 1e-6);
      for (let b = firstWholeBeat; b < untilBeat - 1e-6; b++) {
        const when = startAt + beatsToSec(b - fromBeat, project.bpm);
        triggerMetronomeClick(
          this.dawGraph.rawCtx,
          this.dawGraph.master.metronomeBus,
          when,
          b % 4 === 0,
          vol,
        );
      }
    }
  }

  syncLiveMix(project: Project): void {
    if (!this.dawGraph || !this.isPlaying) return;
    const ctx = this.dawGraph.rawCtx;
    const now = ctx.currentTime;
    const trackList = project.daw.trackOrder
      .map((id) => project.daw.tracks[id])
      .filter((t): t is NonNullable<typeof t> => Boolean(t));
    const anySolo = trackList.some((t) => t.solo);

    this.dawGraph.master.masterGain.gain.setTargetAtTime(dbToGain(project.daw.masterGainDb), now, 0.005);

    for (const [trackId, tNodes] of this.dawGraph.tracks.entries()) {
      const track = project.daw.tracks[trackId];
      if (!track) {
        tNodes.muteGate.gain.cancelScheduledValues(now);
        tNodes.muteGate.gain.setTargetAtTime(0, now, 0.005);
        continue;
      }
      const targetMute = isTrackAudible(track, anySolo) ? 1 : 0;
      tNodes.muteGate.gain.cancelScheduledValues(now);
      tNodes.muteGate.gain.setValueAtTime(targetMute, now);

      const hasGainAuto = track.automation.some((a) => a.param === 'gain' && a.points.length > 0);
      if (!hasGainAuto) {
        tNodes.trackGain.gain.setTargetAtTime(dbToGain(track.gainDb), now, 0.005);
      }
      const hasPanAuto = track.automation.some((a) => a.param === 'pan' && a.points.length > 0);
      if (!hasPanAuto) {
        tNodes.panner.pan.setTargetAtTime(track.pan, now, 0.005);
      }
    }
  }

  getLiveTrackAudibilitySnapshot(): Record<string, number> {
    const out: Record<string, number> = {};
    if (!this.dawGraph) return out;
    for (const [trackId, tNodes] of this.dawGraph.tracks.entries()) {
      out[trackId] = tNodes.muteGate.gain.value;
    }
    return out;
  }

  pause(): void {
    if (!this.isPlaying) return;
    const ctx = getAudioContext();
    const project = useStudioStore.getState().project;
    const playedBeats = secToBeats(Math.max(0, ctx.currentTime - this.anchorCtxTime), project.bpm);
    const beat = Math.max(
      0,
      mapPlayedBeatsToTimelineBeat({
        startOriginBeat: this.anchorBeat,
        playedBeats,
        loopActive: Boolean(project.daw.loopRegion.enabled),
        loopStart: project.daw.loopRegion.startBeat,
        loopEnd: project.daw.loopRegion.endBeat,
      }),
    );
    this.stopTimersAndVoices();
    this.isPlaying = false;
    useStudioStore.getState().setUi({ transportPlaying: false, transportBeat: beat });
  }

  pauseAny(): void {
    if (this.isPlaying) {
      this.pause();
    }
    if (this.labPlayer.isPlaying()) {
      this.pauseLab();
    }
    if (samplerTransport.isPlaying()) {
      samplerTransport.stop();
    }
    if (sequencerTransport.isPlaying()) {
      sequencerTransport.stop();
    }
    if (midiTransport.isPlaying()) {
      midiTransport.stop();
    }
  }

  stop(): void {
    const store = useStudioStore.getState();
    if (this.isPlaying) {
      this.stopTimersAndVoices();
      this.isPlaying = false;
      store.setUi({ transportPlaying: false, transportBeat: this.playOriginBeat });
      return;
    }
    // Second stop returns to bar 1 (beat 0)
    store.setUi({ transportBeat: 0 });
    this.playOriginBeat = 0;
  }

  seek(beat: number): void {
    const safe = Math.max(0, beat);
    const wasPlaying = this.isPlaying;
    if (wasPlaying) {
      this.pause();
    }
    useStudioStore.getState().setUi({ transportBeat: safe });
    this.playOriginBeat = safe;
    if (wasPlaying) {
      void this.play();
    }
  }

  stopOnTabSwitch(): void {
    if (this.isPlaying) {
      this.pause();
    }
    if (this.labPlayer.isPlaying()) {
      const pos = this.labPlayer.pause();
      useStudioStore.getState().setUi({ transportPlaying: false, labPositionSec: pos });
    }
    if (samplerTransport.isPlaying()) {
      samplerTransport.stop();
    }
    if (sequencerTransport.isPlaying()) {
      sequencerTransport.stop();
    }
    if (midiTransport.isPlaying()) {
      midiTransport.stop();
    }
    this.stopExternalPlayers();
    stopAllSamplerVoices(0.008);
    this.stopPreview();
  }

  async playLab(offsetSec?: number): Promise<void> {
    const store = useStudioStore.getState();
    const { project, ui } = store;
    const asset = ui.selectedAssetId ? project.assets[ui.selectedAssetId] : undefined;
    if (!asset) return;

    this.stopExternalPlayers();
    this.stopPreview();
    if (this.isPlaying) this.pause();

    const master = await this.ensureModuleMaster();
    const buf = await bufferCache.getBuffer(project.id, asset);
    const region = ui.labRegionByAsset[asset.id] ?? null;

    store.setUi({ transportPlaying: true });
    this.labPlayer.play(buf, master.moduleBus, {
      offsetSec: offsetSec ?? ui.labPositionSec,
      region,
      loopRegion: ui.labLoopSelection,
      onPosition: (sec) => {
        useStudioStore.getState().setUi({ labPositionSec: sec });
      },
      onEnded: () => {
        useStudioStore.getState().setUi({ transportPlaying: false, labPositionSec: 0 });
      },
    });
  }

  pauseLab(): void {
    const pos = this.labPlayer.pause();
    useStudioStore.getState().setUi({ transportPlaying: false, labPositionSec: pos });
  }

  stopLab(): void {
    const store = useStudioStore.getState();
    this.stopExternalPlayers();
    const assetId = store.ui.selectedAssetId;
    const region = assetId ? store.ui.labRegionByAsset[assetId] : undefined;
    const resetTarget =
      store.ui.labLoopSelection && region ? region.startSec : 0;
    const pos = this.labPlayer.isPlaying() ? this.labPlayer.stop(resetTarget) : this.labPlayer.stop(0);
    store.setUi({ transportPlaying: false, labPositionSec: pos });
  }

  seekLab(sec: number): void {
    const store = useStudioStore.getState();
    const asset = store.ui.selectedAssetId ? store.project.assets[store.ui.selectedAssetId] : undefined;
    const region = asset ? store.ui.labRegionByAsset[asset.id] ?? null : null;
    this.labPlayer.seek(sec, {
      region,
      loopRegion: store.ui.labLoopSelection,
      onPosition: (pos) => {
        useStudioStore.getState().setUi({ labPositionSec: pos });
      },
      onEnded: () => {
        useStudioStore.getState().setUi({ transportPlaying: false, labPositionSec: 0 });
      },
    });
  }

  syncLabLoop(): void {
    const store = useStudioStore.getState();
    const asset = store.ui.selectedAssetId ? store.project.assets[store.ui.selectedAssetId] : undefined;
    const region = asset ? store.ui.labRegionByAsset[asset.id] ?? null : null;
    this.labPlayer.updateLoop(store.ui.labLoopSelection, region);
  }

  async playActiveTab(): Promise<void> {
    const { activeTab } = useStudioStore.getState().ui;
    if (activeTab === 'lab') {
      await this.playLab();
      return;
    }
    if (activeTab === 'sampler') {
      const buses = await this.getModuleBuses();
      await samplerTransport.play(buses.moduleBus, buses.metronomeBus);
      return;
    }
    if (activeTab === 'sequencer') {
      const buses = await this.getModuleBuses();
      await sequencerTransport.play(buses.moduleBus, buses.metronomeBus);
      return;
    }
    if (activeTab === 'midi') {
      const buses = await this.getModuleBuses();
      await midiTransport.play(buses.moduleBus, buses.metronomeBus);
      return;
    }
    await this.play();
  }

  pauseActiveTab(): void {
    const { activeTab } = useStudioStore.getState().ui;
    if (activeTab === 'lab') {
      this.pauseLab();
      return;
    }
    if (activeTab === 'sampler') {
      samplerTransport.stop();
      return;
    }
    if (activeTab === 'sequencer') {
      sequencerTransport.stop();
      return;
    }
    if (activeTab === 'midi') {
      midiTransport.stop();
      return;
    }
    this.pause();
  }

  stopActiveTab(): void {
    const { activeTab } = useStudioStore.getState().ui;
    if (activeTab === 'lab') {
      this.stopLab();
      return;
    }
    if (activeTab === 'sampler') {
      samplerTransport.stop();
      stopAllSamplerVoices(0.008);
      return;
    }
    if (activeTab === 'sequencer') {
      sequencerTransport.stop();
      return;
    }
    if (activeTab === 'midi') {
      midiTransport.stop();
      return;
    }
    stopAllSamplerVoices(0.008);
    this.stop();
  }

  private stopTimersAndVoices(): void {
    if (this.schedulerTimer !== null) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    for (const h of this.activeHandles) h.stop();
    this.activeHandles = [];
    this.cleanupDawGraph();
  }

  private cleanupDawGraph(): void {
    if (this.storeUnsub) {
      this.storeUnsub();
      this.storeUnsub = null;
    }
    if (this.dawGraph) {
      this.dawGraph.dispose();
      this.dawGraph = null;
    }
  }

  getActiveMasterAnalyser(): AnalyserNode | undefined {
    return this.dawGraph?.master.analyser ?? this.moduleMaster?.analyser;
  }
}

export const transportEngine = new TransportEngine();
