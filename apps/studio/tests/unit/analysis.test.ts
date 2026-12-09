import { describe, expect, it } from 'vitest';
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
});
