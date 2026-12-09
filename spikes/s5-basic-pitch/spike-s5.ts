const SR = 22050;

function makeMelody22k(): { pcm: Float32Array; expected: Array<{ midi: number; startSec: number }> } {
  const notes = [
    { midi: 60, startSec: 0.0, durationSec: 0.45 },
    { midi: 62, startSec: 0.5, durationSec: 0.45 },
    { midi: 64, startSec: 1.0, durationSec: 0.45 },
    { midi: 67, startSec: 1.5, durationSec: 0.45 },
    { midi: 69, startSec: 2.0, durationSec: 0.45 },
    { midi: 67, startSec: 2.5, durationSec: 0.45 },
    { midi: 64, startSec: 3.0, durationSec: 0.45 },
    { midi: 60, startSec: 3.5, durationSec: 0.9 },
  ];
  const pcm = new Float32Array(Math.ceil(4.6 * SR));
  for (const n of notes) {
    const start = Math.round(n.startSec * SR);
    const len = Math.round(n.durationSec * SR);
    const hz = 440 * Math.pow(2, (n.midi - 69) / 12);
    for (let i = 0; i < len && start + i < pcm.length; i++) {
      const t = i / SR;
      const env = Math.min(1, t / 0.01) * Math.min(1, (n.durationSec - t) / 0.02);
      pcm[start + i] = Math.sin(2 * Math.PI * hz * t) * 0.6 * env;
    }
  }
  return { pcm, expected: notes.map((n) => ({ midi: n.midi, startSec: n.startSec })) };
}

function make3MinStem22k(): Float32Array {
  const pcm = new Float32Array(180 * SR);
  for (let i = 0; i < pcm.length; i++) {
    const t = i / SR;
    pcm[i] = Math.sin(2 * Math.PI * 220 * t) * 0.4;
  }
  return pcm;
}

function runWorker(worker: Worker, id: number, pcm22050: Float32Array, modelUrl: string, backend?: string) {
  return new Promise<Record<string, unknown>>((resolve) => {
    const handler = (e: MessageEvent) => {
      if (e.data.id === id) {
        worker.removeEventListener('message', handler);
        resolve(e.data);
      }
    };
    worker.addEventListener('message', handler);
    worker.postMessage({ id, pcm22050, modelUrl, backend }, [pcm22050.buffer]);
  });
}

export async function runS5() {
  const worker = new Worker(new URL('./midi.worker.ts', import.meta.url), { type: 'module' });
  const modelUrl = new URL('/node_modules/@spotify/basic-pitch/model/model.json', window.location.origin).href;

  const melody = makeMelody22k();
  const melodyRes = await runWorker(worker, 1, melody.pcm, modelUrl, 'webgl');

  const stem3m = make3MinStem22k();
  const perf3mRes = await runWorker(worker, 2, stem3m, modelUrl, 'webgl');

  worker.terminate();
  return {
    melodyExpected: melody.expected,
    melodyResult: melodyRes,
    perf3Min: {
      elapsedMs: perf3mRes['elapsedMs'],
      backend: perf3mRes['backend'],
      noteCount: perf3mRes['noteCount'],
    },
  };
}

(window as unknown as Record<string, unknown>)['__runS5'] = runS5;
