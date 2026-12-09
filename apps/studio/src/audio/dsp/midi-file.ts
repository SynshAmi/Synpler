export interface SmfNoteEvent {
  pitch: number; // 0..127
  startBeat: number;
  durationBeats: number;
  velocity?: number; // 1..127
}

function writeVarLen(out: number[], value: number): void {
  let v = Math.max(0, Math.floor(value));
  const bytes: number[] = [v & 0x7f];
  while ((v >>= 7) > 0) {
    bytes.push((v & 0x7f) | 0x80);
  }
  for (let i = bytes.length - 1; i >= 0; i--) {
    out.push(bytes[i]!);
  }
}

export function encodeStandardMidiFile(
  notes: readonly SmfNoteEvent[],
  bpm: number,
  ppq = 480,
): Uint8Array {
  interface RawEvent {
    tick: number;
    order: number;
    bytes: number[];
  }

  const events: RawEvent[] = [];
  const microsecPerQuarter = Math.max(1, Math.round(60_000_000 / Math.max(1, bpm)));
  events.push({
    tick: 0,
    order: 0,
    bytes: [
      0xff,
      0x51,
      0x03,
      (microsecPerQuarter >> 16) & 0xff,
      (microsecPerQuarter >> 8) & 0xff,
      microsecPerQuarter & 0xff,
    ],
  });

  for (const n of notes) {
    const pitch = Math.max(0, Math.min(127, Math.round(n.pitch)));
    const vel = Math.max(1, Math.min(127, Math.round(n.velocity ?? 100)));
    const startTick = Math.max(0, Math.round(n.startBeat * ppq));
    const endTick = Math.max(startTick + 1, Math.round((n.startBeat + Math.max(0.05, n.durationBeats)) * ppq));
    events.push({ tick: startTick, order: 2, bytes: [0x90, pitch, vel] });
    events.push({ tick: endTick, order: 1, bytes: [0x80, pitch, 0] });
  }

  events.sort((a, b) => a.tick - b.tick || a.order - b.order);

  const trackData: number[] = [];
  let lastTick = 0;
  for (const ev of events) {
    writeVarLen(trackData, ev.tick - lastTick);
    lastTick = ev.tick;
    for (const b of ev.bytes) trackData.push(b);
  }
  // End of track
  trackData.push(0x00, 0xff, 0x2f, 0x00);

  const totalLen = 14 + 8 + trackData.length;
  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer);
  // MThd
  out.set([0x4d, 0x54, 0x68, 0x64], 0);
  view.setUint32(4, 6, false);
  view.setUint16(8, 0, false); // Format 0
  view.setUint16(10, 1, false); // 1 track
  view.setUint16(12, ppq, false);

  // MTrk
  out.set([0x4d, 0x54, 0x72, 0x6b], 14);
  view.setUint32(18, trackData.length, false);
  out.set(trackData, 22);
  return out;
}
