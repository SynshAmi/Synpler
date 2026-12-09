import * as Tone from 'tone';

export const STUDIO_SAMPLE_RATE = 48000;

let rawCtx: AudioContext | null = null;
let toneCtx: Tone.Context | null = null;

export function getAudioContext(): AudioContext {
  if (!rawCtx) {
    rawCtx = new AudioContext({
      sampleRate: STUDIO_SAMPLE_RATE,
      latencyHint: 'interactive',
    });
    toneCtx = new Tone.Context(rawCtx);
    Tone.setContext(toneCtx);
  }
  return rawCtx;
}

export function getToneContext(): Tone.Context {
  getAudioContext();
  return toneCtx!;
}

export async function resetAudioContextForTest(): Promise<void> {
  if (rawCtx) {
    await rawCtx.close();
    rawCtx = null;
    toneCtx = null;
  }
}

export async function ensureAudioContextRunning(): Promise<AudioContext> {
  const ctx = getAudioContext();
  if (ctx.state === 'suspended') {
    await ctx.resume();
  }
  return ctx;
}
