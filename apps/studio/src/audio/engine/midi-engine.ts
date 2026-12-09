import type { MidiClip } from '../../state/schema.js';
import { beatsToSec } from '../dsp/time.js';
import { createMasterChain } from './master.js';
import {
  loadPianoSampleBuffers,
  scheduleMidiNote,
  type MidiLiveVoice,
} from './midi-instruments.js';

export async function renderMidiClipOffline(params: {
  clip: MidiClip;
  bpm: number;
  masterGainDb?: number;
  seamlessSecondPass?: boolean;
}): Promise<AudioBuffer> {
  const { clip, bpm, masterGainDb, seamlessSecondPass } = params;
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

  for (let pass = 0; pass < passes; pass++) {
    const passBeatOffset = pass * clipBeats;
    for (const n of sortedNotes) {
      if (n.startBeat >= clipBeats) continue;
      const when = beatsToSec(passBeatOffset + n.startBeat, bpm);
      const durationSec = beatsToSec(n.durationBeats, bpm);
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
