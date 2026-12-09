import * as tf from '@tensorflow/tfjs';
import {
  BasicPitch,
  noteFramesToTime,
  outputToNotesPoly,
} from '@spotify/basic-pitch';

self.onmessage = async (event: MessageEvent) => {
  const { id, pcm22050, modelUrl, backend } = event.data as {
    id: number;
    pcm22050: Float32Array;
    modelUrl: string;
    backend?: string;
  };

  const t0 = performance.now();
  if (typeof (globalThis as Record<string, unknown>)['window'] === 'undefined') {
    (globalThis as Record<string, unknown>)['window'] = globalThis;
  }
  if (backend) {
    await tf.setBackend(backend);
  }
  await tf.ready();
  console.log(`S5 worker id=${id} tf backend=${tf.getBackend()} len=${pcm22050.length}`);

  const bp = new BasicPitch(modelUrl);
  const frames: number[][] = [];
  const onsets: number[][] = [];
  const contours: number[][] = [];

  let lastLogged = -1;
  await bp.evaluateModel(
    pcm22050,
    (f, o, c) => {
      frames.push(...f);
      onsets.push(...o);
      contours.push(...c);
    },
    (pct) => {
      const bucket = Math.floor(pct * 10);
      if (bucket > lastLogged) {
        lastLogged = bucket;
        console.log(`S5 id=${id} progress=${Math.round(pct * 100)}%`);
      }
    },
  );

  // Basic Pitch defaults: onsetThresh=0.5, frameThresh=0.3, minNoteLen=11 frames
  const noteEvents = outputToNotesPoly(frames, onsets, 0.5, 0.3, 11, true);
  const timed = noteFramesToTime(noteEvents);
  const elapsedMs = performance.now() - t0;

  self.postMessage({
    id,
    elapsedMs: Math.round(elapsedMs),
    backend: tf.getBackend(),
    noteCount: timed.length,
    notes: timed.map((n) => ({
      midi: n.pitchMidi,
      startSec: Number(n.startTimeSeconds.toFixed(3)),
      durationSec: Number(n.durationSeconds.toFixed(3)),
    })),
  });
};
