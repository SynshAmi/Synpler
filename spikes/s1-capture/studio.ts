const logEl = document.getElementById('log')!;
const gestureBtn = document.getElementById('gestureBtn') as HTMLButtonElement;
const opfsStressBtn = document.getElementById('opfsStressBtn') as HTMLButtonElement;

function log(msg: string) {
  logEl.textContent += `${new Date().toISOString()} ${msg}\n`;
}

let ctx: AudioContext | null = null;
let stream: MediaStream | null = null;
let writerWorker: Worker | null = null;
let pendingPayload: { streamId: string; mode: string; source: { tabId: number; title: string; url: string } } | null = null;
let startTime = 0;
let lastPeakDb = -Infinity;

function postToExt(type: string, payload: unknown) {
  window.postMessage({ ns: 'synpler', v: 1, from: 'studio', type, payload }, window.location.origin);
}

async function startCapture(payload: NonNullable<typeof pendingPayload>) {
  if (!ctx) {
    ctx = new AudioContext({ sampleRate: 48000 });
  }
  log(`AudioContext state before resume: ${ctx.state}`);
  if (ctx.state === 'suspended') {
    try {
      await ctx.resume();
    } catch {
      // ignored
    }
  }
  if (ctx.state === 'suspended') {
    pendingPayload = payload;
    gestureBtn.style.display = 'inline-block';
    postToExt('CAPTURE_ERROR', { code: 'NEEDS_GESTURE', message: 'Click to start capture' });
    log('AudioContext suspended — waiting for user gesture');
    return;
  }

  stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: {
        chromeMediaSource: 'tab',
        chromeMediaSourceId: payload.streamId,
      },
    } as MediaTrackConstraints,
    video: false,
  });

  await ctx.audioWorklet.addModule(new URL('./recorder.worklet.js', import.meta.url));
  writerWorker = new Worker(new URL('./opfs-writer.worker.ts', import.meta.url), { type: 'module' });
  await new Promise<void>((resolve) => {
    writerWorker!.onmessage = (e) => {
      if (e.data.type === 'opened') resolve();
    };
    writerWorker!.postMessage({ type: 'open', name: `capture-${Date.now()}.wav` });
  });

  const src = ctx.createMediaStreamSource(stream);
  const worklet = new AudioWorkletNode(ctx, 'recorder-processor');
  worklet.port.onmessage = (e) => {
    if (e.data.type === 'chunk') {
      const int16: Int16Array = e.data.int16;
      lastPeakDb = e.data.peak > 0 ? 20 * Math.log10(e.data.peak) : -Infinity;
      writerWorker?.postMessage({ type: 'chunk', buffer: int16.buffer }, [int16.buffer]);
    }
  };
  src.connect(ctx.destination);
  src.connect(worklet);
  startTime = performance.now();
  postToExt('CAPTURE_STARTED', { mode: payload.mode, autoplayState: ctx.state });
  log(`Capture started from ${payload.source.url}`);
}

gestureBtn.addEventListener('click', async () => {
  gestureBtn.style.display = 'none';
  if (ctx) await ctx.resume();
  if (pendingPayload) {
    const p = pendingPayload;
    pendingPayload = null;
    await startCapture(p);
  }
});

window.addEventListener('message', async (event) => {
  if (event.source !== window || event.origin !== window.location.origin) return;
  if (event.data?.ns !== 'synpler' || event.data?.from !== 'ext') return;
  if (event.data.type === 'CAPTURE_START') {
    await startCapture(event.data.payload);
  } else if (event.data.type === 'CAPTURE_STOP') {
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    if (writerWorker) {
      const res = await new Promise<{ totalBytes: number; totalFrames: number }>((resolve) => {
        writerWorker!.onmessage = (e) => {
          if (e.data.type === 'closed') resolve(e.data);
        };
        writerWorker!.postMessage({ type: 'close' });
      });
      log(`Capture stopped. Saved ${res.totalBytes} bytes (${(res.totalFrames / 48000).toFixed(2)}s)`);
    }
  }
});

setInterval(() => {
  if (stream) {
    postToExt('STATUS', {
      state: 'recording',
      elapsedSec: (performance.now() - startTime) / 1000,
      levelDb: lastPeakDb,
      silentWarning: lastPeakDb < -60,
    });
  }
}, 250);

// Automated OPFS 10-minute (600s) streaming memory test (A-009)
export async function runOpfs10MinStressTest() {
  const worker = new Worker(new URL('./opfs-writer.worker.ts', import.meta.url), { type: 'module' });
  const getHeapMb = () => {
    const perf = performance as unknown as { memory?: { usedJSHeapSize: number } };
    return perf.memory ? perf.memory.usedJSHeapSize / (1024 * 1024) : null;
  };
  const heapBefore = getHeapMb();
  const t0 = performance.now();
  await new Promise<void>((resolve) => {
    worker.onmessage = (e) => {
      if (e.data.type === 'opened') resolve();
    };
    worker.postMessage({ type: 'open', name: 'stress-10min.wav' });
  });

  // 600s at 48kHz = 6000 chunks of 4800 stereo Int16 frames (19200 bytes each = 115.2 MB)
  const totalChunks = 6000;
  for (let i = 0; i < totalChunks; i++) {
    const chunk = new Int16Array(4800 * 2);
    chunk[0] = (i % 100) * 100;
    worker.postMessage({ type: 'chunk', buffer: chunk.buffer }, [chunk.buffer]);
    if (i % 500 === 0) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  const closed = await new Promise<{ totalBytes: number; totalFrames: number }>((resolve) => {
    worker.onmessage = (e) => {
      if (e.data.type === 'closed') resolve(e.data);
    };
    worker.postMessage({ type: 'close' });
  });
  worker.terminate();
  const heapAfter = getHeapMb();
  const elapsedMs = performance.now() - t0;

  // Cleanup temp file
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('spike-capture-tmp');
  await dir.removeEntry('stress-10min.wav');

  const result = {
    elapsedMs: Math.round(elapsedMs),
    totalBytes: closed.totalBytes,
    durationSec: closed.totalFrames / 48000,
    heapBeforeMb: heapBefore !== null ? Number(heapBefore.toFixed(2)) : null,
    heapAfterMb: heapAfter !== null ? Number(heapAfter.toFixed(2)) : null,
    heapDeltaMb:
      heapBefore !== null && heapAfter !== null ? Number((heapAfter - heapBefore).toFixed(2)) : null,
  };
  log(`OPFS 10-min stress result: ${JSON.stringify(result)}`);
  return result;
}

(window as unknown as Record<string, unknown>)['__runOpfs10MinStressTest'] = runOpfs10MinStressTest;
opfsStressBtn.addEventListener('click', () => {
  void runOpfs10MinStressTest();
});

export async function runSyntheticCaptureTest() {
  const capCtx = new AudioContext({ sampleRate: 48000 });
  await capCtx.resume();
  await capCtx.audioWorklet.addModule(new URL('./recorder.worklet.js', import.meta.url));
  const worker = new Worker(new URL('./opfs-writer.worker.ts', import.meta.url), { type: 'module' });
  await new Promise<void>((resolve) => {
    worker.onmessage = (e) => {
      if (e.data.type === 'opened') resolve();
    };
    worker.postMessage({ type: 'open', name: 'synth-cap.wav' });
  });

  // Synthetic MediaStream with 440 Hz tone
  const dest = capCtx.createMediaStreamDestination();
  const osc = capCtx.createOscillator();
  osc.frequency.value = 440;
  const g = capCtx.createGain();
  g.gain.value = 0.5;
  osc.connect(g);
  g.connect(dest);
  osc.start();

  const src = capCtx.createMediaStreamSource(dest.stream);
  const worklet = new AudioWorkletNode(capCtx, 'recorder-processor');
  let maxPeakDb = -Infinity;
  worklet.port.onmessage = (e) => {
    if (e.data.type === 'chunk') {
      const peakDb = e.data.peak > 0 ? 20 * Math.log10(e.data.peak) : -Infinity;
      if (peakDb > maxPeakDb) maxPeakDb = peakDb;
      worker.postMessage({ type: 'chunk', buffer: e.data.int16.buffer }, [e.data.int16.buffer]);
    }
  };
  src.connect(worklet);

  await new Promise((r) => setTimeout(r, 1200));
  osc.stop();
  src.disconnect();
  worklet.disconnect();

  const closed = await new Promise<{ totalBytes: number; totalFrames: number }>((resolve) => {
    worker.onmessage = (e) => {
      if (e.data.type === 'closed') resolve(e.data);
    };
    worker.postMessage({ type: 'close' });
  });
  worker.terminate();

  // Read WAV back from OPFS and decode with decodeAudioData
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('spike-capture-tmp');
  const fh = await dir.getFileHandle('synth-cap.wav');
  const file = await fh.getFile();
  const ab = await file.arrayBuffer();
  const decoded = await capCtx.decodeAudioData(ab);
  await dir.removeEntry('synth-cap.wav');
  await capCtx.close();

  return {
    totalBytes: closed.totalBytes,
    durationSec: Number(decoded.duration.toFixed(2)),
    sampleRate: decoded.sampleRate,
    channels: decoded.numberOfChannels,
    maxPeakDb: Number(maxPeakDb.toFixed(2)),
  };
}

(window as unknown as Record<string, unknown>)['__runSyntheticCaptureTest'] = runSyntheticCaptureTest;

postToExt('READY', { appVersion: '0.1.0-spike', projectOpen: true });
log('S1 Studio ready');
