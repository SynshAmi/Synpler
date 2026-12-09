import { AppError } from '../../errors.js';

export interface WavData {
  sampleRate: number;
  channels: Float32Array[];
  bitDepth: 16 | 24 | 32;
}

export function encodeWav(
  channels: readonly Float32Array[],
  sampleRate: number,
  bitDepth: 16 | 24 = 16,
): Uint8Array {
  const numChannels = channels.length;
  if (numChannels === 0) {
    throw new AppError('AUDIO_ENGINE_ERROR', 'Cannot encode WAV with zero channels.');
  }
  const numFrames = channels[0]?.length ?? 0;
  const bytesPerSample = bitDepth / 8;
  const dataSize = numFrames * numChannels * bytesPerSample;
  const out = new Uint8Array(44 + dataSize);
  const view = new DataView(out.buffer);

  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[off + i] = s.charCodeAt(i);
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
  view.setUint16(32, numChannels * bytesPerSample, true);
  view.setUint16(34, bitDepth, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  if (bitDepth === 16) {
    for (let i = 0; i < numFrames; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        const sample = Math.max(-1, Math.min(1, channels[ch]?.[i] ?? 0));
        const int16 = sample < 0 ? Math.round(sample * 32768) : Math.round(sample * 32767);
        view.setInt16(offset, int16, true);
        offset += 2;
      }
    }
  } else {
    for (let i = 0; i < numFrames; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        const sample = Math.max(-1, Math.min(1, channels[ch]?.[i] ?? 0));
        const int24 = sample < 0 ? Math.round(sample * 8388608) : Math.round(sample * 8388607);
        out[offset] = int24 & 0xff;
        out[offset + 1] = (int24 >> 8) & 0xff;
        out[offset + 2] = (int24 >> 16) & 0xff;
        offset += 3;
      }
    }
  }
  return out;
}

export function decodeWav(bytes: Uint8Array): WavData {
  if (bytes.byteLength < 44) {
    throw new AppError('DECODE_FAILED', 'WAV file is too short.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const readStr = (off: number, len: number) =>
    String.fromCharCode(...bytes.subarray(off, off + len));

  if (readStr(0, 4) !== 'RIFF' || readStr(8, 4) !== 'WAVE') {
    throw new AppError('DECODE_FAILED', 'Invalid WAV header.');
  }

  let pos = 12;
  let audioFormat = 1;
  let numChannels = 0;
  let sampleRate = 0;
  let bitDepth = 16;
  let dataOffset = -1;
  let dataSize = 0;

  while (pos + 8 <= bytes.byteLength) {
    const chunkId = readStr(pos, 4);
    const chunkSize = view.getUint32(pos + 4, true);
    const bodyStart = pos + 8;
    if (chunkId === 'fmt ') {
      audioFormat = view.getUint16(bodyStart, true);
      numChannels = view.getUint16(bodyStart + 2, true);
      sampleRate = view.getUint32(bodyStart + 4, true);
      bitDepth = view.getUint16(bodyStart + 14, true);
    } else if (chunkId === 'data') {
      dataOffset = bodyStart;
      dataSize = Math.min(chunkSize, bytes.byteLength - bodyStart);
      break;
    }
    pos = bodyStart + chunkSize + (chunkSize % 2);
  }

  if (dataOffset < 0 || numChannels <= 0 || sampleRate <= 0) {
    throw new AppError('DECODE_FAILED', 'Missing WAV fmt/data chunk.');
  }
  if (audioFormat !== 1 && audioFormat !== 3) {
    throw new AppError('DECODE_FAILED', `Unsupported WAV audio format ${audioFormat}.`);
  }

  const bytesPerSample = bitDepth / 8;
  const numFrames = Math.floor(dataSize / (numChannels * bytesPerSample));
  const channels = Array.from({ length: numChannels }, () => new Float32Array(numFrames));

  let off = dataOffset;
  if (audioFormat === 1 && bitDepth === 16) {
    for (let i = 0; i < numFrames; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        const v = view.getInt16(off, true);
        channels[ch]![i] = v < 0 ? v / 32768 : v / 32767;
        off += 2;
      }
    }
    return { sampleRate, channels, bitDepth: 16 };
  }
  if (audioFormat === 1 && bitDepth === 24) {
    for (let i = 0; i < numFrames; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        let v = bytes[off]! | (bytes[off + 1]! << 8) | (bytes[off + 2]! << 16);
        if (v & 0x800000) v |= ~0xffffff;
        channels[ch]![i] = v < 0 ? v / 8388608 : v / 8388607;
        off += 3;
      }
    }
    return { sampleRate, channels, bitDepth: 24 };
  }
  if (audioFormat === 3 && bitDepth === 32) {
    for (let i = 0; i < numFrames; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        channels[ch]![i] = view.getFloat32(off, true);
        off += 4;
      }
    }
    return { sampleRate, channels, bitDepth: 32 };
  }

  throw new AppError('DECODE_FAILED', `Unsupported WAV bit depth ${bitDepth}.`);
}
