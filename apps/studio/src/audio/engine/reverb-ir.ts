const irCacheByCtx = new WeakMap<BaseAudioContext, Map<string, AudioBuffer>>();

/**
 * Generates a deterministic impulse response using a seeded PRNG so live
 * ConvolverNode playback and Tone.Offline renders match identically.
 */
export function getSeededReverbIr(
  ctx: BaseAudioContext,
  decaySec: number,
  preDelaySec: number,
): AudioBuffer {
  let cache = irCacheByCtx.get(ctx);
  if (!cache) {
    cache = new Map();
    irCacheByCtx.set(ctx, cache);
  }
  const key = `${decaySec.toFixed(3)}:${preDelaySec.toFixed(4)}:${ctx.sampleRate}`;
  const existing = cache.get(key);
  if (existing) return existing;

  const safeDecay = Math.max(0.05, decaySec);
  const safePre = Math.max(0, preDelaySec);
  const length = Math.max(1, Math.floor((safeDecay + safePre) * ctx.sampleRate));
  const buf = ctx.createBuffer(2, length, ctx.sampleRate);
  const preSamples = Math.floor(safePre * ctx.sampleRate);

  let seed = 0x517cc1b7;
  const rand = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };

  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    for (let i = preSamples; i < length; i++) {
      const t = (i - preSamples) / ctx.sampleRate;
      const env = Math.exp((-3 * t) / safeDecay);
      data[i] = rand() * env * 0.35;
    }
  }

  cache.set(key, buf);
  return buf;
}
