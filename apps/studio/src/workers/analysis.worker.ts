import * as Comlink from 'comlink';
import { computePcmTonalityMetrics, sanitizeMusicAnalysis } from '@synpler/shared';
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
    const tonality = computePcmTonalityMetrics(pcmMono, sampleRate);

    let loudnessLufs: number | undefined;
    let rawBpm: number | undefined;
    let rawBpmConfidence: number | undefined;
    let rawBeatsSec: number[] | undefined;
    let rawKey: string | undefined;
    let rawScale: 'major' | 'minor' | undefined;
    let rawKeyStrength: number | undefined;
    let onsetsSec: number[] = [];

    const hasAudioEnergy = peakDb > -50 && tonality.rmsDb > -62;

    if (hasAudioEnergy && pcmMono.length >= 4096) {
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

        if (durationSec >= 1.0 && tonality.tonalFraction >= 0.42) {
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
              rawKey = keyRes.key;
              rawScale = keyRes.scale === 'minor' ? 'minor' : 'major';
              rawKeyStrength = roundTo(keyRes.strength, 3);
            }
          } catch {
            // Non-tonal or short signal
          }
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

    if (hasAudioEnergy && durationSec >= 2.0) {
      const pcm44 = resampleMonoLinear(pcmMono, sampleRate, 44100);
      const vec44 = ess.arrayToVector(pcm44);
      try {
        const rhythm = ess.RhythmExtractor2013(vec44, 240, 'multifeature', 40);
        try {
          const ticks = ess.vectorToArray(rhythm.ticks);
          if (Number.isFinite(rhythm.bpm) && rhythm.bpm > 0) {
            rawBpm = roundTo(rhythm.bpm, 1);
            rawBpmConfidence = roundTo(rhythm.confidence, 3);
            rawBeatsSec = Array.from(ticks, (t) => roundTo(t, 4));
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

    const sanitized = sanitizeMusicAnalysis({
      peakDb,
      rmsDb: tonality.rmsDb,
      tonalFraction: tonality.tonalFraction,
      durationSec,
      bpm: rawBpm,
      bpmConfidence: rawBpmConfidence,
      beatCount: rawBeatsSec?.length,
      key: rawKey,
      scale: rawScale,
      keyStrength: rawKeyStrength,
    });

    const hasValidBpm = sanitized.bpm !== undefined;
    const hasValidKey = sanitized.key !== undefined;

    return {
      status: 'done',
      peakDb,
      loudnessLufs,
      bpm: sanitized.bpm,
      bpmConfidence: hasValidBpm ? sanitized.bpmConfidence : undefined,
      bpmConfidenceLevel:
        hasValidBpm && sanitized.bpmConfidence !== undefined
          ? bpmConfidenceLevel(sanitized.bpmConfidence)
          : undefined,
      beatsSec: hasValidBpm ? rawBeatsSec : undefined,
      firstDownbeatSec: hasValidBpm ? (rawBeatsSec?.[0] ?? 0) : undefined,
      key: hasValidKey ? sanitized.key : undefined,
      scale: hasValidKey ? sanitized.scale : undefined,
      keyStrength: hasValidKey ? sanitized.keyStrength : undefined,
      bpmNote: sanitized.bpmNote,
      keyNote: sanitized.keyNote,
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
    const notes = [raw.bpmNote, raw.keyNote].filter((n): n is string => Boolean(n));
    self.postMessage({
      type: 'synpler:analyze-result',
      id: msg.id,
      ok: true,
      result: {
        bpm: raw.bpm,
        bpmConfidence: raw.bpmConfidence,
        key: raw.key,
        scale: raw.scale,
        keyStrength: raw.keyStrength,
        bpmNote: raw.bpmNote,
        keyNote: raw.keyNote,
        note: notes.length > 0 ? notes.join(' ') : undefined,
      },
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
