import { nanoid } from 'nanoid';
import { computeRecordedPatternBeat, quantizeBeat } from '../dsp/quantize.js';
import { beatsToSec, secToBeats } from '../dsp/time.js';
import { commitRecordedPatternEventsAction } from '../../state/actions/sampler.js';
import type { PadEvent, PadId } from '../../state/schema.js';
import { useStudioStore } from '../../state/store.js';
import { loadSettings } from '../../storage/settings.js';
import { bufferCache } from './buffer-cache.js';
import { ensureAudioContextRunning, getAudioContext } from './context.js';
import { triggerMetronomeClick } from './metronome.js';
import { releaseLivePad, stopAllSamplerVoices, triggerLivePad } from './sampler-engine.js';

const LOOKAHEAD_SEC = 1.0;
const REFRESH_MS = 120;

interface HeldRecordHit {
  eventId: string;
  padId: PadId;
  startBeat: number;
  downAudioTimeSec: number;
  isGateOrLoop: boolean;
}

class SamplerTransport {
  private playing = false;
  private recording = false;
  private moduleBus: AudioNode | null = null;
  private metronomeBus: AudioNode | null = null;

  private anchorCtxTime = 0;
  private anchorBeat = 0;
  private countInEndCtxTime = 0;
  private scheduledUntilBeat = 0;
  private lastScheduledMetroBeat = -1;
  private scheduledEventKeys = new Set<string>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private rafId: number | null = null;

  private stagedEvents: PadEvent[] = [];
  private heldHits = new Map<PadId, HeldRecordHit>();
  private activeRecordPatternId: string | undefined;

  isPlaying(): boolean {
    return this.playing;
  }

  isRecording(): boolean {
    return this.recording;
  }

  private async prewarmPatternBuffers(): Promise<void> {
    const { project } = useStudioStore.getState();
    const pat = project.sampler.activePatternId
      ? project.sampler.patterns[project.sampler.activePatternId]
      : undefined;
    if (!pat) return;
    const neededIds = new Set<string>();
    for (const ev of pat.events) {
      const pad = project.sampler.pads[ev.padId];
      const aid = pad?.region?.assetId ?? pad?.random?.assetId;
      if (aid) neededIds.add(aid);
    }
    for (const aid of neededIds) {
      const asset = project.assets[aid];
      if (asset) {
        await bufferCache.getBuffer(project.id, asset);
      }
    }
  }

  async play(
    moduleBus: AudioNode,
    metronomeBus?: AudioNode,
    opts?: { record?: boolean; metronomeDuringPlay?: boolean },
  ): Promise<void> {
    if (this.playing) return;
    const store = useStudioStore.getState();
    const { project } = store;
    const pat = project.sampler.activePatternId
      ? project.sampler.patterns[project.sampler.activePatternId]
      : undefined;
    if (!pat) return;

    const ctx = await ensureAudioContextRunning();
    await this.prewarmPatternBuffers();

    this.moduleBus = moduleBus;
    this.metronomeBus = metronomeBus ?? moduleBus;
    this.playing = true;
    this.recording = Boolean(opts?.record);
    this.activeRecordPatternId = this.recording ? pat.id : undefined;
    this.stagedEvents = [];
    this.heldHits.clear();
    this.scheduledEventKeys.clear();

    const startTime = ctx.currentTime + 0.06;
    if (this.recording) {
      // 1-bar (4 beats) count-in
      const countInDur = beatsToSec(4, project.bpm);
      this.countInEndCtxTime = startTime + countInDur;
      this.anchorCtxTime = this.countInEndCtxTime;
      this.anchorBeat = 0;
      this.scheduledUntilBeat = 0;
      this.lastScheduledMetroBeat = -1;

      for (let b = 0; b < 4; b++) {
        const clickWhen = startTime + beatsToSec(b, project.bpm);
        triggerMetronomeClick(
          ctx,
          this.metronomeBus,
          clickWhen,
          b === 0,
          loadSettings().metronomeVolume,
        );
      }
    } else {
      this.countInEndCtxTime = startTime;
      this.anchorCtxTime = startTime;
      this.anchorBeat = 0;
      this.scheduledUntilBeat = 0;
      this.lastScheduledMetroBeat = -1;
    }

    store.setUi({
      transportPlaying: true,
      transportBeat: 0,
      samplerRecording: this.recording,
      samplerCountInText: this.recording ? 'Count-in 1 bar…' : undefined,
    });

    const pump = () => {
      if (!this.playing || !this.moduleBus) return;
      const curState = useStudioStore.getState();
      const curProj = curState.project;
      const curPat = curProj.sampler.activePatternId
        ? curProj.sampler.patterns[curProj.sampler.activePatternId]
        : undefined;
      if (!curPat) return;

      const patternBeats = curPat.lengthBars * 4;
      const now = ctx.currentTime;
      const nowAbsBeat = secToBeats(now - this.anchorCtxTime, curProj.bpm);
      if (now < this.anchorCtxTime - LOOKAHEAD_SEC) return;

      const windowEndBeat = Math.max(0, nowAbsBeat) + secToBeats(LOOKAHEAD_SEC, curProj.bpm);
      const fromBeat = Math.max(0, this.scheduledUntilBeat);

      // Schedule pattern events across [fromBeat, windowEndBeat)
      const startLoop = Math.floor(fromBeat / patternBeats);
      const endLoop = Math.floor(windowEndBeat / patternBeats);

      for (let loopIdx = startLoop; loopIdx <= endLoop; loopIdx++) {
        const baseBeat = loopIdx * patternBeats;
        for (const ev of curPat.events) {
          const qBeat = quantizeBeat(ev.startBeat, curPat.quantize, curPat.swing, patternBeats);
          const absBeat = baseBeat + qBeat;
          if (absBeat < fromBeat - 1e-6 || absBeat >= windowEndBeat) continue;

          const dedupeKey = `${loopIdx}:${ev.id}`;
          if (this.scheduledEventKeys.has(dedupeKey)) continue;
          this.scheduledEventKeys.add(dedupeKey);

          const when = this.anchorCtxTime + beatsToSec(absBeat, curProj.bpm);
          if (when >= ctx.currentTime - 0.02) {
            const pad = curProj.sampler.pads[ev.padId];
            if (pad) {
              void triggerLivePad({
                projectId: curProj.id,
                pad,
                assets: curProj.assets,
                slicesByAsset: curProj.sampler.slicesByAsset,
                destination: this.moduleBus,
                when: Math.max(ctx.currentTime, when),
                seedKey: ev.id,
                playbackMode: curProj.sampler.playbackMode ?? 'poly',
              });
              if (pad.mode !== 'oneshot') {
                const durSec = beatsToSec(ev.durationBeats ?? 0.5, curProj.bpm);
                setTimeout(
                  () => releaseLivePad(pad.id, pad.releaseMs),
                  Math.max(5, (when - ctx.currentTime + durSec) * 1000),
                );
              }
            }
          }
        }
      }

      // Metronome clicks after count-in if enabled
      if (
        (this.recording || opts?.metronomeDuringPlay || curState.ui.metronomeEnabled) &&
        this.metronomeBus
      ) {
        const firstWhole = Math.ceil(fromBeat - 1e-6);
        for (let b = firstWhole; b < windowEndBeat; b++) {
          if (b <= this.lastScheduledMetroBeat) continue;
          this.lastScheduledMetroBeat = b;
          const when = this.anchorCtxTime + beatsToSec(b, curProj.bpm);
          if (when >= ctx.currentTime - 0.02) {
            triggerMetronomeClick(
              ctx,
              this.metronomeBus,
              Math.max(ctx.currentTime, when),
              b % 4 === 0,
              loadSettings().metronomeVolume,
            );
          }
        }
      }

      if (windowEndBeat > this.scheduledUntilBeat) {
        this.scheduledUntilBeat = windowEndBeat;
      }
    };

    pump();
    this.timer = setInterval(pump, REFRESH_MS);

    const tickUi = () => {
      if (!this.playing) return;
      const curProj = useStudioStore.getState().project;
      const curPat = curProj.sampler.activePatternId
        ? curProj.sampler.patterns[curProj.sampler.activePatternId]
        : undefined;
      const patBeats = (curPat?.lengthBars ?? 2) * 4;
      const now = ctx.currentTime;

      if (now < this.anchorCtxTime) {
        const countBeat = Math.min(
          4,
          Math.max(1, Math.floor(secToBeats(now - (this.anchorCtxTime - beatsToSec(4, curProj.bpm)), curProj.bpm)) + 1),
        );
        useStudioStore.getState().setUi({
          samplerCountInText: `Count-in: ${countBeat} / 4`,
          transportBeat: 0,
        });
      } else {
        const elapsedBeats = secToBeats(now - this.anchorCtxTime, curProj.bpm);
        const beatInLoop = elapsedBeats % patBeats;
        useStudioStore.getState().setUi({
          samplerCountInText: undefined,
          transportBeat: beatInLoop,
        });
      }

      this.rafId = requestAnimationFrame(tickUi);
    };
    this.rafId = requestAnimationFrame(tickUi);
  }

  noteRecordedPadDown(padId: PadId, mode: 'oneshot' | 'gate' | 'loop'): void {
    if (!this.playing || !this.recording) return;
    const ctx = getAudioContext();
    const { project } = useStudioStore.getState();
    const pat = this.activeRecordPatternId
      ? project.sampler.patterns[this.activeRecordPatternId]
      : undefined;
    if (!pat) return;

    const hitAudioTimeSec = ctx.currentTime;
    // Allow hits within 100 ms before downbeat; ignore earlier count-in hits
    if (hitAudioTimeSec < this.countInEndCtxTime - 0.1) return;

    const patternLengthBeats = pat.lengthBars * 4;
    const startBeat = computeRecordedPatternBeat({
      hitAudioTimeSec,
      downbeatAudioTimeSec: this.countInEndCtxTime,
      outputLatencySec: (ctx as unknown as { outputLatency?: number }).outputLatency ?? 0,
      baseLatencySec: (ctx as unknown as { baseLatency?: number }).baseLatency ?? 0,
      userLatencyOffsetMs: loadSettings().latencyOffsetMs,
      bpm: project.bpm,
      patternLengthBeats,
    });

    const eventId = nanoid();
    const ev: PadEvent = {
      id: eventId,
      padId,
      startBeat,
    };
    this.stagedEvents.push(ev);

    if (mode === 'gate' || mode === 'loop') {
      this.heldHits.set(padId, {
        eventId,
        padId,
        startBeat,
        downAudioTimeSec: hitAudioTimeSec,
        isGateOrLoop: true,
      });
    }
  }

  noteRecordedPadUp(padId: PadId): void {
    const held = this.heldHits.get(padId);
    if (!held) return;
    this.heldHits.delete(padId);

    const ctx = getAudioContext();
    const { project } = useStudioStore.getState();
    const pat = this.activeRecordPatternId
      ? project.sampler.patterns[this.activeRecordPatternId]
      : undefined;
    const maxBeats = (pat?.lengthBars ?? 2) * 4;

    const heldSec = Math.max(0.05, ctx.currentTime - held.downAudioTimeSec);
    const durBeats = Math.min(maxBeats, Math.round(secToBeats(heldSec, project.bpm) * 1000) / 1000);
    const ev = this.stagedEvents.find((e) => e.id === held.eventId);
    if (ev) {
      ev.durationBeats = durBeats;
    }
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    const wasRecording = this.recording;
    const patId = this.activeRecordPatternId;
    const recorded = [...this.stagedEvents];

    // Finalize any still-held gate notes cleanly
    if (wasRecording && patId) {
      for (const padId of Array.from(this.heldHits.keys())) {
        this.noteRecordedPadUp(padId);
      }
      if (recorded.length > 0) {
        commitRecordedPatternEventsAction(patId, recorded);
      }
    }

    this.playing = false;
    this.recording = false;
    this.activeRecordPatternId = undefined;
    this.stagedEvents = [];
    this.heldHits.clear();
    this.scheduledEventKeys.clear();
    stopAllSamplerVoices(0.008);

    useStudioStore.getState().setUi({
      transportPlaying: false,
      transportBeat: 0,
      samplerRecording: false,
      samplerCountInText: undefined,
    });
  }
}

export const samplerTransport = new SamplerTransport();
