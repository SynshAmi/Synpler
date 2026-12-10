import {
  SEQ_LENGTH_BEATS,
  SEQ_STEP_COUNT,
  stepStartBeat,
} from '../dsp/sequencer-helpers.js';
import { beatsToSec, secToBeats } from '../dsp/time.js';
import { useStudioStore } from '../../state/store.js';
import { ensureAudioContextRunning, getAudioContext } from './context.js';
import {
  prewarmSequenceBuffers,
  scheduleSequenceStep,
  type OpenHatHandle,
  type PreparedSeqBuffers,
} from './sequencer-engine.js';
import { stopAllSamplerVoices, type LiveVoice } from './sampler-engine.js';
import { triggerMetronomeClick } from './metronome.js';
import { loadSettings } from '../../storage/settings.js';

const LOOKAHEAD_SEC = 1.0;
const REFRESH_MS = 120;

class SequencerTransport {
  private playing = false;
  private moduleBus: AudioNode | null = null;
  private metronomeBus: AudioNode | null = null;
  private anchorCtxTime = 0;
  private scheduledUntilStepTotal = -1;
  private lastScheduledMetroBeat = -1;
  private timer: ReturnType<typeof setInterval> | null = null;
  private rafId: number | null = null;
  private activeOpenHats: OpenHatHandle[] = [];
  private activePadVoices: LiveVoice[] = [];
  private prepared: PreparedSeqBuffers = {
    padBuffers: new Map(),
    assetBuffers: new Map(),
  };

  isPlaying(): boolean {
    return this.playing;
  }

  async refreshPrepared(): Promise<void> {
    const { project } = useStudioStore.getState();
    const seq = project.sequencer.activeSequenceId
      ? project.sequencer.sequences[project.sequencer.activeSequenceId]
      : undefined;
    if (!seq) return;
    this.prepared = await prewarmSequenceBuffers({
      projectId: project.id,
      sequence: seq,
      pads: project.sampler.pads,
      assets: project.assets,
      slicesByAsset: project.sampler.slicesByAsset,
    });
  }

  async play(moduleBus: AudioNode, metronomeBus?: AudioNode): Promise<void> {
    if (this.playing) return;
    const store = useStudioStore.getState();
    const { project } = store;
    const seq = project.sequencer.activeSequenceId
      ? project.sequencer.sequences[project.sequencer.activeSequenceId]
      : undefined;
    if (!seq) return;

    const ctx = await ensureAudioContextRunning();
    await this.refreshPrepared();

    this.moduleBus = moduleBus;
    this.metronomeBus = metronomeBus ?? moduleBus;
    this.playing = true;
    this.anchorCtxTime = ctx.currentTime + 0.06;
    this.scheduledUntilStepTotal = -1;
    this.lastScheduledMetroBeat = -1;
    this.activeOpenHats = [];
    this.activePadVoices = [];

    store.setUi({
      transportPlaying: true,
      transportBeat: 0,
      sequencerCurrentStep: 0,
    });

    const pump = () => {
      if (!this.playing || !this.moduleBus) return;
      const curState = useStudioStore.getState();
      const curProj = curState.project;
      const curSeq = curProj.sequencer.activeSequenceId
        ? curProj.sequencer.sequences[curProj.sequencer.activeSequenceId]
        : undefined;
      if (!curSeq) return;

      const horizonSec = ctx.currentTime - this.anchorCtxTime + LOOKAHEAD_SEC;
      const horizonBeat = Math.max(0, secToBeats(horizonSec, curProj.bpm));

      if (curState.ui.metronomeEnabled && this.metronomeBus) {
        const endWholeBeat = Math.floor(horizonBeat);
        for (let b = this.lastScheduledMetroBeat + 1; b <= endWholeBeat; b++) {
          const when = this.anchorCtxTime + beatsToSec(b, curProj.bpm);
          triggerMetronomeClick(
            ctx,
            this.metronomeBus,
            when,
            b % 4 === 0,
            loadSettings().metronomeVolume,
          );
          this.lastScheduledMetroBeat = b;
        }
      }

      // Schedule every 1/16 step up to horizonBeat
      const seqSteps = Math.max(SEQ_STEP_COUNT, (curSeq.lengthBars ?? 1) * SEQ_STEP_COUNT);
      const seqBeats = (seqSteps / SEQ_STEP_COUNT) * SEQ_LENGTH_BEATS;
      let nextStepTotal = this.scheduledUntilStepTotal + 1;
      while (true) {
        const cycleIdx = Math.floor(nextStepTotal / seqSteps);
        const stepIdx = nextStepTotal % seqSteps;
        const barInCycle = Math.floor(stepIdx / SEQ_STEP_COUNT);
        const stepInBar = stepIdx % SEQ_STEP_COUNT;
        const beatPos =
          cycleIdx * seqBeats + barInCycle * SEQ_LENGTH_BEATS + stepStartBeat(stepInBar, curSeq.swing);
        if (beatPos > horizonBeat) break;

        const when = this.anchorCtxTime + beatsToSec(beatPos, curProj.bpm);
        if (when >= ctx.currentTime - 0.02) {
          scheduleSequenceStep({
            ctx,
            destination: this.moduleBus,
            sequence: curSeq,
            stepIndex: stepIdx,
            when: Math.max(ctx.currentTime + 0.002, when),
            bpm: curProj.bpm,
            pads: curProj.sampler.pads,
            prepared: this.prepared,
            activeOpenHats: this.activeOpenHats,
            activePadVoices: this.activePadVoices,
            registerLive: true,
          });
        }
        this.scheduledUntilStepTotal = nextStepTotal;
        nextStepTotal++;
      }

      // Cull old open hat handles
      if (this.activeOpenHats.length > 8) {
        this.activeOpenHats = this.activeOpenHats.slice(-8);
      }
      if (this.activePadVoices.length > 32) {
        this.activePadVoices = this.activePadVoices.slice(-16);
      }
    };

    pump();
    this.timer = setInterval(pump, REFRESH_MS);

    const tick = () => {
      if (!this.playing) return;
      const curState = useStudioStore.getState();
      const curProj = curState.project;
      const curSeq = curProj.sequencer.activeSequenceId
        ? curProj.sequencer.sequences[curProj.sequencer.activeSequenceId]
        : undefined;
      if (curSeq) {
        const elapsedSec = Math.max(0, getAudioContext().currentTime - this.anchorCtxTime);
        const rawBeat = secToBeats(elapsedSec, curProj.bpm);
        const loopBeat = rawBeat % SEQ_LENGTH_BEATS;
        let currentStep = 0;
        for (let s = 0; s < SEQ_STEP_COUNT; s++) {
          if (loopBeat >= stepStartBeat(s, curSeq.swing)) {
            currentStep = s;
          }
        }
        useStudioStore.getState().setUi({
          transportBeat: Math.round(loopBeat * 1000) / 1000,
          sequencerCurrentStep: currentStep,
        });
      }
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  stop(): void {
    if (!this.playing) return;
    this.playing = false;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    const now = getAudioContext().currentTime;
    for (const oh of this.activeOpenHats) {
      oh.choke(now);
    }
    this.activeOpenHats = [];
    stopAllSamplerVoices(0.008);
    useStudioStore.getState().setUi({
      transportPlaying: false,
      transportBeat: 0,
      sequencerCurrentStep: null,
    });
  }
}

export const sequencerTransport = new SequencerTransport();
