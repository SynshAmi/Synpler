class RecorderProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunkFrames = 4800; // ~100 ms at 48kHz
    this.buf = new Int16Array(this.chunkFrames * 2);
    this.offset = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const ch0 = input[0];
    const ch1 = input[1] || ch0;
    let peak = 0;
    for (let i = 0; i < ch0.length; i++) {
      const l = Math.max(-1, Math.min(1, ch0[i]));
      const r = Math.max(-1, Math.min(1, ch1[i]));
      const absMax = Math.max(Math.abs(l), Math.abs(r));
      if (absMax > peak) peak = absMax;
      this.buf[this.offset * 2] = l < 0 ? l * 32768 : l * 32767;
      this.buf[this.offset * 2 + 1] = r < 0 ? r * 32768 : r * 32767;
      this.offset++;
      if (this.offset >= this.chunkFrames) {
        const out = this.buf.slice(0);
        this.port.postMessage({ type: 'chunk', int16: out, peak }, [out.buffer]);
        this.offset = 0;
      }
    }
    return true;
  }
}

registerProcessor('recorder-processor', RecorderProcessor);
