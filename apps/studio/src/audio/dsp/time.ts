export function beatsToSec(beats: number, bpm: number): number {
  return (beats * 60) / bpm;
}

export function secToBeats(sec: number, bpm: number): number {
  return (sec * bpm) / 60;
}

export function dbToGain(db: number): number {
  if (!Number.isFinite(db) || db <= -100) return 0;
  return Math.pow(10, db / 20);
}

export function gainToDb(gain: number): number {
  if (gain <= 1e-12) return -Infinity;
  return 20 * Math.log10(gain);
}

export function formatBeatPosition(beat: number): string {
  const safe = Math.max(0, beat);
  const totalSixteenths = Math.floor(safe * 4 + 1e-6);
  const bar = Math.floor(totalSixteenths / 16) + 1;
  const beatInBar = Math.floor((totalSixteenths % 16) / 4) + 1;
  const sixteenth = (totalSixteenths % 4) + 1;
  return `${bar}.${beatInBar}.${sixteenth}`;
}

export function formatDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${mins}:${rem.toString().padStart(2, '0')}`;
}

export function formatTimeMs(sec: number): string {
  const clamped = Math.max(0, sec);
  const mins = Math.floor(clamped / 60);
  const secs = Math.floor(clamped % 60);
  const ms = Math.floor((clamped - Math.floor(clamped)) * 1000);
  return `${mins}:${secs.toString().padStart(2, '0')}.${ms.toString().padStart(3, '0')}`;
}
