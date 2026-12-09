import * as Tone from 'tone';
import { compareBuffers, type ParityResult } from './parity-math.js';

const SAMPLE_RATE = 48000;

function seededIr(ctx: BaseAudioContext, decaySec: number, preDelaySec: number): AudioBuffer {
  const length = Math.max(1, Math.floor((decaySec + preDelaySec) * ctx.sampleRate));
  const buf = ctx.createBuffer(2, length, ctx.sampleRate);
  const preSamples = Math.floor(preDelaySec * ctx.sampleRate);
  let seed = 0x517cc1b7;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };
  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    for (let i = preSamples; i < length; i++) {
      const t = (i - preSamples) / ctx.sampleRate;
      const env = Math.exp((-3 * t) / Math.max(0.05, decaySec));
      data[i] = rand() * env * 0.35;
    }
  }
  return buf;
}

function makeSafetyClipper(ctx: BaseAudioContext, ceilingDb = -0.3): WaveShaperNode {
  const ceiling = Math.pow(10, ceilingDb / 20);
  const ws = ctx.createWaveShaper();
  const n = 65536;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = Math.max(-ceiling, Math.min(ceiling, x));
  }
  ws.curve = curve;
  ws.oversample = 'none';
  return ws;
}

function makeDrumHitBuffer(ctx: BaseAudioContext): AudioBuffer {
  const len = Math.floor(0.25 * ctx.sampleRate);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let i = 0; i < len; i++) {
    const t = i / ctx.sampleRate;
    const freq = 55 + 120 * Math.exp(-t * 30);
    const s = Math.sin(2 * Math.PI * freq * t) * Math.exp(-t * 15) * 0.8;
    buf.getChannelData(0)[i] = s;
    buf.getChannelData(1)[i] = s;
  }
  return buf;
}

function makeRichToneBuffer(ctx: BaseAudioContext): AudioBuffer {
  const len = Math.floor(1.5 * ctx.sampleRate);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let i = 0; i < len; i++) {
    const t = i / ctx.sampleRate;
    const env = Math.min(1, t / 0.01) * Math.min(1, (1.5 - t) / 0.02);
    const s =
      (0.45 * Math.sin(2 * Math.PI * 220 * t) +
        0.3 * Math.sin(2 * Math.PI * 880 * t) +
        0.25 * Math.sin(2 * Math.PI * 3520 * t)) *
      env;
    buf.getChannelData(0)[i] = s;
    buf.getChannelData(1)[i] = s;
  }
  return buf;
}

interface ScenarioConfig {
  name: string;
  durationSec: number;
  lastEventSec: number;
  filterEnabled?: boolean;
  eqEnabled?: boolean;
  delayEnabled?: boolean;
  reverbEnabled?: boolean;
  automation?: boolean;
  masterGainDb?: number;
  loopCount?: number;
  trimAndFade?: boolean;
}

function buildAndSchedule(
  rawCtx: BaseAudioContext,
  toneCtx: Tone.BaseContext,
  cfg: ScenarioConfig,
  startAt: number,
  outNode: AudioNode,
) {
  Tone.setContext(toneCtx);
  const masterGain = new Tone.Gain(Math.pow(10, (cfg.masterGainDb ?? 0) / 20));
  const limiter = new Tone.Limiter(-1);
  const clipper = makeSafetyClipper(rawCtx, -0.3);

  Tone.connect(masterGain, limiter);
  Tone.connect(limiter, clipper);
  clipper.connect(outNode);

  // Track chain: input -> filter -> eq3 -> delay -> reverb -> trackGain -> panner -> masterGain
  const trackInput = new Tone.Gain(1);
  const filter = new Tone.Filter({
    type: 'lowpass',
    frequency: cfg.filterEnabled ? 600 : 20000,
    Q: cfg.filterEnabled ? 2 : 0.7,
  });
  const eq = new Tone.EQ3({
    low: cfg.eqEnabled ? 6 : 0,
    mid: cfg.eqEnabled ? -6 : 0,
    high: cfg.eqEnabled ? 4 : 0,
    lowFrequency: 250,
    highFrequency: 2500,
  });
  const delay = new Tone.FeedbackDelay({
    delayTime: 0.25,
    feedback: 0.35,
    wet: cfg.delayEnabled ? 0.45 : 0,
  });

  // Seeded ConvolverNode dry/wet
  const reverbDry = rawCtx.createGain();
  const reverbWet = rawCtx.createGain();
  const reverbSum = rawCtx.createGain();
  const wetAmt = cfg.reverbEnabled ? 0.4 : 0;
  reverbDry.gain.value = 1 - wetAmt;
  reverbWet.gain.value = wetAmt;
  const convolver = rawCtx.createConvolver();
  convolver.buffer = seededIr(rawCtx, 1.2, 0.02);

  const trackGain = rawCtx.createGain();
  const panner = rawCtx.createStereoPanner();

  Tone.connect(trackInput, filter);
  Tone.connect(filter, eq);
  Tone.connect(eq, delay);
  Tone.connect(delay, reverbDry);
  Tone.connect(delay, convolver);
  convolver.connect(reverbWet);
  reverbDry.connect(reverbSum);
  reverbWet.connect(reverbSum);
  reverbSum.connect(trackGain);
  trackGain.connect(panner);
  Tone.connect(panner, masterGain);

  if (cfg.automation) {
    trackGain.gain.setValueAtTime(0.3, startAt);
    trackGain.gain.linearRampToValueAtTime(1.0, startAt + 1.0);
    panner.pan.setValueAtTime(-0.8, startAt);
    panner.pan.linearRampToValueAtTime(0.8, startAt + 1.0);
    // Automate filter cutoff
    filter.frequency.setValueAtTime(300, startAt);
    filter.frequency.linearRampToValueAtTime(4000, startAt + 1.0);
  }

  const clipBuf = cfg.filterEnabled || cfg.eqEnabled || cfg.automation
    ? makeRichToneBuffer(rawCtx)
    : makeDrumHitBuffer(rawCtx);

  const loops = cfg.loopCount ?? 1;
  for (let i = 0; i < loops; i++) {
    const src = rawCtx.createBufferSource();
    src.buffer = clipBuf;
    const clipGain = rawCtx.createGain();
    const when = startAt + 0.05 + i * 0.4;
    if (cfg.trimAndFade) {
      clipGain.gain.setValueAtTime(0, when);
      clipGain.gain.linearRampToValueAtTime(1, when + 0.02);
      clipGain.gain.setValueAtTime(1, when + 0.16);
      clipGain.gain.linearRampToValueAtTime(0, when + 0.2);
      src.connect(clipGain);
      Tone.connect(clipGain, trackInput);
      src.start(when, 0.02, 0.18);
    } else {
      src.connect(clipGain);
      Tone.connect(clipGain, trackInput);
      src.start(when);
    }
  }

  return () => {
    masterGain.dispose();
    limiter.dispose();
    trackInput.dispose();
    filter.dispose();
    eq.dispose();
    delay.dispose();
  };
}

async function runScenario(cfg: ScenarioConfig): Promise<ParityResult> {
  // 1. Offline render using Tone.Offline
  const offBuf = await Tone.Offline((context) => {
    const raw = context.rawContext;
    buildAndSchedule(raw, context, cfg, 0, raw.destination);
  }, cfg.durationSec, 2, SAMPLE_RATE);

  // 2. Live capture via AudioWorklet tap on real AudioContext
  const liveCtx = new AudioContext({ sampleRate: SAMPLE_RATE });
  await liveCtx.resume();
  await liveCtx.audioWorklet.addModule(new URL('./tap.worklet.js', import.meta.url));
  const tap = new AudioWorkletNode(liveCtx, 'tap-processor');
  const sink = liveCtx.createGain();
  sink.gain.value = 0; // mute speakers in CI while still driving graph to destination
  tap.connect(sink);
  sink.connect(liveCtx.destination);

  const leftChunks: Float32Array[] = [];
  const rightChunks: Float32Array[] = [];
  const stoppedPromise = new Promise<void>((resolve) => {
    tap.port.onmessage = (e) => {
      if (e.data.type === 'block') {
        leftChunks.push(e.data.left);
        rightChunks.push(e.data.right);
      } else if (e.data.type === 'stopped') {
        resolve();
      }
    };
  });

  const toneLiveCtx = new Tone.Context(liveCtx);
  const startAt = liveCtx.currentTime + 0.08;
  const dispose = buildAndSchedule(liveCtx, toneLiveCtx, cfg, startAt, tap);
  tap.port.postMessage('start');

  await new Promise((r) => setTimeout(r, (cfg.durationSec + 0.2) * 1000));
  tap.port.postMessage('stop');
  await stoppedPromise;

  dispose();
  await liveCtx.close();

  const totalSamples = leftChunks.reduce((acc, c) => acc + c.length, 0);
  const liveL = new Float32Array(totalSamples);
  const liveR = new Float32Array(totalSamples);
  let pos = 0;
  for (let i = 0; i < leftChunks.length; i++) {
    liveL.set(leftChunks[i]!, pos);
    liveR.set(rightChunks[i]!, pos);
    pos += leftChunks[i]!.length;
  }

  return compareBuffers(
    cfg.name,
    liveL,
    liveR,
    offBuf.getChannelData(0),
    offBuf.getChannelData(1),
    SAMPLE_RATE,
    cfg.lastEventSec,
  );
}

export async function runAllScenarios(): Promise<ParityResult[]> {
  const scenarios: ScenarioConfig[] = [
    { name: 'single-clip', durationSec: 1.0, lastEventSec: 0.35 },
    { name: 'trimmed-faded', durationSec: 1.0, lastEventSec: 0.25, trimAndFade: true },
    { name: 'looped-4x', durationSec: 2.2, lastEventSec: 1.55, loopCount: 4 },
    { name: 'filter-only', durationSec: 1.8, lastEventSec: 1.55, filterEnabled: true },
    { name: 'eq-only', durationSec: 1.8, lastEventSec: 1.55, eqEnabled: true },
    { name: 'delay-only', durationSec: 1.8, lastEventSec: 0.3, delayEnabled: true },
    { name: 'reverb-only', durationSec: 2.0, lastEventSec: 0.3, reverbEnabled: true },
    {
      name: 'all-effects+automation',
      durationSec: 2.4,
      lastEventSec: 1.55,
      filterEnabled: true,
      eqEnabled: true,
      delayEnabled: true,
      reverbEnabled: true,
      automation: true,
    },
    { name: 'master-limiter+12dB', durationSec: 1.0, lastEventSec: 0.35, masterGainDb: 12 },
  ];

  const results: ParityResult[] = [];
  for (const sc of scenarios) {
    results.push(await runScenario(sc));
  }
  return results;
}

(window as unknown as Record<string, unknown>)['__runS6Parity'] = runAllScenarios;

document.getElementById('runBtn')?.addEventListener('click', async () => {
  const out = document.getElementById('out')!;
  out.textContent = 'Running...';
  const res = await runAllScenarios();
  out.textContent = JSON.stringify(res, null, 2);
});
