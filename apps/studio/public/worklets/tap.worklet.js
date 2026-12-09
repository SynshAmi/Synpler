class SynplerTapProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.capturing = false;
    this.port.onmessage = (e) => {
      if (e.data === 'start') this.capturing = true;
      if (e.data === 'stop') {
        this.capturing = false;
        this.port.postMessage({ type: 'stopped' });
      }
    };
  }

  process(inputs) {
    if (!this.capturing) return true;
    const input = inputs[0];
    if (!input || input.length === 0) {
      const zeros = new Float32Array(128);
      this.port.postMessage({ type: 'block', left: zeros, right: zeros.slice() }, [zeros.buffer]);
      return true;
    }
    const l = new Float32Array(input[0]);
    const r = new Float32Array(input[1] || input[0]);
    this.port.postMessage({ type: 'block', left: l, right: r }, [l.buffer, r.buffer]);
    return true;
  }
}

registerProcessor('synpler-tap-processor', SynplerTapProcessor);
