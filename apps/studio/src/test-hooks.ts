import type { CaptureMode } from '@synpler/shared';
import { bufferCache, buildBufferLookupForProject } from './audio/engine/buffer-cache.js';
import { ensureAudioContextRunning, getAudioContext, resetAudioContextForTest } from './audio/engine/context.js';
import { renderLabRegionOffline } from './audio/engine/lab-player.js';
import {
  getActiveSamplerVoiceCount,
  renderSamplerPatternOffline,
  renderSinglePadOffline,
  stopAllSamplerVoices,
  triggerLivePad,
} from './audio/engine/sampler-engine.js';
import { renderSequenceOffline } from './audio/engine/sequencer-engine.js';
import { sequencerTransport } from './audio/engine/sequencer-transport.js';
import { renderMidiClipOffline } from './audio/engine/midi-engine.js';
import { midiTransport } from './audio/engine/midi-transport.js';
import { renderDaw } from './audio/engine/render.js';
import { transportEngine } from './audio/engine/transport.js';
import { captureManager } from './capture/capture-manager.js';
import type { PadId } from './state/schema.js';
import { useStudioStore } from './state/store.js';
import {
  appendCaptureChunk,
  openCaptureSession,
} from './workers/capture-writer-client.js';

export interface SynplerTestApi {
  enableTap: () => void;
  startTap: () => void;
  stopTap: () => Promise<{ left: number[]; right: number[]; sampleRate: number }>;
  playDawLive: () => Promise<void>;
  stopDawLive: () => void;
  renderDawOffline: (fromBeat: number, untilBeat: number, tailSec?: number) => Promise<{
    left: number[];
    right: number[];
    sampleRate: number;
  }>;
  getState: () => ReturnType<typeof useStudioStore.getState>['project'];
  mutateProject: (label: string, jsonPatchFnName: string) => void;
}

export function installTestHooks(): void {
  const win = window as unknown as Record<string, unknown>;
  if (!win['__SYNPLER_TEST__']) return;

  win['__SYNPLER_TEST_API__'] = {
    enableTap: () => {
      win['__SYNPLER_TEST__'] = true;
    },
    startTap: () => {
      transportEngine.startTestTap();
    },
    stopTap: async () => {
      const res = await transportEngine.stopTestTap();
      return {
        left: Array.from(res.left),
        right: Array.from(res.right),
        sampleRate: res.sampleRate,
      };
    },
    playDawLive: async () => {
      await ensureAudioContextRunning();
      transportEngine.startTestTap();
      await transportEngine.play();
    },
    stopDawLive: () => {
      transportEngine.pause();
    },
    renderDawOffline: async (fromBeat: number, untilBeat: number, tailSec = 0) => {
      const project = useStudioStore.getState().project;
      await ensureAudioContextRunning();
      const needed: Array<{ assetId: string; reverse: boolean }> = [];
      for (const clip of Object.values(project.daw.clips)) {
        needed.push({ assetId: clip.assetId, reverse: clip.reverse });
      }
      const lookup = await buildBufferLookupForProject(project.id, project.assets, needed);
      const buf = await renderDaw(project, { fromBeat, untilBeat }, lookup, { tailSec });
      return {
        left: Array.from(buf.getChannelData(0)),
        right: Array.from(buf.getChannelData(1)),
        sampleRate: buf.sampleRate,
      };
    },
    getState: () => useStudioStore.getState().project,
    setBpm: (bpm: number) => {
      useStudioStore.getState().mutateProject('Test BPM', (d) => {
        d.bpm = bpm;
      });
    },
    seedClipForParityTest: async (opts: {
      clip?: Partial<ReturnType<typeof useStudioStore.getState>['project']['daw']['clips'][string]>;
      fx?: Partial<ReturnType<typeof useStudioStore.getState>['project']['daw']['tracks'][string]['fx']>;
      automation?: ReturnType<typeof useStudioStore.getState>['project']['daw']['tracks'][string]['automation'];
      masterGainDb?: number;
    }) => {
      await transportEngine.resetForTest();
      await resetAudioContextForTest();
      const store = useStudioStore.getState();
      const assetId = Object.keys(store.project.assets)[0];
      const trackId = store.project.daw.trackOrder[0]!;
      if (!assetId) throw new Error('No asset in project');
      const asset = store.project.assets[assetId]!;
      await bufferCache.getBuffer(store.project.id, asset);

      store.mutateProject('Seed parity clip', (draft) => {
        draft.daw.clips = {};
        if (opts.masterGainDb !== undefined) draft.daw.masterGainDb = opts.masterGainDb;
        const track = draft.daw.tracks[trackId]!;
        if (opts.fx) {
          track.fx = { ...track.fx, ...opts.fx };
        }
        if (opts.automation) {
          track.automation = opts.automation;
        }
        draft.daw.clips['parity-clip'] = {
          id: 'parity-clip',
          trackId,
          assetId,
          startBeat: 0,
          sourceStartSec: 0,
          sourceEndSec: Math.min(asset.durationSec, 1.5),
          loop: false,
          gainDb: 0,
          fadeInSec: 0.005,
          fadeOutSec: 0.005,
          reverse: false,
          ...opts.clip,
        };
      });
      void getAudioContext();
    },
    renderLabLoopOffline: async (
      assetId: string,
      startSec: number,
      endSec: number,
      durationSec: number,
    ) => {
      const store = useStudioStore.getState();
      const asset = store.project.assets[assetId];
      if (!asset) throw new Error(`Missing asset ${assetId}`);
      await ensureAudioContextRunning();
      const buf = await bufferCache.getBuffer(store.project.id, asset);
      const chs: Float32Array[] = [];
      for (let i = 0; i < Math.min(2, buf.numberOfChannels); i++) chs.push(buf.getChannelData(i));
      const out = await renderLabRegionOffline(
        chs,
        buf.sampleRate,
        { startSec, endSec },
        durationSec,
        store.project.daw.masterGainDb,
      );
      return {
        left: Array.from(out.getChannelData(0)),
        right: Array.from(out.getChannelData(1)),
        sampleRate: out.sampleRate,
      };
    },
    getDecodedAssetSamples: async (assetId: string) => {
      const store = useStudioStore.getState();
      const asset = store.project.assets[assetId];
      if (!asset) throw new Error(`Missing asset ${assetId}`);
      await ensureAudioContextRunning();
      const buf = await bufferCache.getBuffer(store.project.id, asset);
      return {
        sampleRate: buf.sampleRate,
        left: Array.from(buf.getChannelData(0)),
        right: buf.numberOfChannels >= 2 ? Array.from(buf.getChannelData(1)) : [],
      };
    },
    startSyntheticCapture: async (opts: {
      mode: CaptureMode;
      freqHz?: number;
      amplitude?: number;
      title?: string;
      url?: string;
      maxDurationSec?: number;
    }) => {
      const ctx = getAudioContext();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      const dest = ctx.createMediaStreamDestination();
      const osc = ctx.createOscillator();
      osc.frequency.value = opts.freqHz ?? 440;
      const gain = ctx.createGain();
      gain.gain.value = opts.amplitude ?? 0.4;
      osc.connect(gain);
      gain.connect(dest);
      osc.start();

      (win as unknown as Record<string, unknown>)['__SYNPLER_SYNTH_STREAM__'] = {
        stopSource: () => {
          try {
            osc.stop();
          } catch {
            // Ignore
          }
          osc.disconnect();
          gain.disconnect();
          for (const t of dest.stream.getTracks()) {
            t.stop();
            t.dispatchEvent(new Event('ended'));
          }
        },
        setAmplitude: (v: number) => {
          gain.gain.value = v;
        },
      };

      await captureManager.startWithStream(
        dest.stream,
        opts.mode,
        {
          tabId: 999,
          title: opts.title ?? 'Synthetic Tab',
          url: opts.url ?? 'https://example.com/synth',
        },
        { monitorAudio: false, maxDurationSec: opts.maxDurationSec },
      );
    },
    setSyntheticCaptureAmplitude: (amp: number) => {
      const s = (win as unknown as Record<string, { setAmplitude?: (v: number) => void }>)[
        '__SYNPLER_SYNTH_STREAM__'
      ];
      s?.setAmplitude?.(amp);
    },
    stopSyntheticSourceTrack: () => {
      const s = (win as unknown as Record<string, { stopSource?: () => void }>)[
        '__SYNPLER_SYNTH_STREAM__'
      ];
      s?.stopSource?.();
    },
    recordWhileListening: () => captureManager.recordStartWhileListening(),
    saveListenSnapshot: () => captureManager.saveListenSnapshot(),
    stopSyntheticCapture: () => captureManager.stopRecording(),
    stopSyntheticListening: () => captureManager.stopListening(),
    seedPendingCaptureRecovery: async (durationSec = 1.5, title = 'Crashed Tab') => {
      const projectId = useStudioStore.getState().project.id;
      const sessionId = 'recover-test-session';
      const sr = 48000;
      const frames = Math.round(durationSec * sr);
      await openCaptureSession({
        sessionId,
        projectId,
        assetId: 'recover-test-asset',
        sampleRate: sr,
        channels: 2,
        startedAt: new Date().toISOString(),
        source: { title, url: 'https://example.com/crashed' },
      });
      const chunk = new Int16Array(frames * 2);
      for (let i = 0; i < frames; i++) {
        const s = Math.round(Math.sin(2 * Math.PI * 440 * (i / sr)) * 12000);
        chunk[i * 2] = s;
        chunk[i * 2 + 1] = s;
      }
      await appendCaptureChunk(sessionId, chunk);
      await captureManager.checkRecoveriesOnStartup();
    },
    renderSamplerPadOffline: async (padId: PadId, gateDurationSec?: number) => {
      const store = useStudioStore.getState();
      const pad = store.project.sampler.pads[padId];
      if (!pad) throw new Error(`Missing pad ${padId}`);
      await ensureAudioContextRunning();
      const buf = await renderSinglePadOffline({
        projectId: store.project.id,
        pad,
        assets: store.project.assets,
        slicesByAsset: store.project.sampler.slicesByAsset,
        masterGainDb: store.project.daw.masterGainDb,
        gateDurationSec,
      });
      if (!buf) return null;
      return {
        sampleRate: buf.sampleRate,
        left: Array.from(buf.getChannelData(0)),
        right: Array.from(buf.getChannelData(1)),
      };
    },
    renderSamplerPatternOffline: async (patternId?: string, seamlessSecondPass = true) => {
      const store = useStudioStore.getState();
      const pid = patternId ?? store.project.sampler.activePatternId;
      const pat = pid ? store.project.sampler.patterns[pid] : undefined;
      if (!pat) throw new Error('Missing pattern');
      await ensureAudioContextRunning();
      const buf = await renderSamplerPatternOffline({
        projectId: store.project.id,
        pattern: pat,
        bpm: store.project.bpm,
        pads: store.project.sampler.pads,
        assets: store.project.assets,
        slicesByAsset: store.project.sampler.slicesByAsset,
        masterGainDb: store.project.daw.masterGainDb,
        seamlessSecondPass,
        playbackMode: store.project.sampler.playbackMode ?? 'poly',
      });
      return {
        sampleRate: buf.sampleRate,
        left: Array.from(buf.getChannelData(0)),
        right: Array.from(buf.getChannelData(1)),
      };
    },
    triggerLivePadTest: async (padId: PadId) => {
      const store = useStudioStore.getState();
      const pad = store.project.sampler.pads[padId];
      if (!pad) return;
      const buses = await transportEngine.getModuleBuses();
      await triggerLivePad({
        projectId: store.project.id,
        pad,
        assets: store.project.assets,
        slicesByAsset: store.project.sampler.slicesByAsset,
        destination: buses.moduleBus,
        playbackMode: store.project.sampler.playbackMode ?? 'poly',
      });
    },
    getActiveSamplerVoiceCount: () => getActiveSamplerVoiceCount(),
    stopAllSamplerVoices: () => stopAllSamplerVoices(0.005),
    renderSequenceOffline: async (sequenceId?: string, seamlessSecondPass = true) => {
      const store = useStudioStore.getState();
      const sid = sequenceId ?? store.project.sequencer.activeSequenceId;
      const seq = sid ? store.project.sequencer.sequences[sid] : undefined;
      if (!seq) throw new Error('Missing sequence');
      await ensureAudioContextRunning();
      const buf = await renderSequenceOffline({
        projectId: store.project.id,
        sequence: seq,
        bpm: store.project.bpm,
        pads: store.project.sampler.pads,
        assets: store.project.assets,
        slicesByAsset: store.project.sampler.slicesByAsset,
        masterGainDb: store.project.daw.masterGainDb,
        seamlessSecondPass,
      });
      return {
        sampleRate: buf.sampleRate,
        left: Array.from(buf.getChannelData(0)),
        right: Array.from(buf.getChannelData(1)),
      };
    },
    playSequencerLive: async () => {
      await ensureAudioContextRunning();
      transportEngine.startTestTap();
      const buses = await transportEngine.getModuleBuses();
      await sequencerTransport.play(buses.moduleBus, buses.metronomeBus);
    },
    stopSequencerLive: () => {
      sequencerTransport.stop();
    },
    renderMidiClipOffline: async (clipId?: string, seamlessSecondPass = true) => {
      const store = useStudioStore.getState();
      const cid = clipId ?? store.project.midi.activeClipId;
      const clip = cid ? store.project.midi.clips[cid] : undefined;
      if (!clip) throw new Error('Missing MIDI clip');
      await ensureAudioContextRunning();
      const buf = await renderMidiClipOffline({
        clip,
        bpm: store.project.bpm,
        masterGainDb: store.project.daw.masterGainDb,
        seamlessSecondPass,
      });
      return {
        sampleRate: buf.sampleRate,
        left: Array.from(buf.getChannelData(0)),
        right: Array.from(buf.getChannelData(1)),
      };
    },
    playMidiLive: async () => {
      await ensureAudioContextRunning();
      transportEngine.startTestTap();
      const buses = await transportEngine.getModuleBuses();
      await midiTransport.play(buses.moduleBus, buses.metronomeBus);
    },
    stopMidiLive: () => {
      midiTransport.stop();
    },
    getBufferCacheStats: () => bufferCache.getStats(),
    getLiveTrackAudibilitySnapshot: () => transportEngine.getLiveTrackAudibilitySnapshot(),
  };
}
