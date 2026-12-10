import * as Tone from 'tone';
import type { AutomationLane, Project, Track } from '../../state/schema.js';
import { midiPitchToPadId } from '../dsp/midi-editor.js';
import { computeClipSegments } from '../dsp/segments.js';
import { stepStartBeat } from '../dsp/sequencer-helpers.js';
import { beatsToSec, dbToGain } from '../dsp/time.js';
import type { BufferLookup } from './buffer-cache.js';
import { triggerBuiltinDrumVoice } from './drum-synth.js';
import { createMasterChain, type MasterChainNodes } from './master.js';
import { scheduleMidiNote } from './midi-instruments.js';
import { getSeededReverbIr } from './reverb-ir.js';
import { resolvePadSourceRegion, scheduleSingleVoice } from './sampler-engine.js';

export function collectDawAssetRefs(project: Project): Array<{ assetId: string; reverse: boolean }> {
  const needed: Array<{ assetId: string; reverse: boolean }> = [];
  const seen = new Set<string>();
  const add = (assetId: string, reverse: boolean) => {
    const k = `${assetId}:${reverse}`;
    if (!seen.has(k)) {
      seen.add(k);
      needed.push({ assetId, reverse });
    }
  };
  for (const clip of Object.values(project.daw.clips)) {
    add(clip.assetId, clip.reverse);
  }
  for (const pc of Object.values(project.daw.patternClips ?? {})) {
    if (pc.kind === 'sequence') {
      const seq = project.sequencer.sequences[pc.refId];
      if (!seq) continue;
      for (const row of seq.rows) {
        if (row.source.kind === 'asset') add(row.source.assetId, false);
        if (row.source.kind === 'pad') {
          const pad = project.sampler.pads[row.source.padId];
          if (pad) {
            const res = resolvePadSourceRegion(pad, project.assets, project.sampler.slicesByAsset);
            if (res) add(res.asset.id, pad.reverse);
          }
        }
      }
    } else if (pc.kind === 'midi') {
      const mc = project.midi.clips[pc.refId];
      const track = project.daw.tracks[pc.trackId];
      const inst = track?.instrument ?? mc?.instrument;
      if (mc && inst === 'sampler') {
        for (const n of mc.notes) {
          const pid = midiPitchToPadId(n.pitch);
          const pad = pid ? project.sampler.pads[pid] : undefined;
          if (!pad) continue;
          const res = resolvePadSourceRegion(pad, project.assets, project.sampler.slicesByAsset);
          if (res) add(res.asset.id, pad.reverse);
        }
      }
    }
  }
  return needed;
}

export interface TrackNodes {
  trackId: string;
  input: GainNode;
  filter: Tone.Filter;
  eq: Tone.EQ3;
  delay: Tone.FeedbackDelay;
  reverbDry: GainNode;
  reverbWet: GainNode;
  reverbSum: GainNode;
  convolver: ConvolverNode;
  trackGain: GainNode;
  panner: StereoPannerNode;
  muteGate: GainNode;
  dispose: () => void;
}

export interface DawGraph {
  rawCtx: BaseAudioContext;
  toneCtx: Tone.BaseContext;
  master: MasterChainNodes;
  tracks: Map<string, TrackNodes>;
  dispose: () => void;
}

const DELAY_SUBDIV_BEATS: Record<Track['fx']['delay']['time'], number> = {
  '1/4': 1,
  '1/8': 0.5,
  '1/8d': 0.75,
  '1/16': 0.25,
};

export function isTrackAudible(track: Track, anySolo: boolean): boolean {
  if (anySolo) return track.solo;
  return !track.mute;
}

export function buildTrackNodes(
  rawCtx: BaseAudioContext,
  toneCtx: Tone.BaseContext,
  track: Track,
  bpm: number,
  anySolo: boolean,
  dawBus: GainNode,
): TrackNodes {
  Tone.setContext(toneCtx);
  const input = rawCtx.createGain();

  const filter = new Tone.Filter({
    type: track.fx.filter.type,
    frequency: track.fx.filter.enabled ? track.fx.filter.freq : 20000,
    Q: track.fx.filter.enabled ? track.fx.filter.q : 0.7,
  });

  const eq = new Tone.EQ3({
    low: track.fx.eq.enabled ? track.fx.eq.lowDb : 0,
    mid: track.fx.eq.enabled ? track.fx.eq.midDb : 0,
    high: track.fx.eq.enabled ? track.fx.eq.highDb : 0,
    lowFrequency: track.fx.eq.lowFreq,
    highFrequency: track.fx.eq.highFreq,
  });

  const delayTimeSec = beatsToSec(DELAY_SUBDIV_BEATS[track.fx.delay.time], bpm);
  const delay = new Tone.FeedbackDelay({
    delayTime: Math.min(2, Math.max(0.005, delayTimeSec)),
    feedback: track.fx.delay.feedback,
    wet: track.fx.delay.enabled ? track.fx.delay.mix : 0,
  });

  const reverbDry = rawCtx.createGain();
  const reverbWet = rawCtx.createGain();
  const reverbSum = rawCtx.createGain();
  const revMix = track.fx.reverb.enabled ? track.fx.reverb.mix : 0;
  reverbDry.gain.value = 1 - revMix;
  reverbWet.gain.value = revMix;
  const convolver = rawCtx.createConvolver();
  convolver.buffer = getSeededReverbIr(rawCtx, track.fx.reverb.decaySec, track.fx.reverb.preDelaySec);

  const trackGain = rawCtx.createGain();
  trackGain.gain.value = dbToGain(track.gainDb);

  const panner = rawCtx.createStereoPanner();
  panner.pan.value = track.pan;

  const muteGate = rawCtx.createGain();
  muteGate.gain.value = isTrackAudible(track, anySolo) ? 1 : 0;

  if (track.fx.filter.enabled) {
    Tone.connect(input, filter);
  }
  const postFilter: AudioNode | Tone.ToneAudioNode = track.fx.filter.enabled ? filter : input;
  if (track.fx.eq.enabled) {
    Tone.connect(postFilter, eq);
  }
  const postEq: AudioNode | Tone.ToneAudioNode = track.fx.eq.enabled ? eq : postFilter;
  if (track.fx.delay.enabled) {
    Tone.connect(postEq, delay);
  }
  const postDelay: AudioNode | Tone.ToneAudioNode = track.fx.delay.enabled ? delay : postEq;

  if (track.fx.reverb.enabled) {
    Tone.connect(postDelay, reverbDry);
    Tone.connect(postDelay, convolver);
    convolver.connect(reverbWet);
    reverbDry.connect(reverbSum);
    reverbWet.connect(reverbSum);
    reverbSum.connect(trackGain);
  } else {
    Tone.connect(postDelay, trackGain);
  }
  trackGain.connect(panner);
  panner.connect(muteGate);
  muteGate.connect(dawBus);

  return {
    trackId: track.id,
    input,
    filter,
    eq,
    delay,
    reverbDry,
    reverbWet,
    reverbSum,
    convolver,
    trackGain,
    panner,
    muteGate,
    dispose: () => {
      input.disconnect();
      filter.dispose();
      eq.dispose();
      delay.dispose();
      reverbDry.disconnect();
      reverbWet.disconnect();
      reverbSum.disconnect();
      convolver.disconnect();
      trackGain.disconnect();
      panner.disconnect();
      muteGate.disconnect();
    },
  };
}

export function buildDawGraph(
  rawCtx: BaseAudioContext,
  toneCtx: Tone.BaseContext,
  project: Project,
  outNode: AudioNode,
  opts: { withLiveBuses?: boolean; includeTrackIds?: Set<string> } = {},
): DawGraph {
  const master = createMasterChain(rawCtx, toneCtx, project.daw.masterGainDb, outNode, {
    withLiveBuses: opts.withLiveBuses,
  });

  const trackList = project.daw.trackOrder
    .map((id) => project.daw.tracks[id])
    .filter((t): t is Track => Boolean(t))
    .filter((t) => !opts.includeTrackIds || opts.includeTrackIds.has(t.id));

  const anySolo = trackList.some((t) => t.solo);
  const tracks = new Map<string, TrackNodes>();

  for (const track of trackList) {
    tracks.set(
      track.id,
      buildTrackNodes(rawCtx, toneCtx, track, project.bpm, anySolo, master.dawBus),
    );
  }

  return {
    rawCtx,
    toneCtx,
    master,
    tracks,
    dispose: () => {
      for (const t of tracks.values()) t.dispose();
      tracks.clear();
      master.dispose();
    },
  };
}

function interpolateLane(points: AutomationLane['points'], beat: number): number {
  const sorted = [...points].sort((a, b) => a.beat - b.beat);
  const first = sorted[0];
  if (!first) return 0;
  if (beat <= first.beat) return first.value;
  const last = sorted[sorted.length - 1]!;
  if (beat >= last.beat) return last.value;
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i]!;
    const b = sorted[i + 1]!;
    if (beat >= a.beat && beat <= b.beat) {
      const span = b.beat - a.beat;
      if (span <= 0) return b.value;
      const t = (beat - a.beat) / span;
      return a.value + t * (b.value - a.value);
    }
  }
  return last.value;
}

function scheduleAutomationLane(
  param: AudioParam,
  lane: AutomationLane,
  fromBeat: number,
  untilBeat: number,
  startAtSec: number,
  bpm: number,
  transform: (v: number) => number,
): void {
  if (lane.points.length === 0) return;
  const sorted = [...lane.points].sort((a, b) => a.beat - b.beat);
  const startVal = transform(interpolateLane(sorted, fromBeat));
  param.setValueAtTime(startVal, startAtSec);

  for (const pt of sorted) {
    if (pt.beat > fromBeat && pt.beat <= untilBeat) {
      const when = startAtSec + beatsToSec(pt.beat - fromBeat, bpm);
      param.linearRampToValueAtTime(transform(pt.value), when);
    }
  }
  if (untilBeat > fromBeat) {
    const endVal = transform(interpolateLane(sorted, untilBeat));
    const endWhen = startAtSec + beatsToSec(untilBeat - fromBeat, bpm);
    param.linearRampToValueAtTime(endVal, endWhen);
  }
}

export interface ScheduledSourceHandle {
  stop: () => void;
}

export function scheduleDaw(
  graph: DawGraph,
  project: Project,
  buffers: BufferLookup,
  fromBeat: number,
  untilBeat: number,
  startAtSec: number,
  pianoBuffers?: Map<number, AudioBuffer>,
): ScheduledSourceHandle[] {
  const handles: ScheduledSourceHandle[] = [];
  const bpm = project.bpm;

  // Schedule automation lanes for active tracks
  for (const [trackId, tNodes] of graph.tracks.entries()) {
    const track = project.daw.tracks[trackId];
    if (!track) continue;
    for (const lane of track.automation) {
      if (lane.param === 'gain') {
        scheduleAutomationLane(
          tNodes.trackGain.gain,
          lane,
          fromBeat,
          untilBeat,
          startAtSec,
          bpm,
          (db) => dbToGain(db),
        );
      } else if (lane.param === 'pan') {
        scheduleAutomationLane(
          tNodes.panner.pan,
          lane,
          fromBeat,
          untilBeat,
          startAtSec,
          bpm,
          (v) => Math.max(-1, Math.min(1, v)),
        );
      } else if (lane.param === 'filterFreq' && track.fx.filter.enabled) {
        scheduleAutomationLane(
          tNodes.filter.frequency as unknown as AudioParam,
          lane,
          fromBeat,
          untilBeat,
          startAtSec,
          bpm,
          (hz) => Math.max(20, Math.min(20000, hz)),
        );
      }
    }
  }

  // Schedule clip audio segments
  const segments = computeClipSegments(project, fromBeat, untilBeat);
  for (const seg of segments) {
    const tNodes = graph.tracks.get(seg.trackId);
    if (!tNodes) continue;
    const buf = buffers.get(seg.assetId, seg.reverse);
    if (!buf) continue;

    const when = startAtSec + beatsToSec(seg.startBeat - fromBeat, bpm);
    const src = graph.rawCtx.createBufferSource();
    src.buffer = buf;

    const clipGain = graph.rawCtx.createGain();
    const targetGain = dbToGain(seg.gainDb);

    if (seg.fadeInSec > 0) {
      clipGain.gain.value = 0;
      clipGain.gain.setValueAtTime(0, when);
      clipGain.gain.linearRampToValueAtTime(targetGain, when + seg.fadeInSec);
    } else {
      clipGain.gain.value = targetGain;
      clipGain.gain.setValueAtTime(targetGain, when);
    }

    if (seg.fadeOutSec > 0) {
      const fadeOutStart = Math.max(when + seg.fadeInSec, when + seg.durationSec - seg.fadeOutSec);
      clipGain.gain.setValueAtTime(targetGain, fadeOutStart);
      clipGain.gain.linearRampToValueAtTime(0, when + seg.durationSec);
    }

    src.connect(clipGain);
    clipGain.connect(tNodes.input);
    const safeOffset = Math.min(buf.duration, Math.max(0, seg.offsetSec));
    const safeDur = Math.max(0, Math.min(seg.durationSec, buf.duration - safeOffset));
    if (safeDur > 0) {
      src.start(when, safeOffset, safeDur);
      handles.push({
        stop: () => {
          try {
            src.stop();
          } catch {
            // Already stopped
          }
          src.disconnect();
          clipGain.disconnect();
        },
      });
    }
  }

  // Schedule MIDI & Sequencer pattern clips on arrangement tracks
  for (const pc of Object.values(project.daw.patternClips ?? {})) {
    const tNodes = graph.tracks.get(pc.trackId);
    if (!tNodes) continue;
    const pcStart = pc.startBeat;
    const pcEnd = pc.startBeat + pc.durationBeats;
    const winStart = Math.max(fromBeat, pcStart);
    const winEnd = Math.min(untilBeat, pcEnd);
    if (winEnd <= winStart + 1e-6) continue;

    if (pc.kind === 'midi') {
      const mc = project.midi.clips[pc.refId];
      if (!mc) continue;
      const baseBeats = Math.max(4, mc.lengthBars * 4);
      const track = project.daw.tracks[pc.trackId];
      const inst = track?.instrument ?? mc.instrument;
      const firstCycle = pc.loop ? Math.max(0, Math.floor((winStart - pcStart) / baseBeats)) : 0;
      const lastCycle = pc.loop ? Math.max(0, Math.floor((winEnd - pcStart - 1e-6) / baseBeats)) : 0;

      for (let cycle = firstCycle; cycle <= lastCycle; cycle++) {
        const cycleStart = pcStart + cycle * baseBeats;
        for (const n of mc.notes) {
          if (n.startBeat >= baseBeats) continue;
          const absBeat = cycleStart + n.startBeat;
          if (absBeat < winStart - 1e-6 || absBeat >= winEnd - 1e-6) continue;
          const when = startAtSec + beatsToSec(absBeat - fromBeat, bpm);
          const durBeats = Math.min(n.durationBeats, Math.max(0.05, pcEnd - absBeat));
          const durationSec = beatsToSec(durBeats, bpm);

          if (inst === 'sampler') {
            const padId = midiPitchToPadId(n.pitch);
            const pad = padId ? project.sampler.pads[padId] : undefined;
            if (!pad) continue;
            const res = resolvePadSourceRegion(pad, project.assets, project.sampler.slicesByAsset);
            if (!res) continue;
            const buf = buffers.get(res.asset.id, pad.reverse);
            if (!buf) continue;
            scheduleSingleVoice({
              ctx: graph.rawCtx,
              destination: tNodes.input,
              buffer: buf,
              pad,
              regionStartSec: res.startSec,
              regionEndSec: res.endSec,
              usesVariantBuffer: false,
              when,
              gateDurationSec: durationSec,
              registerLive: false,
              gainMultiplier: Math.max(0.05, Math.min(1, n.velocity)) * dbToGain(mc.gainDb + pc.gainDb),
            });
          } else {
            scheduleMidiNote({
              ctx: graph.rawCtx,
              destination: tNodes.input,
              instrument: inst,
              pitch: n.pitch,
              velocity: n.velocity,
              gainDb: mc.gainDb + pc.gainDb,
              when,
              durationSec,
              pianoBuffers,
            });
          }
        }
      }
      continue;
    }

    const seq = project.sequencer.sequences[pc.refId];
    if (!seq) continue;
    const seqSteps = Math.max(16, (seq.lengthBars ?? 1) * 16);
    const baseBeats = (seqSteps / 16) * 4;
    const anyRowSolo = seq.rows.some((r) => r.solo);
    const firstCycle = pc.loop ? Math.max(0, Math.floor((winStart - pcStart) / baseBeats)) : 0;
    const lastCycle = pc.loop ? Math.max(0, Math.floor((winEnd - pcStart - 1e-6) / baseBeats)) : 0;

    for (let cycle = firstCycle; cycle <= lastCycle; cycle++) {
      const cycleStart = pcStart + cycle * baseBeats;
      for (let s = 0; s < seqSteps; s++) {
        const barInCycle = Math.floor(s / 16);
        const stepInBar = s % 16;
        const absBeat = cycleStart + barInCycle * 4 + stepStartBeat(stepInBar, seq.swing);
        if (absBeat < winStart - 1e-6 || absBeat >= winEnd - 1e-6) continue;
        const when = startAtSec + beatsToSec(absBeat - fromBeat, bpm);

        for (const row of seq.rows) {
          if (row.mute || (anyRowSolo && !row.solo)) continue;
          const stepVal = row.steps[s] ?? 0;
          if (stepVal === 0) continue;
          const velGain = (stepVal === 2 ? 1.0 : 0.75) * dbToGain(pc.gainDb);

          if (row.source.kind === 'builtin') {
            triggerBuiltinDrumVoice({
              ctx: graph.rawCtx,
              destination: tNodes.input,
              voice: row.source.voice,
              tune: row.source.tune,
              decay: row.source.decay,
              velocityGain: velGain,
              rowGainDb: row.gainDb,
              pan: row.pan,
              when,
            });
          } else if (row.source.kind === 'asset') {
            const buf = buffers.get(row.source.assetId, false);
            if (!buf) continue;
            const src = graph.rawCtx.createBufferSource();
            src.buffer = buf;
            const g = graph.rawCtx.createGain();
            g.gain.setValueAtTime(velGain * dbToGain(row.gainDb), when);
            const p = graph.rawCtx.createStereoPanner();
            p.pan.setValueAtTime(Math.max(-1, Math.min(1, row.pan)), when);
            src.connect(g);
            g.connect(p);
            p.connect(tNodes.input);
            const offset = Math.max(0, Math.min(buf.duration - 0.005, row.source.startSec));
            const dur = Math.max(0.01, Math.min(buf.duration - offset, row.source.endSec - offset));
            src.start(when, offset, dur);
            handles.push({
              stop: () => {
                try {
                  src.stop();
                } catch {
                  // Already stopped
                }
              },
            });
          } else if (row.source.kind === 'pad') {
            const pad = project.sampler.pads[row.source.padId];
            if (!pad) continue;
            const res = resolvePadSourceRegion(pad, project.assets, project.sampler.slicesByAsset);
            if (!res) continue;
            const buf = buffers.get(res.asset.id, pad.reverse);
            if (!buf) continue;
            scheduleSingleVoice({
              ctx: graph.rawCtx,
              destination: tNodes.input,
              buffer: buf,
              pad,
              regionStartSec: res.startSec,
              regionEndSec: res.endSec,
              usesVariantBuffer: false,
              when,
              registerLive: false,
              gainMultiplier: velGain * dbToGain(row.gainDb),
            });
          }
        }
      }
    }
  }

  return handles;
}
