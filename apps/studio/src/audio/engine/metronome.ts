export function triggerMetronomeClick(
  ctx: BaseAudioContext,
  out: AudioNode,
  when: number,
  accent: boolean,
  volume = 0.7,
): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(accent ? 1500 : 1000, when);

  const amp = Math.max(0, Math.min(1, volume)) * (accent ? 0.6 : 0.4);
  gain.gain.setValueAtTime(amp, when);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.03);

  osc.connect(gain);
  gain.connect(out);
  osc.start(when);
  osc.stop(when + 0.035);
}
