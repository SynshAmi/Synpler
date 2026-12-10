import * as Comlink from 'comlink';
import { sanitizeMusicAnalysis } from '@synpler/shared';
import { EssentiaWASM } from 'essentia.js/dist/essentia-wasm.es.js';
import Essentia from 'essentia.js/dist/essentia.js-core.es.js';
import {
  bpmConfidenceLevel,
  computeSamplePeakDbfs,
  resampleMonoLinear,
  sensitivityToSuperFluxParams,
} from '../audio/dsp/analysis.js';
import type { Analysis } from '../state/schema.js';

const ANALYZER_VERSION = 'essentia-0.1.3-m2';

let essentiaInstance: Essentia | null = null;

function getEssentia(): Essentia {
  if (!essentiaInstance) {
    essentiaInstance = new Essentia(EssentiaWASM);
  }
  return essentiaInstance;
}

function roundTo(val: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

const analysisApi = {
  analyze(pcmMono: Float32Array, sampleRate: number): Analysis {
    const ess = getEssentia();
    const peakDb = computeSamplePeakDbfs(pcmMono);
    const durationSec = sampleRate > 0 ? pcmMono.length / sampleRate : 0;

    let loudnessLufs: number | undefined;
    let bpm: number | undefined;
    let bpmConfidence: number | undefined;
    let beatsSec: number[] | undefined;
    let firstDownbeatSec: number | undefined;
    let key: string | undefined;
    let scale: 'major' | 'minor' | undefined;
    let keyStrength: number | undefined;
    let onsetsSec: number[] = [];

    if (pcmMono.length >= 4096) {
      const vecOrig = ess.arrayToVector(pcmMono);
      try {
        if (durationSec >= 0.5) {
          try {
            const loud = ess.LoudnessEBUR128(vecOrig, vecOrig, 0.1, sampleRate, false);
            if (Number.isFinite(loud.integratedLoudness)) {
              loudnessLufs = roundTo(loud.integratedLoudness, 2);
            }
          } catch {
            // Very quiet or edge-case signal
          }
        }

        try {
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
          if (keyRes.key) {
            key = keyRes.key;
            scale = keyRes.scale === 'minor' ? 'minor' : 'major';
            keyStrength = roundTo(keyRes.strength, 3);
          }
        } catch {
          // Non-tonal or short signal
        }

        try {
          const { ratioThreshold, threshold } = sensitivityToSuperFluxParams(0.5);
          const sf = ess.SuperFluxExtractor(
            vecOrig,
            25,
            2048,
            512,
            ratioThreshold,
            sampleRate,
            threshold,
          );
          try {
            const arr = ess.vectorToArray(sf.onsets);
            onsetsSec = Array.from(arr, (t) => roundTo(t, 4));
          } finally {
            sf.onsets.delete();
          }
        } catch {
          onsetsSec = [];
        }
      } finally {
        vecOrig.delete();
      }
    }

    if (durationSec >= 2.0) {
      const pcm44 = resampleMonoLinear(pcmMono, sampleRate, 44100);
      const vec44 = ess.arrayToVector(pcm44);
      try {
        const rhythm = ess.RhythmExtractor2013(vec44, 240, 'multifeature', 40);
        try {
          const ticks = ess.vectorToArray(rhythm.ticks);
          if (Number.isFinite(rhythm.bpm) && rhythm.bpm > 0) {
            bpm = roundTo(rhythm.bpm, 1);
            bpmConfidence = roundTo(rhythm.confidence, 3);
            beatsSec = Array.from(ticks, (t) => roundTo(t, 4));
            firstDownbeatSec = beatsSec[0] ?? 0;
          }
        } finally {
          rhythm.ticks.delete();
        }
      } catch {
        // Non-rhythmic signal
      } finally {
        vec44.delete();
      }
    }

    return {
      status: 'done',
      peakDb,
      loudnessLufs,
      bpm,
      bpmConfidence,
      bpmConfidenceLevel: bpmConfidence !== undefined ? bpmConfidenceLevel(bpmConfidence) : undefined,
      beatsSec,
      firstDownbeatSec,
      key,
      scale,
      keyStrength,
      onsetsSec,
      analyzerVersion: ANALYZER_VERSION,
    };
  },

  onsets(pcmMono: Float32Array, sampleRate: number, sensitivity = 0.5): number[] {
    if (pcmMono.length < 2048) return [];
    const ess = getEssentia();
    const { ratioThreshold, threshold } = sensitivityToSuperFluxParams(sensitivity);
    const vec = ess.arrayToVector(pcmMono);
    try {
      const sf = ess.SuperFluxExtractor(vec, 25, 2048, 512, ratioThreshold, sampleRate, threshold);
      try {
        const arr = ess.vectorToArray(sf.onsets);
        return Array.from(arr, (t) => roundTo(t, 4));
      } finally {
        sf.onsets.delete();
      }
    } finally {
      vec.delete();
    }
  },
};

export type AnalysisWorkerApi = typeof analysisApi;

Comlink.expose(analysisApi);

self.addEventListener('message', (event: MessageEvent) => {
  const msg = event.data as {
    type?: string;
    id?: string;
    pcmMono?: Float32Array;
    sampleRate?: number;
  } | null;
  if (!msg || msg.type !== 'synpler:analyze' || !msg.id || !msg.pcmMono || !msg.sampleRate) {
    return;
  }
  try {
    const raw = analysisApi.analyze(msg.pcmMono, msg.sampleRate);
    const sanitized = sanitizeMusicAnalysis({
      peakDb: raw.peakDb ?? -120,
      durationSec: msg.pcmMono.length / msg.sampleRate,
      bpm: raw.bpm,
      bpmConfidence: raw.bpmConfidence,
      beatCount: raw.beatsSec?.length,
      key: raw.key,
      scale: raw.scale,
      keyStrength: raw.keyStrength,
    });
    self.postMessage({
      type: 'synpler:analyze-result',
      id: msg.id,
      ok: true,
      result: sanitized,
    });
  } catch (err) {
    self.postMessage({
      type: 'synpler:analyze-result',
      id: msg.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});
