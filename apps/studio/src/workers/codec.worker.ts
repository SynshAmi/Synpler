import * as Comlink from 'comlink';
import { Mp3Encoder } from '@breezystack/lamejs';
import { computePeaks, serializePeaks } from '../audio/dsp/peaks.js';
import { encodeWav } from '../audio/dsp/wav.js';

function floatToInt16(src: Float32Array): Int16Array {
  const out = new Int16Array(src.length);
  for (let i = 0; i < src.length; i++) {
    const s = Math.max(-1, Math.min(1, src[i] ?? 0));
    out[i] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
  }
  return out;
}

const codecApi = {
  encodeWav(channels: Float32Array[], sampleRate: number, bitDepth: 16 | 24 = 16): Uint8Array {
    const bytes = encodeWav(channels, sampleRate, bitDepth);
    return Comlink.transfer(bytes, [bytes.buffer]);
  },

  encodeMp3(
    channels: Float32Array[],
    sampleRate: number,
    kbps: 192 | 320 = 320,
    onProgress?: (fraction: number) => void,
  ): Uint8Array {
    const numCh = channels.length >= 2 ? 2 : 1;
    const left = floatToInt16(channels[0] ?? new Float32Array(0));
    const right = numCh === 2 ? floatToInt16(channels[1]!) : undefined;
    const encoder = new Mp3Encoder(numCh, sampleRate, kbps);

    const blockSize = 1152;
    const parts: Uint8Array[] = [];
    for (let i = 0; i < left.length; i += blockSize) {
      const lChunk = left.subarray(i, i + blockSize);
      const encoded =
        numCh === 2 && right
          ? encoder.encodeBuffer(lChunk, right.subarray(i, i + blockSize))
          : encoder.encodeBuffer(lChunk);
      if (encoded.length > 0) parts.push(new Uint8Array(encoded));
      if (onProgress && i % (blockSize * 40) === 0 && left.length > 0) {
        onProgress(Math.min(0.95, i / left.length));
      }
    }
    const tail = encoder.flush();
    if (tail.length > 0) parts.push(new Uint8Array(tail));

    const totalBytes = parts.reduce((acc, p) => acc + p.byteLength, 0);
    const out = new Uint8Array(totalBytes);
    let offset = 0;
    for (const p of parts) {
      out.set(p, offset);
      offset += p.byteLength;
    }
    onProgress?.(1);
    return Comlink.transfer(out, [out.buffer]);
  },

  peaks(channels: Float32Array[], framesPerPeak?: number): Uint8Array {
    const p = computePeaks(channels, framesPerPeak);
    const bytes = serializePeaks(p);
    return Comlink.transfer(bytes, [bytes.buffer]);
  },
};

export type CodecWorkerApi = typeof codecApi;

Comlink.expose(codecApi);
