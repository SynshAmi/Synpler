import * as Tone from 'tone';
import { dbToGain } from '../dsp/time.js';

export function createSafetyClipper(ctx: BaseAudioContext, ceilingDb = -0.3): WaveShaperNode {
  const ceiling = dbToGain(ceilingDb);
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

export interface MasterChainNodes {
  dawBus: GainNode;
  moduleBus: GainNode;
  masterGain: GainNode;
  limiter: DynamicsCompressorNode;
  clipper: WaveShaperNode;
  analyser?: AnalyserNode;
  metronomeBus?: GainNode;
  monitorBus?: GainNode;
  setMasterGainDb: (db: number) => void;
  dispose: () => void;
}

export function createMasterChain(
  rawCtx: BaseAudioContext,
  toneCtx: Tone.BaseContext | undefined,
  masterGainDb: number,
  outNode: AudioNode,
  opts: { withLiveBuses?: boolean } = {},
): MasterChainNodes {
  if (toneCtx) Tone.setContext(toneCtx);
  const dawBus = rawCtx.createGain();
  const moduleBus = rawCtx.createGain();
  const masterGain = rawCtx.createGain();
  masterGain.gain.value = dbToGain(masterGainDb);
  const limiter = rawCtx.createDynamicsCompressor();
  limiter.threshold.value = -1;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.01;
  const clipper = createSafetyClipper(rawCtx, -0.3);

  dawBus.connect(masterGain);
  moduleBus.connect(masterGain);
  masterGain.connect(limiter);
  limiter.connect(clipper);

  let analyser: AnalyserNode | undefined;
  let metronomeBus: GainNode | undefined;
  let monitorBus: GainNode | undefined;

  if (opts.withLiveBuses) {
    analyser = rawCtx.createAnalyser();
    analyser.fftSize = 1024;
    clipper.connect(analyser);
    analyser.connect(outNode);

    metronomeBus = rawCtx.createGain();
    metronomeBus.connect(rawCtx.destination);
    monitorBus = rawCtx.createGain();
    monitorBus.connect(rawCtx.destination);
  } else {
    clipper.connect(outNode);
  }

  return {
    dawBus,
    moduleBus,
    masterGain,
    limiter,
    clipper,
    analyser,
    metronomeBus,
    monitorBus,
    setMasterGainDb: (db: number) => {
      masterGain.gain.setValueAtTime(dbToGain(db), rawCtx.currentTime);
    },
    dispose: () => {
      dawBus.disconnect();
      moduleBus.disconnect();
      masterGain.disconnect();
      limiter.disconnect();
      clipper.disconnect();
      analyser?.disconnect();
      metronomeBus?.disconnect();
      monitorBus?.disconnect();
    },
  };
}
