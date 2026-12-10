import { midiPitchToPadId } from '../dsp/midi-editor.js';
import { beatsToSec, dbToGain, secToBeats } from '../dsp/time.js';
import { useStudioStore } from '../../state/store.js';
import { loadSettings } from '../../storage/settings.js';
import { ensureAudioContextRunning, getAudioContext } from './context.js';
import { triggerMetronomeClick } from './metronome.js';
import {
  loadPianoSampleBuffers,
  scheduleMidiNote,
  type MidiLiveVoice,
} from './midi-instruments.js';
import { triggerLivePad } from './sampler-engine.js';

const LOOKAHEAD_SEC = 1.0;
const REFRESH_MS = 120;

class MidiTransport {
  private playing = false;
  private moduleBus: AudioNode | null = null;
  private metronomeBus: AudioNode | null = null;
  private anchorCtxTime = 0;
  private scheduledUntilBeat = 0;
  private lastScheduledMetroBeat = -1;
  private scheduledKeys = new Set<string>();
  private activeVoices: MidiLiveVoice[] = [];
  private pianoBuffers: Map<number, AudioBuffer> | undefined;
  private timer: ReturnType<typeof setInterval> | null = null;
  private rafId: number | null = null;

  isPlaying(): boolean {
    return this.playing;
  }

  async play(moduleBus: AudioNode, metronomeBus?: AudioNode): Promise<void> {
    if (this.playing) return;
    const store = useStudioStore.getState();
    const { project } = store;
    const clip = project.midi.activeClipId
      ? project.midi.clips[project.midi.activeClipId]
      : undefined;
    if (!clip) return;

    const ctx = await ensureAudioContextRunning();
    if (clip.instrument === 'piano') {
      this.pianoBuffers = await loadPianoSampleBuffers(ctx);
    }

    this.moduleBus = moduleBus;
    this.metronomeBus = metronomeBus ?? moduleBus;
    this.playing = true;
    this.anchorCtxTime = ctx.currentTime + 0.06;
    this.scheduledUntilBeat = 0;
    this.lastScheduledMetroBeat = -1;
    this.scheduledKeys.clear();
    this.activeVoices = [];

    store.setUi({
      transportPlaying: true,
      transportBeat: 0,
    });

    const pump = () => {
      if (!this.playing || !this.moduleBus) return;
      const curState = useStudioStore.getState();
      const curProj = curState.project;
      const curClip = curProj.midi.activeClipId
        ? curProj.midi.clips[curProj.midi.activeClipId]
        : undefined;
      if (!curClip) return;

      const clipBeats = curClip.lengthBars * 4;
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

      const firstLoop = Math.floor(this.scheduledUntilBeat / clipBeats);
      const lastLoop = Math.floor(horizonBeat / clipBeats);
      for (let loopIdx = firstLoop; loopIdx <= lastLoop; loopIdx++) {
        const loopStartBeat = loopIdx * clipBeats;
        for (const n of curClip.notes) {
          if (n.startBeat >= clipBeats) continue;
          const absBeat = loopStartBeat + n.startBeat;
          if (absBeat > horizonBeat) continue;
          const key = `${loopIdx}:${n.id}`;
          if (this.scheduledKeys.has(key)) continue;
          this.scheduledKeys.add(key);

          const when = this.anchorCtxTime + beatsToSec(absBeat, curProj.bpm);
          if (when < ctx.currentTime - 0.02) continue;

          if (curClip.instrument === 'sampler') {
            const padId = midiPitchToPadId(n.pitch);
            const pad = padId ? curProj.sampler.pads[padId] : undefined;
            if (pad) {
              void triggerLivePad({
                projectId: curProj.id,
                pad,
                assets: curProj.assets,
                slicesByAsset: curProj.sampler.slicesByAsset,
                destination: this.moduleBus,
                when: Math.max(ctx.currentTime + 0.002, when),
                seedKey: `${loopIdx}:${n.id}`,
                playbackMode: curProj.sampler.playbackMode ?? 'poly',
                gainMultiplier: Math.max(0.05, Math.min(1, n.velocity)) * dbToGain(curClip.gainDb),
                gateDurationSec: beatsToSec(n.durationBeats, curProj.bpm),
              });
            }
          } else {
            scheduleMidiNote({
              ctx,
              destination: this.moduleBus,
              instrument: curClip.instrument,
              pitch: n.pitch,
              velocity: n.velocity,
              gainDb: curClip.gainDb,
              when: Math.max(ctx.currentTime + 0.002, when),
              durationSec: beatsToSec(n.durationBeats, curProj.bpm),
              pianoBuffers: this.pianoBuffers,
              activeVoices: this.activeVoices,
            });
          }
        }
      }

      this.scheduledUntilBeat = horizonBeat;
      if (this.scheduledKeys.size > 4000) {
        this.scheduledKeys.clear();
      }
    };

    pump();
    this.timer = setInterval(pump, REFRESH_MS);

    const tick = () => {
      if (!this.playing) return;
      const curProj = useStudioStore.getState().project;
      const curClip = curProj.midi.activeClipId
        ? curProj.midi.clips[curProj.midi.activeClipId]
        : undefined;
      if (curClip) {
        const clipBeats = curClip.lengthBars * 4;
        const elapsedSec = Math.max(0, getAudioContext().currentTime - this.anchorCtxTime);
        const beat = secToBeats(elapsedSec, curProj.bpm) % clipBeats;
        useStudioStore.getState().setUi({
          transportBeat: Math.round(beat * 1000) / 1000,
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
    for (const v of this.activeVoices) {
      v.stopAt(now);
    }
    this.activeVoices = [];
    this.scheduledKeys.clear();
    useStudioStore.getState().setUi({
      transportPlaying: false,
      transportBeat: 0,
    });
  }
}

export const midiTransport = new MidiTransport();
