import SignalsmithStretch from 'signalsmith-stretch';

const SAMPLE_RATE = 48000;

function makeSine(freqHz: number, durationSec: number): [Float32Array, Float32Array] {
  const n = Math.floor(durationSec * SAMPLE_RATE);
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SAMPLE_RATE;
    const env = Math.min(1, t / 0.01) * Math.min(1, (durationSec - t) / 0.01);
    const v = Math.sin(2 * Math.PI * freqHz * t) * 0.5 * env;
    l[i] = v;
    r[i] = v;
  }
  return [l, r];
}

function estimateFreqZeroCrossing(buf: Float32Array, sampleRate: number): number {
  // Analyze middle 50% to avoid fade edges
  const start = Math.floor(buf.length * 0.25);
  const end = Math.floor(buf.length * 0.75);
  let first = -1;
  let last = -1;
  let crossings = 0;
  for (let i = start + 1; i < end; i++) {
    if ((buf[i - 1] ?? 0) <= 0 && (buf[i] ?? 0) > 0) {
      if (first === -1) first = i;
      last = i;
      crossings++;
    }
  }
  if (crossings < 2 || last <= first) return 0;
  return ((crossings - 1) * sampleRate) / (last - first);
}

async function renderStretch(
  channels: [Float32Array, Float32Array],
  semitones: number,
  rate: number,
): Promise<{ rendered: AudioBuffer; elapsedMs: number }> {
  const inputDur = channels[0].length / SAMPLE_RATE;
  const targetDur = inputDur / rate;
  const ctx = new OfflineAudioContext(2, Math.ceil(targetDur * SAMPLE_RATE), SAMPLE_RATE);
  const t0 = performance.now();
  console.log('S7: creating SignalsmithStretch node...');
  const stretch = await SignalsmithStretch(ctx);
  console.log('S7: node created, adding buffers...');
  await stretch.addBuffers([channels[0].slice(), channels[1].slice()]);
  console.log('S7: buffers added, starting render...');
  stretch.connect(ctx.destination);
  stretch.schedule({
    active: true,
    output: 0,
    input: 0,
    rate,
    semitones,
  });
  const rendered = await ctx.startRendering();
  console.log('S7: render done');
  const elapsedMs = performance.now() - t0;
  return { rendered, elapsedMs };
}

export async function runS7() {
  const sine4s = makeSine(440, 4);

  // Test 1: pitch +5 semitones, speed 1.0 (expected ~587.33 Hz, duration 4.0s)
  const p5 = await renderStretch(sine4s, 5, 1.0);
  const freq1 = estimateFreqZeroCrossing(p5.rendered.getChannelData(0), SAMPLE_RATE);
  const expectedFreq1 = 440 * Math.pow(2, 5 / 12);
  const centsErr1 = 1200 * Math.log2(freq1 / expectedFreq1);

  // Test 2: pitch 0, speed 2.0 (expected ~440 Hz, duration 2.0s)
  const s2 = await renderStretch(sine4s, 0, 2.0);
  const freq2 = estimateFreqZeroCrossing(s2.rendered.getChannelData(0), SAMPLE_RATE);
  const centsErr2 = 1200 * Math.log2(freq2 / 440);

  return {
    pitchPlus5Speed1: {
      elapsedMs: Math.round(p5.elapsedMs),
      durationSec: Number((p5.rendered.length / SAMPLE_RATE).toFixed(4)),
      measuredHz: Number(freq1.toFixed(2)),
      expectedHz: Number(expectedFreq1.toFixed(2)),
      centsError: Number(centsErr1.toFixed(2)),
      pass: Math.abs(centsErr1) <= 10 && p5.elapsedMs < 1000,
    },
    pitch0Speed2: {
      elapsedMs: Math.round(s2.elapsedMs),
      durationSec: Number((s2.rendered.length / SAMPLE_RATE).toFixed(4)),
      measuredHz: Number(freq2.toFixed(2)),
      expectedHz: 440,
      centsError: Number(centsErr2.toFixed(2)),
      pass: Math.abs(centsErr2) <= 10 && s2.elapsedMs < 1000,
    },
  };
}

(window as unknown as Record<string, unknown>)['__runS7'] = runS7;
