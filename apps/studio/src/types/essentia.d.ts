declare module 'essentia.js/dist/essentia-wasm.es.js' {
  export const EssentiaWASM: unknown;
}

declare module 'essentia.js/dist/essentia.js-core.es.js' {
  export interface EssentiaVector {
    delete(): void;
    size(): number;
  }

  export default class Essentia {
    constructor(wasm: unknown);
    arrayToVector(arr: Float32Array): EssentiaVector;
    vectorToArray(vec: EssentiaVector): Float32Array;
    RhythmExtractor2013(
      signal: EssentiaVector,
      maxTempo?: number,
      method?: string,
      minTempo?: number,
    ): {
      bpm: number;
      confidence: number;
      ticks: EssentiaVector;
    };
    KeyExtractor(
      audio: EssentiaVector,
      averageDetuningCorrection?: boolean,
      frameSize?: number,
      hopSize?: number,
      hpcpSize?: number,
      maxFrequency?: number,
      maximumSpectralPeaks?: number,
      minFrequency?: number,
      pcpThreshold?: number,
      profileType?: string,
      sampleRate?: number,
    ): {
      key: string;
      scale: 'major' | 'minor';
      strength: number;
    };
    LoudnessEBUR128(
      leftSignal: EssentiaVector,
      rightSignal: EssentiaVector,
      hopSize?: number,
      sampleRate?: number,
      startAtZero?: boolean,
    ): {
      integratedLoudness: number;
    };
    SuperFluxExtractor(
      signal: EssentiaVector,
      combine?: number,
      frameSize?: number,
      hopSize?: number,
      ratioThreshold?: number,
      sampleRate?: number,
      threshold?: number,
    ): {
      onsets: EssentiaVector;
    };
  }
}
