import { describe, expect, it } from 'vitest';
import { computePcmTonalityMetrics, sanitizeMusicAnalysis } from '@synpler/shared';
import {
  bpmConfidenceLevel,
  computeSamplePeakDbfs,
  mergeMonoFromChannels,
  resampleMonoLinear,
  sensitivityToSuperFluxParams,
  toCamelotCode,
} from '../../src/audio/dsp/analysis.js';

describe('analysis DSP helpers', () => {
  it('maps major, minor, and enharmonic keys to Camelot codes', () => {
    expect(toCamelotCode('C', 'major')).toBe('8B');
    expect(toCamelotCode('A', 'minor')).toBe('8A');
    expect(toCamelotCode('Db', 'major')).toBe('3B');
    expect(toCamelotCode('C#', 'major')).toBe('3B');
    expect(toCamelotCode('D#', 'minor')).toBe('2A');
    expect(toCamelotCode('Eb', 'minor')).toBe('2A');
    expect(toCamelotCode('G#', 'minor')).toBe('1A');
  });

  it('classifies BPM confidence thresholds consistently', () => {
    expect(bpmConfidenceLevel(0.4)).toBe('low');
    expect(bpmConfidenceLevel(1.5)).toBe('medium');
    expect(bpmConfidenceLevel(3.0)).toBe('high');
  });

  it('computes sample peak in dBFS', () => {
    expect(computeSamplePeakDbfs(new Float32Array([0, 0.5, -0.25]))).toBeCloseTo(-6.02, 1);
    expect(computeSamplePeakDbfs(new Float32Array(128))).toBe(-120);
  });

  it('resamples mono PCM preserving duration accurately', () => {
    const srIn = 48000;
    const srOut = 44100;
    const durSec = 2.0;
    const input = new Float32Array(srIn * durSec);
    for (let i = 0; i < input.length; i++) {
      input[i] = Math.sin(2 * Math.PI * 440 * (i / srIn));
    }
    const resampled = resampleMonoLinear(input, srIn, srOut);
    expect(resampled.length).toBe(srOut * durSec);

    // Check zero-crossing frequency stays ~440 Hz
    let crossings = 0;
    for (let i = 1; i < resampled.length; i++) {
      if (resampled[i - 1]! <= 0 && resampled[i]! > 0) crossings++;
    }
    expect(Math.abs(crossings / durSec - 440)).toBeLessThan(1);
  });

  it('mixes channels to mono and bounds SuperFlux sensitivity', () => {
    const mono = mergeMonoFromChannels([
      new Float32Array([1, -1]),
      new Float32Array([0, 1]),
    ]);
    expect(mono[0]).toBeCloseTo(0.5);
    expect(mono[1]).toBeCloseTo(0);

    const low = sensitivityToSuperFluxParams(0);
    const high = sensitivityToSuperFluxParams(1);
    expect(high.threshold).toBeLessThan(low.threshold);
    expect(high.ratioThreshold).toBeLessThan(low.ratioThreshold);
  });

  it('distinguishes silence, noise, percussion, and pitched music in tonality & false-positive gates', () => {
    const sr = 44100;
    // 1. Silence
    const silence = new Float32Array(sr * 3);
    const silentTonality = computePcmTonalityMetrics(silence, sr);
    expect(silentTonality.rmsDb).toBe(-120);
    expect(silentTonality.tonalFraction).toBe(0);
    const silentRes = sanitizeMusicAnalysis({
      peakDb: -120,
      rmsDb: silentTonality.rmsDb,
      tonalFraction: silentTonality.tonalFraction,
      durationSec: 3,
      bpm: 84.7,
      bpmConfidence: 0,
      key: 'A',
      scale: 'minor',
      keyStrength: -1,
    });
    expect(silentRes.bpm).toBeUndefined();
    expect(silentRes.key).toBeUndefined();
    expect(silentRes.bpmNote).toContain('too quiet');

    // 2. White noise
    const noise = new Float32Array(sr * 3);
    let seed = 1;
    for (let i = 0; i < noise.length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      noise[i] = (seed / 0xffffffff - 0.5) * 0.4;
    }
    const noiseTonality = computePcmTonalityMetrics(noise, sr);
    expect(noiseTonality.tonalFraction).toBeLessThan(0.1);
    const noiseRes = sanitizeMusicAnalysis({
      peakDb: computeSamplePeakDbfs(noise),
      rmsDb: noiseTonality.rmsDb,
      tonalFraction: noiseTonality.tonalFraction,
      durationSec: 3,
      bpm: 106.6,
      bpmConfidence: 0,
      key: 'C',
      scale: 'major',
      keyStrength: 0.376,
    });
    expect(noiseRes.bpm).toBeUndefined();
    expect(noiseRes.key).toBeUndefined();

    // 3. Sparse drum hits keep valid BPM but reject fabricated key
    const drumOnly = sanitizeMusicAnalysis({
      peakDb: -1.6,
      rmsDb: -17.6,
      tonalFraction: 0.32,
      durationSec: 9.6,
      bpm: 99.9,
      bpmConfidence: 3.99,
      beatCount: 15,
      key: 'F#',
      scale: 'minor',
      keyStrength: 0.806,
    });
    expect(drumOnly.bpm).toBe(99.9);
    expect(drumOnly.key).toBeUndefined();
    expect(drumOnly.keyNote).toContain('Percussive or unpitched');

    // 4. Short clip under 2s skips BPM cleanly with explanation
    const shortClip = sanitizeMusicAnalysis({
      peakDb: -6,
      rmsDb: -12,
      tonalFraction: 0.9,
      durationSec: 1.1,
      bpm: 120,
      bpmConfidence: 2.5,
      beatCount: 2,
      key: 'C',
      scale: 'major',
      keyStrength: 0.9,
    });
    expect(shortClip.bpm).toBeUndefined();
    expect(shortClip.bpmNote).toContain('under 2s');
    expect(shortClip.key).toBe('C');

    // 5. Polyphonic harmonic audio preserves valid BPM & Key
    const chord = new Float32Array(sr * 4);
    for (let i = 0; i < chord.length; i++) {
      const t = i / sr;
      chord[i] =
        0.2 * Math.sin(2 * Math.PI * 261.63 * t) +
        0.2 * Math.sin(2 * Math.PI * 329.63 * t) +
        0.2 * Math.sin(2 * Math.PI * 392.0 * t);
    }
    const tonal = computePcmTonalityMetrics(chord, sr);
    expect(tonal.tonalFraction).toBeGreaterThan(0.8);
    const valid = sanitizeMusicAnalysis({
      peakDb: computeSamplePeakDbfs(chord),
      rmsDb: tonal.rmsDb,
      tonalFraction: tonal.tonalFraction,
      durationSec: 4,
      bpm: 124,
      bpmConfidence: 3.4,
      beatCount: 8,
      key: 'C',
      scale: 'major',
      keyStrength: 0.96,
    });
    expect(valid.bpm).toBe(124);
    expect(valid.key).toBe('C');
    expect(valid.scale).toBe('major');
    expect(valid.note).toBeUndefined();
  });
});
