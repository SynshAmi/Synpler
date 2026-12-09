import type { BuiltinVoice } from '../../state/schema.js';
import { dbToGain } from '../dsp/time.js';

const noiseBufferCache = new WeakMap<BaseAudioContext, AudioBuffer>();

function getDeterministicNoiseBuffer(ctx: BaseAudioContext): AudioBuffer {
  const cached = noiseBufferCache.get(ctx);
  if (cached) return cached;

  const length = Math.max(1, Math.floor(ctx.sampleRate * 1.0));
  const buf = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buf.getChannelData(0);

  // Xorshift32 PRNG for deterministic, reproducible drum noise across live/offline contexts
  let seed = 0x51a7b3c9;
  for (let i = 0; i < length; i++) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    data[i] = ((seed >>> 0) / 0x7fffffff) - 1;
  }

  noiseBufferCache.set(ctx, buf);
  return buf;
}

export interface BuiltinVoiceHandle {
  choke?: (atWhen: number) => void;
}

export function triggerBuiltinDrumVoice(params: {
  ctx: BaseAudioContext;
  destination: AudioNode;
  voice: BuiltinVoice;
  tune: number;
  decay: number;
  velocityGain: number;
  rowGainDb: number;
  pan: number;
  when: number;
}): BuiltinVoiceHandle {
  const { ctx, destination, voice, tune, decay, velocityGain, rowGainDb, pan, when } = params;
  const pitchMul = Math.pow(2, Math.max(-12, Math.min(12, tune)) / 12);
  const decayMul = Math.max(0.25, Math.min(2.0, decay));
  const totalLevel = velocityGain * dbToGain(rowGainDb);

  const outGain = ctx.createGain();
  outGain.gain.setValueAtTime(totalLevel, when);

  const panner = ctx.createStereoPanner();
  panner.pan.setValueAtTime(Math.max(-1, Math.min(1, pan)), when);
  outGain.connect(panner);
  panner.connect(destination);

  const noiseBuf = getDeterministicNoiseBuffer(ctx);
  let chokeTargetGain: GainNode | null = null;
  let chokeStopNodes: AudioScheduledSourceNode[] = [];

  if (voice === 'kick') {
    const dur = 0.28 * decayMul;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(145 * pitchMul, when);
    osc.frequency.exponentialRampToValueAtTime(Math.max(22, 46 * pitchMul), when + 0.055);

    const amp = ctx.createGain();
    amp.gain.setValueAtTime(0.0001, when);
    amp.gain.linearRampToValueAtTime(0.95, when + 0.002);
    amp.gain.exponentialRampToValueAtTime(0.0001, when + dur);

    osc.connect(amp);
    amp.connect(outGain);
    osc.start(when);
    osc.stop(when + dur + 0.01);
  } else if (voice === 'snare') {
    const bodyDur = 0.12 * decayMul;
    const noiseDur = 0.18 * decayMul;

    const bodyOsc = ctx.createOscillator();
    bodyOsc.type = 'triangle';
    bodyOsc.frequency.setValueAtTime(195 * pitchMul, when);
    bodyOsc.frequency.exponentialRampToValueAtTime(110 * pitchMul, when + 0.06);
    const bodyAmp = ctx.createGain();
    bodyAmp.gain.setValueAtTime(0.0001, when);
    bodyAmp.gain.linearRampToValueAtTime(0.55, when + 0.002);
    bodyAmp.gain.exponentialRampToValueAtTime(0.0001, when + bodyDur);
    bodyOsc.connect(bodyAmp);
    bodyAmp.connect(outGain);
    bodyOsc.start(when);
    bodyOsc.stop(when + bodyDur + 0.01);

    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = noiseBuf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'highpass';
    bp.frequency.setValueAtTime(Math.min(18000, 1400 * pitchMul), when);
    const nAmp = ctx.createGain();
    nAmp.gain.setValueAtTime(0.0001, when);
    nAmp.gain.linearRampToValueAtTime(0.65, when + 0.002);
    nAmp.gain.exponentialRampToValueAtTime(0.0001, when + noiseDur);
    noiseSrc.connect(bp);
    bp.connect(nAmp);
    nAmp.connect(outGain);
    noiseSrc.start(when);
    noiseSrc.stop(when + noiseDur + 0.01);
  } else if (voice === 'clap') {
    const tailDur = 0.2 * decayMul;
    const offsets = [0, 0.011, 0.022];
    for (let i = 0; i < offsets.length; i++) {
      const t = when + offsets[i]!;
      const burstDur = i === offsets.length - 1 ? tailDur : 0.018;
      const src = ctx.createBufferSource();
      src.buffer = noiseBuf;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(Math.min(18000, 1200 * pitchMul), t);
      bp.Q.setValueAtTime(1.4, t);
      const amp = ctx.createGain();
      amp.gain.setValueAtTime(0.0001, t);
      amp.gain.linearRampToValueAtTime(i === offsets.length - 1 ? 0.65 : 0.5, t + 0.002);
      amp.gain.exponentialRampToValueAtTime(0.0001, t + burstDur);
      src.connect(bp);
      bp.connect(amp);
      amp.connect(outGain);
      src.start(t);
      src.stop(t + burstDur + 0.01);
    }
  } else if (voice === 'hatClosed' || voice === 'hatOpen') {
    const dur = (voice === 'hatClosed' ? 0.055 : 0.38) * decayMul;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;

    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(Math.min(18000, 6500 * pitchMul), when);

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(Math.min(18000, 9200 * pitchMul), when);
    bp.Q.setValueAtTime(0.8, when);

    const amp = ctx.createGain();
    amp.gain.setValueAtTime(0.0001, when);
    amp.gain.linearRampToValueAtTime(0.55, when + 0.002);
    if (voice === 'hatOpen') {
      amp.gain.exponentialRampToValueAtTime(0.04, when + dur * 0.65);
      amp.gain.linearRampToValueAtTime(0.0001, when + dur);
    } else {
      amp.gain.exponentialRampToValueAtTime(0.0001, when + dur);
    }

    src.connect(hp);
    hp.connect(bp);
    bp.connect(amp);
    amp.connect(outGain);
    src.start(when);
    src.stop(when + dur + 0.01);

    if (voice === 'hatOpen') {
      chokeTargetGain = outGain;
      chokeStopNodes = [src];
    }
  } else if (voice === 'tomLow' || voice === 'tomHigh') {
    const startHz = (voice === 'tomLow' ? 125 : 215) * pitchMul;
    const endHz = (voice === 'tomLow' ? 62 : 105) * pitchMul;
    const dur = (voice === 'tomLow' ? 0.26 : 0.22) * decayMul;

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(startHz, when);
    osc.frequency.exponentialRampToValueAtTime(Math.max(25, endHz), when + dur * 0.6);

    const amp = ctx.createGain();
    amp.gain.setValueAtTime(0.0001, when);
    amp.gain.linearRampToValueAtTime(0.8, when + 0.002);
    amp.gain.exponentialRampToValueAtTime(0.0001, when + dur);

    osc.connect(amp);
    amp.connect(outGain);
    osc.start(when);
    osc.stop(when + dur + 0.01);
  } else if (voice === 'rim') {
    const dur = 0.045 * decayMul;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(440 * pitchMul, when);
    osc.frequency.exponentialRampToValueAtTime(220 * pitchMul, when + 0.015);

    const amp = ctx.createGain();
    amp.gain.setValueAtTime(0.0001, when);
    amp.gain.linearRampToValueAtTime(0.7, when + 0.001);
    amp.gain.exponentialRampToValueAtTime(0.0001, when + dur);

    osc.connect(amp);
    amp.connect(outGain);
    osc.start(when);
    osc.stop(when + dur + 0.008);
  }

  return {
    choke: chokeTargetGain
      ? (atWhen: number) => {
          const g = chokeTargetGain!.gain;
          g.cancelScheduledValues(atWhen);
          g.setValueAtTime(totalLevel, atWhen);
          g.linearRampToValueAtTime(0, atWhen + 0.004);
          for (const node of chokeStopNodes) {
            try {
              node.stop(atWhen + 0.006);
            } catch {
              // Ignore already-stopped node
            }
          }
        }
      : undefined,
  };
}
