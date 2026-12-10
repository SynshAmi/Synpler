import type { MidiClip, Project } from '../../state/schema.js';
import { midiPitchToPadId } from '../dsp/midi-editor.js';
import { beatsToSec, dbToGain } from '../dsp/time.js';
import { bufferCache } from './buffer-cache.js';
import { createMasterChain } from './master.js';
import {
  loadPianoSampleBuffers,
  scheduleMidiNote,
  type MidiLiveVoice,
} from './midi-instruments.js';
import { resolvePadSourceRegion, scheduleSingleVoice } from './sampler-engine.js';

export async function renderMidiClipOffline(params: {
  clip: MidiClip;
  bpm: number;
  masterGainDb?: number;
  seamlessSecondPass?: boolean;
  project?: Project;
}): Promise<AudioBuffer> {
  const { clip, bpm, masterGainDb, seamlessSecondPass, project } = params;
  const sr = 48000;
  const clipBeats = clip.lengthBars * 4;
  const passDurSec = beatsToSec(clipBeats, bpm);
  const passes = seamlessSecondPass ? 2 : 1;
  const totalFrames = Math.max(64, Math.ceil(passDurSec * passes * sr));

  const offline = new OfflineAudioContext(2, totalFrames, sr);
  const pianoBuffers =
    clip.instrument === 'piano' ? await loadPianoSampleBuffers(offline) : undefined;

  const master = createMasterChain(
    offline,
    undefined,
    masterGainDb ?? 0,
    offline.destination,
  );

  const activeVoices: MidiLiveVoice[] = [];
  const sortedNotes = [...clip.notes].sort(
    (a, b) => a.startBeat - b.startBeat || a.pitch - b.pitch,
  );

  const samplerBuffers = new Map<string, AudioBuffer>();
  if (clip.instrument === 'sampler' && project) {
    for (const n of sortedNotes) {
      const padId = midiPitchToPadId(n.pitch);
      const pad = padId ? project.sampler.pads[padId] : undefined;
      if (!pad) continue;
      const resolved = resolvePadSourceRegion(pad, project.assets, project.sampler.slicesByAsset);
      if (!resolved) continue;
      const bufKey = `${resolved.asset.id}:${pad.reverse ? 'rev' : 'fwd'}`;
      if (!samplerBuffers.has(bufKey)) {
        const buf = await bufferCache.getBufferWithReverse(project.id, resolved.asset, pad.reverse);
        samplerBuffers.set(bufKey, buf);
      }
    }
  }

  for (let pass = 0; pass < passes; pass++) {
    const passBeatOffset = pass * clipBeats;
    for (const n of sortedNotes) {
      if (n.startBeat >= clipBeats) continue;
      const when = beatsToSec(passBeatOffset + n.startBeat, bpm);
      const durationSec = beatsToSec(n.durationBeats, bpm);
      if (clip.instrument === 'sampler' && project) {
        const padId = midiPitchToPadId(n.pitch);
        const pad = padId ? project.sampler.pads[padId] : undefined;
        if (!pad) continue;
        const resolved = resolvePadSourceRegion(pad, project.assets, project.sampler.slicesByAsset);
        if (!resolved) continue;
        const buf = samplerBuffers.get(`${resolved.asset.id}:${pad.reverse ? 'rev' : 'fwd'}`);
        if (!buf) continue;
        scheduleSingleVoice({
          ctx: offline,
          destination: master.moduleBus,
          buffer: buf,
          pad,
          regionStartSec: resolved.startSec,
          regionEndSec: resolved.endSec,
          usesVariantBuffer: false,
          when,
          gateDurationSec: durationSec,
          registerLive: false,
          gainMultiplier: Math.max(0.05, Math.min(1, n.velocity)) * dbToGain(clip.gainDb),
        });
        continue;
      }
      scheduleMidiNote({
        ctx: offline,
        destination: master.moduleBus,
        instrument: clip.instrument,
        pitch: n.pitch,
        velocity: n.velocity,
        gainDb: clip.gainDb,
        when,
        durationSec,
        pianoBuffers,
        activeVoices,
      });
    }
  }

  const fullRendered = await offline.startRendering();
  master.dispose();

  if (!seamlessSecondPass) {
    return fullRendered;
  }

  const passFrames = Math.round(passDurSec * sr);
  const sliceFrames = Math.min(passFrames, fullRendered.length - passFrames);
  const outCtx = new OfflineAudioContext(2, Math.max(64, sliceFrames), sr);
  const trimmed = outCtx.createBuffer(2, Math.max(64, sliceFrames), sr);
  for (let ch = 0; ch < 2; ch++) {
    const srcArr = fullRendered.getChannelData(ch);
    trimmed.copyToChannel(srcArr.subarray(passFrames, passFrames + sliceFrames), ch);
  }
  return trimmed;
}
