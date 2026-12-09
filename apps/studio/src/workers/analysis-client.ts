import * as Comlink from 'comlink';
import type { Analysis } from '../state/schema.js';
import type { AnalysisWorkerApi } from './analysis.worker.js';

let proxy: Comlink.Remote<AnalysisWorkerApi> | null = null;

function getAnalysisWorker(): Comlink.Remote<AnalysisWorkerApi> {
  if (!proxy) {
    const worker = new Worker(new URL('./analysis.worker.ts', import.meta.url), {
      type: 'module',
    });
    proxy = Comlink.wrap<AnalysisWorkerApi>(worker);
  }
  return proxy;
}

export async function analyzeMonoInWorker(
  pcmMono: Float32Array,
  sampleRate: number,
): Promise<Analysis> {
  const copy = new Float32Array(pcmMono);
  return getAnalysisWorker().analyze(Comlink.transfer(copy, [copy.buffer]), sampleRate);
}

export async function detectOnsetsInWorker(
  pcmMono: Float32Array,
  sampleRate: number,
  sensitivity = 0.5,
): Promise<number[]> {
  const copy = new Float32Array(pcmMono);
  return getAnalysisWorker().onsets(
    Comlink.transfer(copy, [copy.buffer]),
    sampleRate,
    sensitivity,
  );
}
