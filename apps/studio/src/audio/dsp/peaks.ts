export const DEFAULT_FRAMES_PER_PEAK = 256;

export interface PeaksData {
  framesPerPeak: number;
  channels: number;
  bucketCount: number;
  /** Interleaved Int16 [minCh0, maxCh0, minCh1?, maxCh1?, ...] scaled to [-32767, 32767] */
  data: Int16Array;
}

export function computePeaks(
  channels: readonly Float32Array[],
  framesPerPeak = DEFAULT_FRAMES_PER_PEAK,
): PeaksData {
  const numChannels = channels.length;
  const totalFrames = channels[0]?.length ?? 0;
  const bucketCount = Math.max(1, Math.ceil(totalFrames / framesPerPeak));
  const data = new Int16Array(bucketCount * numChannels * 2);

  for (let b = 0; b < bucketCount; b++) {
    const start = b * framesPerPeak;
    const end = Math.min(totalFrames, start + framesPerPeak);
    for (let ch = 0; ch < numChannels; ch++) {
      const src = channels[ch]!;
      let min = 1;
      let max = -1;
      if (start >= end) {
        min = 0;
        max = 0;
      } else {
        for (let i = start; i < end; i++) {
          const s = src[i] ?? 0;
          if (s < min) min = s;
          if (s > max) max = s;
        }
      }
      const idx = (b * numChannels + ch) * 2;
      data[idx] = Math.round(Math.max(-1, Math.min(1, min)) * 32767);
      data[idx + 1] = Math.round(Math.max(-1, Math.min(1, max)) * 32767);
    }
  }

  return { framesPerPeak, channels: numChannels, bucketCount, data };
}

export function serializePeaks(peaks: PeaksData): Uint8Array {
  const headerBytes = 12;
  const payloadBytes = peaks.data.byteLength;
  const out = new Uint8Array(headerBytes + payloadBytes);
  const view = new DataView(out.buffer);
  view.setUint32(0, peaks.framesPerPeak, true);
  view.setUint32(4, peaks.channels, true);
  view.setUint32(8, peaks.bucketCount, true);
  out.set(new Uint8Array(peaks.data.buffer, peaks.data.byteOffset, payloadBytes), headerBytes);
  return out;
}

export function deserializePeaks(bytes: Uint8Array): PeaksData {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const framesPerPeak = view.getUint32(0, true);
  const channels = view.getUint32(4, true);
  const bucketCount = view.getUint32(8, true);
  const data = new Int16Array(bucketCount * channels * 2);
  const payload = new Uint8Array(data.buffer);
  payload.set(bytes.subarray(12, 12 + payload.byteLength));
  return { framesPerPeak, channels, bucketCount, data };
}

export function peaksToWaveSurferChannels(
  peaks: PeaksData,
  summedMono: boolean,
): Float32Array[] {
  const { channels, bucketCount, data } = peaks;
  if (channels <= 1 || summedMono) {
    const out = new Float32Array(bucketCount * 2);
    for (let b = 0; b < bucketCount; b++) {
      let minVal = 1;
      let maxVal = -1;
      for (let ch = 0; ch < channels; ch++) {
        const idx = (b * channels + ch) * 2;
        const mn = data[idx]! / 32767;
        const mx = data[idx + 1]! / 32767;
        if (mn < minVal) minVal = mn;
        if (mx > maxVal) maxVal = mx;
      }
      out[b * 2] = minVal;
      out[b * 2 + 1] = maxVal;
    }
    return [out];
  }

  return Array.from({ length: channels }, (_, ch) => {
    const out = new Float32Array(bucketCount * 2);
    for (let b = 0; b < bucketCount; b++) {
      const idx = (b * channels + ch) * 2;
      out[b * 2] = data[idx]! / 32767;
      out[b * 2 + 1] = data[idx + 1]! / 32767;
    }
    return out;
  });
}
