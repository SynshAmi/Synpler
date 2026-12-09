import './worker-window-shim.js';
import * as Comlink from 'comlink';
import * as tf from '@tensorflow/tfjs';
import {
  BasicPitch,
  noteFramesToTime,
  outputToNotesPoly,
} from '@spotify/basic-pitch';

export interface MidiExtractOptions {
  onsetThreshold: number;
  frameThreshold: number;
  minNoteLenFrames: number;
  minHz?: number;
  maxHz?: number;
}

export interface MidiExtractOutput {
  backend: string;
  notes: Array<{
    pitchMidi: number;
    startSec: number;
    durationSec: number;
    velocity: number;
  }>;
}

const api = {
  async extractMidi(
    pcm22050: Float32Array,
    modelUrl: string,
    opts: MidiExtractOptions,
    onProgress?: (pct: number) => void,
  ): Promise<MidiExtractOutput> {
    if (typeof (globalThis as Record<string, unknown>)['window'] === 'undefined') {
      (globalThis as Record<string, unknown>)['window'] = globalThis;
    }

    try {
      await tf.setBackend('webgl');
    } catch {
      await tf.setBackend('cpu');
    }
    await tf.ready();

    const bp = new BasicPitch(modelUrl);
    const frames: number[][] = [];
    const onsets: number[][] = [];
    const contours: number[][] = [];

    await bp.evaluateModel(
      pcm22050,
      (f, o, c) => {
        frames.push(...f);
        onsets.push(...o);
        contours.push(...c);
      },
      (pct) => {
        onProgress?.(pct);
      },
    );

    const events = outputToNotesPoly(
      frames,
      onsets,
      opts.onsetThreshold,
      opts.frameThreshold,
      opts.minNoteLenFrames,
      true,
      opts.maxHz ?? null,
      opts.minHz ?? null,
    );
    const timed = noteFramesToTime(events).sort(
      (a, b) => a.startTimeSeconds - b.startTimeSeconds,
    );

    return {
      backend: tf.getBackend(),
      notes: timed.map((n) => ({
        pitchMidi: n.pitchMidi,
        startSec: Math.round(n.startTimeSeconds * 10000) / 10000,
        durationSec: Math.round(n.durationSeconds * 10000) / 10000,
        velocity: Math.max(0.1, Math.min(1, n.amplitude)),
      })),
    };
  },
};

export type MidiWorkerApi = typeof api;

Comlink.expose(api);
