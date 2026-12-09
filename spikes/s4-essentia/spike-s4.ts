function makeClickMono(bpm: number, bars: number, sr: number): Float32Array {
  const beats = bars * 4;
  const secPerBeat = 60 / bpm;
  const total = Math.ceil(beats * secPerBeat * sr);
  const out = new Float32Array(total);
  const clickLen = Math.floor(0.025 * sr);
  for (let b = 0; b < beats; b++) {
    const start = Math.round(b * secPerBeat * sr);
    const freq = b % 4 === 0 ? 1500 : 1000;
    for (let i = 0; i < clickLen && start + i < total; i++) {
      const t = i / sr;
      out[start + i] = Math.sin(2 * Math.PI * freq * t) * Math.exp(-t * 140) * 0.7;
    }
  }
  return out;
}

function makeChordsMono(chordsMidi: number[][], secPerChord: number, sr: number): Float32Array {
  const total = Math.ceil(chordsMidi.length * secPerChord * sr);
  const out = new Float32Array(total);
  chordsMidi.forEach((chord, idx) => {
    const start = Math.round(idx * secPerChord * sr);
    const len = Math.round(secPerChord * sr);
    for (let i = 0; i < len && start + i < total; i++) {
      const t = i / sr;
      let sum = 0;
      for (const m of chord) {
        const hz = 440 * Math.pow(2, (m - 69) / 12);
        sum += Math.sin(2 * Math.PI * hz * t);
      }
      out[start + i] = (sum / chord.length) * 0.5;
    }
  });
  return out;
}

function makePerfMono(durationSec: number, sr: number): Float32Array {
  const total = Math.ceil(durationSec * sr);
  const out = new Float32Array(total);
  // Clicks at 120 BPM + low-level noise
  const clickLen = Math.floor(0.02 * sr);
  for (let t = 0; t < durationSec; t += 0.5) {
    const start = Math.round(t * sr);
    for (let i = 0; i < clickLen && start + i < total; i++) {
      const lt = i / sr;
      out[start + i] = Math.sin(2 * Math.PI * 1000 * lt) * Math.exp(-lt * 140) * 0.6;
    }
  }
  return out;
}

function analyzeInWorker(
  worker: Worker,
  id: number,
  pcmMono44k: Float32Array,
  pcmMonoOriginal: Float32Array,
  sampleRate: number,
): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const handler = (e: MessageEvent) => {
      if (e.data.id === id) {
        worker.removeEventListener('message', handler);
        resolve(e.data);
      }
    };
    worker.addEventListener('message', handler);
    worker.postMessage({ id, pcmMono44k, pcmMonoOriginal, sampleRate }, [
      pcmMono44k.buffer,
      pcmMonoOriginal.buffer,
    ]);
  });
}

export async function runS4() {
  const worker = new Worker(new URL('./essentia.worker.ts', import.meta.url), { type: 'module' });
  const results: Record<string, unknown> = {};

  for (const bpm of [90, 120, 140]) {
    const pcm44 = makeClickMono(bpm, 16, 44100);
    const pcm48 = makeClickMono(bpm, 16, 48000);
    results[`click_${bpm}`] = await analyzeInWorker(worker, bpm, pcm44, pcm48, 48000);
  }

  const cMaj44 = makeChordsMono(
    [
      [60, 64, 67],
      [65, 69, 72],
      [67, 71, 74],
      [60, 64, 67],
    ],
    2,
    44100,
  );
  const cMaj48 = makeChordsMono(
    [
      [60, 64, 67],
      [65, 69, 72],
      [67, 71, 74],
      [60, 64, 67],
    ],
    2,
    48000,
  );
  results['c_major'] = await analyzeInWorker(worker, 200, cMaj44, cMaj48, 48000);

  const aMin44 = makeChordsMono(
    [
      [57, 60, 64],
      [62, 65, 69],
      [64, 67, 71],
      [57, 60, 64],
    ],
    2,
    44100,
  );
  const aMin48 = makeChordsMono(
    [
      [57, 60, 64],
      [62, 65, 69],
      [64, 67, 71],
      [57, 60, 64],
    ],
    2,
    48000,
  );
  results['a_minor'] = await analyzeInWorker(worker, 201, aMin44, aMin48, 48000);

  const perf3m44 = makePerfMono(180, 44100);
  const perf3m48 = makePerfMono(180, 48000);
  results['perf_3min'] = await analyzeInWorker(worker, 300, perf3m44, perf3m48, 48000);

  const perf10m44 = makePerfMono(600, 44100);
  const perf10m48 = makePerfMono(600, 48000);
  results['perf_10min'] = await analyzeInWorker(worker, 301, perf10m44, perf10m48, 48000);

  worker.terminate();
  return results;
}

(window as unknown as Record<string, unknown>)['__runS4'] = runS4;
