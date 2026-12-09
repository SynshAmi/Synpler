/* global sampleRate */

class SynplerCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.recording = false;
    this.listening = false;

    // ~85 ms chunks at 48 kHz (4096 stereo frames = 16384 bytes)
    this.chunkFrames = 4096;
    this.chunkBuf = new Int16Array(this.chunkFrames * 2);
    this.chunkOffset = 0;

    // Pre-allocated 30-second rolling Float32 stereo ring buffer (~11.5 MB at 48 kHz)
    this.ringCapacity = Math.round(sampleRate * 30);
    this.ringL = new Float32Array(this.ringCapacity);
    this.ringR = new Float32Array(this.ringCapacity);
    this.ringWritePos = 0;
    this.ringFilled = 0;

    // Level metering every ~100 ms
    this.meterFrames = 0;
    this.meterIntervalFrames = Math.round(sampleRate * 0.1);
    this.meterPeakAbs = 0;

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'set-mode') {
        this.recording = Boolean(msg.recording);
        this.listening = Boolean(msg.listening);
        if (!this.listening) {
          this.ringWritePos = 0;
          this.ringFilled = 0;
        }
      } else if (msg.type === 'flush') {
        this.flushRecordingChunk();
        this.port.postMessage({ type: 'flushed' });
      } else if (msg.type === 'snapshot') {
        this.emitListenSnapshot(msg.requestId);
      }
    };
  }

  flushRecordingChunk() {
    if (this.chunkOffset === 0) return;
    const out = this.chunkBuf.slice(0, this.chunkOffset * 2);
    this.chunkOffset = 0;
    this.port.postMessage({ type: 'chunk', samples: out }, [out.buffer]);
  }

  emitListenSnapshot(requestId) {
    const n = this.ringFilled;
    const left = new Float32Array(n);
    const right = new Float32Array(n);

    if (n > 0) {
      const start =
        n < this.ringCapacity ? 0 : this.ringWritePos;
      const firstPart = Math.min(n, this.ringCapacity - start);
      left.set(this.ringL.subarray(start, start + firstPart), 0);
      right.set(this.ringR.subarray(start, start + firstPart), 0);
      if (firstPart < n) {
        const rem = n - firstPart;
        left.set(this.ringL.subarray(0, rem), firstPart);
        right.set(this.ringR.subarray(0, rem), firstPart);
      }
    }

    this.port.postMessage(
      {
        type: 'snapshot',
        requestId,
        left,
        right,
        frames: n,
        sampleRate,
      },
      [left.buffer, right.buffer],
    );
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;

    const chL = input[0];
    const chR = input[1] ?? input[0];
    if (!chL) return true;

    const n = chL.length;
    for (let i = 0; i < n; i++) {
      const l = chL[i];
      const r = chR[i];
      const absL = l < 0 ? -l : l;
      const absR = r < 0 ? -r : r;
      if (absL > this.meterPeakAbs) this.meterPeakAbs = absL;
      if (absR > this.meterPeakAbs) this.meterPeakAbs = absR;

      if (this.listening) {
        const p = this.ringWritePos;
        this.ringL[p] = l;
        this.ringR[p] = r;
        this.ringWritePos = (p + 1) % this.ringCapacity;
        if (this.ringFilled < this.ringCapacity) {
          this.ringFilled++;
        }
      }

      if (this.recording) {
        const clampedL = l < -1 ? -1 : l > 1 ? 1 : l;
        const clampedR = r < -1 ? -1 : r > 1 ? 1 : r;
        const idx = this.chunkOffset * 2;
        this.chunkBuf[idx] = clampedL < 0 ? Math.round(clampedL * 32768) : Math.round(clampedL * 32767);
        this.chunkBuf[idx + 1] = clampedR < 0 ? Math.round(clampedR * 32768) : Math.round(clampedR * 32767);
        this.chunkOffset++;
        if (this.chunkOffset >= this.chunkFrames) {
          this.flushRecordingChunk();
        }
      }
    }

    this.meterFrames += n;
    if (this.meterFrames >= this.meterIntervalFrames) {
      const peakAbs = this.meterPeakAbs;
      const peakDb = peakAbs <= 1e-10 ? -120 : 20 * Math.log10(peakAbs);
      this.port.postMessage({ type: 'level', peakAbs, peakDb });
      this.meterFrames = 0;
      this.meterPeakAbs = 0;
    }

    return true;
  }
}

registerProcessor('synpler-capture-processor', SynplerCaptureProcessor);
