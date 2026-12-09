import * as Comlink from 'comlink';
import type {
  MidiExtractOptions,
  MidiExtractOutput,
  MidiWorkerApi,
} from './midi.worker.js';

export type { MidiExtractOptions, MidiExtractOutput };

export async function runMidiTranscriptionWorker(params: {
  pcm22050: Float32Array;
  options: MidiExtractOptions;
  onProgress?: (pct: number) => void;
  signal?: AbortSignal;
}): Promise<MidiExtractOutput> {
  const worker = new Worker(new URL('./midi.worker.ts', import.meta.url), {
    type: 'module',
  });
  const remote = Comlink.wrap<MidiWorkerApi>(worker);
  const modelUrl = new URL('/models/basic-pitch/model.json', window.location.origin).href;

  const onAbort = () => {
    worker.terminate();
  };
  if (params.signal) {
    if (params.signal.aborted) {
      worker.terminate();
      throw new DOMException('Cancelled', 'AbortError');
    }
    params.signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    const pcmCopy = new Float32Array(params.pcm22050);
    return await remote.extractMidi(
      Comlink.transfer(pcmCopy, [pcmCopy.buffer]),
      modelUrl,
      params.options,
      params.onProgress ? Comlink.proxy(params.onProgress) : undefined,
    );
  } finally {
    params.signal?.removeEventListener('abort', onAbort);
    worker.terminate();
  }
}
