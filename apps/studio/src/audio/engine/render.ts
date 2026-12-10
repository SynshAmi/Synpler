import * as Tone from 'tone';
import type { Project } from '../../state/schema.js';
import { beatsToSec } from '../dsp/time.js';
import type { BufferLookup } from './buffer-cache.js';
import { STUDIO_SAMPLE_RATE } from './context.js';
import { buildDawGraph, scheduleDaw } from './graph.js';
import { loadPianoSampleBuffers } from './midi-instruments.js';

export interface RenderDawOptions {
  tailSec?: number;
  includeTrackIds?: Set<string>;
}

const OFFLINE_PREROLL_SEC = 0.05;

export async function renderDaw(
  project: Project,
  range: { fromBeat: number; untilBeat: number },
  buffers: BufferLookup,
  opts: RenderDawOptions = {},
): Promise<AudioBuffer> {
  const tailSec = opts.tailSec ?? 0;
  const mainSec = Math.max(0.01, beatsToSec(range.untilBeat - range.fromBeat, project.bpm));
  const totalSec = OFFLINE_PREROLL_SEC + mainSec + Math.max(0, tailSec);

  const pianoBuffers = await loadPianoSampleBuffers(
    new OfflineAudioContext(1, 1, STUDIO_SAMPLE_RATE),
  ).catch(() => undefined);

  const toneBuf = await Tone.Offline(
    (context) => {
      const raw = context.rawContext;
      const graph = buildDawGraph(raw, context, project, raw.destination, {
        withLiveBuses: false,
        includeTrackIds: opts.includeTrackIds,
      });
      scheduleDaw(
        graph,
        project,
        buffers,
        range.fromBeat,
        range.untilBeat,
        OFFLINE_PREROLL_SEC,
        pianoBuffers,
      );
    },
    totalSec,
    2,
    STUDIO_SAMPLE_RATE,
  );

  const rawBuf = toneBuf.get();
  if (!rawBuf) {
    throw new Error('Offline render produced no AudioBuffer.');
  }
  const prerollSamples = Math.round(OFFLINE_PREROLL_SEC * rawBuf.sampleRate);
  const outSamples = Math.max(1, rawBuf.length - prerollSamples);
  const trimmed = new AudioBuffer({
    length: outSamples,
    numberOfChannels: rawBuf.numberOfChannels,
    sampleRate: rawBuf.sampleRate,
  });
  for (let ch = 0; ch < rawBuf.numberOfChannels; ch++) {
    trimmed.copyToChannel(rawBuf.getChannelData(ch).subarray(prerollSamples), ch);
  }
  return trimmed;
}
