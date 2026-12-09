import { EssentiaWASM } from 'essentia.js/dist/essentia-wasm.es.js';
import Essentia from 'essentia.js/dist/essentia.js-core.es.js';

let essentiaInstance: InstanceType<typeof Essentia> | null = null;

function getEssentia() {
  if (!essentiaInstance) {
    essentiaInstance = new Essentia(EssentiaWASM);
  }
  return essentiaInstance;
}

self.onmessage = (event: MessageEvent) => {
  const { id, pcmMono44k, pcmMonoOriginal, sampleRate } = event.data as {
    id: number;
    pcmMono44k: Float32Array;
    pcmMonoOriginal: Float32Array;
    sampleRate: number;
  };

  const t0 = performance.now();
  const ess = getEssentia();

  const vec44 = ess.arrayToVector(pcmMono44k);
  const rhythm = ess.RhythmExtractor2013(vec44, 240, 'multifeature', 40);
  const ticksArr = ess.vectorToArray(rhythm.ticks);
  vec44.delete();

  const vecOrig = ess.arrayToVector(pcmMonoOriginal);
  const keyRes = ess.KeyExtractor(
    vecOrig,
    true,
    4096,
    4096,
    12,
    3500,
    60,
    25,
    0.2,
    'bgate',
    sampleRate,
  );
  const loudness = ess.LoudnessEBUR128(vecOrig, vecOrig, 0.1, sampleRate, false);
  vecOrig.delete();

  const elapsedMs = performance.now() - t0;
  self.postMessage({
    id,
    elapsedMs: Math.round(elapsedMs),
    bpm: Number(rhythm.bpm.toFixed(2)),
    bpmConfidence: Number(rhythm.confidence.toFixed(3)),
    beatCount: ticksArr.length,
    key: keyRes.key,
    scale: keyRes.scale,
    keyStrength: Number(keyRes.strength.toFixed(3)),
    integratedLoudness: Number(loudness.integratedLoudness.toFixed(2)),
  });
};
