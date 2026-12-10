import * as Dialog from '@radix-ui/react-dialog';
import {
  computeWaveformBars,
  encodePcm16StereoWav,
  type StagedCaptureResult,
  type StudioHandoffRequest,
} from '@synpler/shared';
import { useEffect, useRef, useState } from 'react';
import WaveSurfer from 'wavesurfer.js';
import RegionsPlugin, { type Region } from 'wavesurfer.js/dist/plugins/regions.esm.js';
import { computePeaks, peaksToWaveSurferChannels } from '../audio/dsp/peaks.js';
import { formatTimeMs } from '../audio/dsp/time.js';
import type { ProjectSummary } from '../state/store.js';
import { listProjectSummaries } from '../storage/idb.js';
import {
  readStagedCaptureMeta,
  readStagedCaptureWav,
  savePendingHandoff,
  writeStagedCaptureMeta,
  writeStagedCaptureWav,
} from '../storage/staged.js';
import { LoopIcon, PauseIcon, PlayIcon, StopIcon, SynplerLogoMark, UploadIcon } from '../ui/Icons.js';
import { encodeMp3InWorker } from '../workers/codec-client.js';

interface LoadedBufferState {
  buffer: AudioBuffer;
  title: string;
  captureMeta: StagedCaptureResult | null;
}

function triggerDownload(bytes: Uint8Array, mime: string, fileName: string): void {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function sanitizeFileBase(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned || 'synpler-capture';
}

function sliceAudioBufferKeep(ctx: AudioContext, buf: AudioBuffer, startSec: number, endSec: number): AudioBuffer {
  const sr = buf.sampleRate;
  const s = Math.max(0, Math.min(buf.length - 1, Math.floor(startSec * sr)));
  const e = Math.max(s + 1, Math.min(buf.length, Math.floor(endSec * sr)));
  const out = ctx.createBuffer(buf.numberOfChannels, e - s, sr);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    out.copyToChannel(buf.getChannelData(c).slice(s, e), c);
  }
  return out;
}

function cutAudioBufferMiddle(ctx: AudioContext, buf: AudioBuffer, startSec: number, endSec: number): AudioBuffer | null {
  const sr = buf.sampleRate;
  const s = Math.max(0, Math.min(buf.length - 1, Math.floor(startSec * sr)));
  const e = Math.max(s + 1, Math.min(buf.length, Math.floor(endSec * sr)));
  const remaining = s + (buf.length - e);
  if (remaining < Math.max(1, Math.round(sr * 0.05))) {
    return null;
  }
  const out = ctx.createBuffer(buf.numberOfChannels, remaining, sr);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const src = buf.getChannelData(c);
    const dst = out.getChannelData(c);
    if (s > 0) dst.set(src.subarray(0, s), 0);
    if (e < buf.length) dst.set(src.subarray(e), s);
  }
  return out;
}

export function EditorApp() {
  const audioCtxRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const rafRef = useRef<number | null>(null);
  const playStartCtxTimeRef = useRef(0);
  const playStartOffsetRef = useRef(0);
  const activeRegionRef = useRef<{ startSec: number; endSec: number } | null>(null);
  const loopRef = useRef(false);

  const waveWrapRef = useRef<HTMLDivElement | null>(null);
  const wsRef = useRef<WaveSurfer | null>(null);
  const regionsRef = useRef<ReturnType<typeof RegionsPlugin.create> | null>(null);
  const wsRegionObjRef = useRef<Region | null>(null);
  const suppressRegionSyncRef = useRef(false);
  const originalBufferRef = useRef<AudioBuffer | null>(null);

  const [state, setState] = useState<LoadedBufferState | null>(null);
  const [undoStack, setUndoStack] = useState<AudioBuffer[]>([]);
  const [region, setRegion] = useState<{ startSec: number; endSec: number } | null>(null);
  const [zoomPxPerSec, setZoomPxPerSec] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [posSec, setPosSec] = useState(0);
  const [loopSelection, setLoopSelection] = useState(false);
  const [loadingMsg, setLoadingMsg] = useState<string>('Loading capture…');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [exportBusy, setExportBusy] = useState(false);
  const [studioModalOpen, setStudioModalOpen] = useState(false);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [newProjName, setNewProjName] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  activeRegionRef.current = region;
  loopRef.current = loopSelection;

  const ensureCtx = (): AudioContext => {
    if (!audioCtxRef.current) {
      audioCtxRef.current = new AudioContext({ latencyHint: 'interactive' });
    }
    return audioCtxRef.current;
  };

  const stopPlayback = (resetPosTo?: number) => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (sourceRef.current) {
      try {
        sourceRef.current.onended = null;
        sourceRef.current.stop();
      } catch {
        // Ignore
      }
      sourceRef.current.disconnect();
      sourceRef.current = null;
    }
    setPlaying(false);
    if (resetPosTo !== undefined) {
      playStartOffsetRef.current = resetPosTo;
      setPosSec(resetPosTo);
      try {
        wsRef.current?.setTime(resetPosTo);
      } catch {
        // Ignore
      }
    }
  };

  // Load initial capture from ?captureId=...
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const paramId = params.get('captureId');

    void (async () => {
      try {
        const meta = await readStagedCaptureMeta();
        const targetId = paramId || meta?.captureId;
        if (!targetId) {
          setLoadingMsg('');
          return;
        }
        const wavBytes = await readStagedCaptureWav(targetId);
        if (!wavBytes) {
          setErrorMsg('Captured audio was not found in browser storage.');
          setLoadingMsg('');
          return;
        }
        const ctx = ensureCtx();
        const copy = new Uint8Array(wavBytes.byteLength);
        copy.set(wavBytes);
        const decoded = await ctx.decodeAudioData(copy.buffer);
        originalBufferRef.current = decoded;
        const captureMeta = meta && meta.captureId === targetId ? meta : null;
        setState({
          buffer: decoded,
          title: captureMeta?.title || 'Captured Audio',
          captureMeta,
        });
        setNewProjName(captureMeta?.title || 'Captured Beat');
        setLoadingMsg('');
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed loading captured audio.');
        setLoadingMsg('');
      }
    })();

    return () => {
      stopPlayback();
      void audioCtxRef.current?.close().catch(() => {});
    };
  }, []);

  // Build / refresh WaveSurfer whenever AudioBuffer changes
  useEffect(() => {
    const container = waveWrapRef.current;
    const buf = state?.buffer;
    if (!container || !buf) return;

    const rp = RegionsPlugin.create();
    regionsRef.current = rp;
    wsRegionObjRef.current = null;

    const chs: Float32Array[] = [];
    for (let i = 0; i < Math.min(2, buf.numberOfChannels); i++) chs.push(buf.getChannelData(i));
    const wsPeaks = peaksToWaveSurferChannels(computePeaks(chs, 128), true);

    const ws = WaveSurfer.create({
      container,
      height: 196,
      waveColor: '#2dd4ff',
      progressColor: '#ff5634',
      cursorColor: '#ffffff',
      cursorWidth: 2,
      minPxPerSec: zoomPxPerSec,
      fillParent: true,
      interact: true,
      duration: buf.duration,
      peaks: wsPeaks,
      plugins: [rp],
    });
    wsRef.current = ws;

    void ws.load('', wsPeaks, buf.duration).catch(() => {});

    rp.enableDragSelection({
      color: 'rgba(255, 86, 52, 0.22)',
      drag: true,
      resize: true,
    });

    const emitRegion = (reg: Region) => {
      if (suppressRegionSyncRef.current) return;
      for (const other of rp.getRegions()) {
        if (other.id !== reg.id) other.remove();
      }
      wsRegionObjRef.current = reg;
      setRegion({
        startSec: Number(Math.max(0, reg.start).toFixed(4)),
        endSec: Number(Math.min(buf.duration, reg.end).toFixed(4)),
      });
    };

    rp.on('region-created', emitRegion);
    rp.on('region-updated', emitRegion);
    ws.on('interaction', (newTime: number) => {
      playStartOffsetRef.current = newTime;
      setPosSec(newTime);
      if (playing) {
        void startFrom(newTime);
      }
    });

    return () => {
      regionsRef.current = null;
      wsRegionObjRef.current = null;
      wsRef.current = null;
      ws.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state?.buffer]);

  useEffect(() => {
    const ws = wsRef.current;
    if (!ws || !ws.getDecodedData()) return;
    ws.zoom(zoomPxPerSec);
  }, [zoomPxPerSec]);

  // Keep WaveSurfer visual region synced with state.region (from number inputs or Clear)
  useEffect(() => {
    const rp = regionsRef.current;
    if (!rp || !state?.buffer) return;
    suppressRegionSyncRef.current = true;
    const existing = wsRegionObjRef.current;
    if (!region) {
      for (const r of rp.getRegions()) r.remove();
      wsRegionObjRef.current = null;
    } else if (existing) {
      existing.setOptions({ start: region.startSec, end: region.endSec });
    } else {
      wsRegionObjRef.current = rp.addRegion({
        start: region.startSec,
        end: region.endSec,
        color: 'rgba(255, 86, 52, 0.22)',
        drag: true,
        resize: true,
      });
    }
    suppressRegionSyncRef.current = false;
  }, [region, state?.buffer]);

  const startFrom = async (offsetSec: number) => {
    const buf = state?.buffer;
    if (!buf) return;
    stopPlayback();

    const ctx = ensureCtx();
    if (ctx.state === 'suspended') await ctx.resume();

    const activeReg = activeRegionRef.current;
    const hasValidReg = Boolean(activeReg && activeReg.endSec - activeReg.startSec > 0.02);
    const shouldLoopReg = loopRef.current && hasValidReg;

    const startOffset = shouldLoopReg
      ? offsetSec >= activeReg!.startSec && offsetSec < activeReg!.endSec
        ? offsetSec
        : activeReg!.startSec
      : Math.max(0, Math.min(buf.duration - 0.01, offsetSec));

    const src = ctx.createBufferSource();
    src.buffer = buf;
    if (shouldLoopReg && activeReg) {
      src.loop = true;
      src.loopStart = activeReg.startSec;
      src.loopEnd = activeReg.endSec;
    }
    src.connect(ctx.destination);
    src.onended = () => {
      if (sourceRef.current === src) {
        stopPlayback(0);
      }
    };

    sourceRef.current = src;
    playStartCtxTimeRef.current = ctx.currentTime;
    playStartOffsetRef.current = startOffset;
    setPlaying(true);

    if (!shouldLoopReg && hasValidReg && activeReg && startOffset >= activeReg.startSec && startOffset < activeReg.endSec) {
      src.start(0, startOffset, activeReg.endSec - startOffset);
    } else if (shouldLoopReg) {
      src.start(0, startOffset);
    } else {
      src.start(0, startOffset);
    }

    const tick = () => {
      if (!audioCtxRef.current || !sourceRef.current) return;
      const elapsed = audioCtxRef.current.currentTime - playStartCtxTimeRef.current;
      let cur = playStartOffsetRef.current + elapsed;
      if (shouldLoopReg && activeReg) {
        const span = Math.max(0.01, activeReg.endSec - activeReg.startSec);
        cur = activeReg.startSec + (((cur - activeReg.startSec) % span + span) % span);
      } else {
        cur = Math.min(buf.duration, Math.max(0, cur));
      }
      setPosSec(cur);
      try {
        wsRef.current?.setTime(cur);
      } catch {
        // Ignore
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  };

  const togglePlay = async () => {
    if (!state?.buffer) return;
    if (playing) {
      const ctx = audioCtxRef.current;
      const cur = ctx
        ? playStartOffsetRef.current + (ctx.currentTime - playStartCtxTimeRef.current)
        : posSec;
      stopPlayback(Math.min(state.buffer.duration, Math.max(0, cur)));
    } else {
      const startPos = posSec >= state.buffer.duration - 0.04 ? 0 : posSec;
      await startFrom(startPos);
    }
  };

  const persistEditedBuffer = async (nextBuf: AudioBuffer, currentMeta: StagedCaptureResult | null) => {
    if (!currentMeta) return null;
    const left = nextBuf.getChannelData(0);
    const right = nextBuf.numberOfChannels >= 2 ? nextBuf.getChannelData(1) : left;
    const wavBytes = encodePcm16StereoWav(left, right, nextBuf.sampleRate);
    await writeStagedCaptureWav(currentMeta.captureId, wavBytes);
    const updatedMeta: StagedCaptureResult = {
      ...currentMeta,
      durationSec: nextBuf.duration,
      sampleRate: nextBuf.sampleRate,
      channels: nextBuf.numberOfChannels >= 2 ? 2 : 1,
      bytes: wavBytes.byteLength,
      waveformBars: computeWaveformBars(left, right, 96),
      edited: true,
    };
    await writeStagedCaptureMeta(updatedMeta);
    return updatedMeta;
  };

  const applyNewBuffer = async (nextBuf: AudioBuffer, msg: string) => {
    if (!state) return;
    stopPlayback(0);
    setUndoStack((prev) => [...prev, state.buffer]);
    setRegion(null);
    const nextMeta = await persistEditedBuffer(nextBuf, state.captureMeta);
    setState({ ...state, buffer: nextBuf, captureMeta: nextMeta });
    setNotice(msg);
  };

  const handleCropSelection = async () => {
    if (!state || !region || region.endSec - region.startSec <= 0.02) return;
    const ctx = ensureCtx();
    const cropped = sliceAudioBufferKeep(ctx, state.buffer, region.startSec, region.endSec);
    await applyNewBuffer(cropped, `Cropped to ${cropped.duration.toFixed(2)}s`);
  };

  const handleCutSelection = async () => {
    if (!state || !region || region.endSec - region.startSec <= 0.02) return;
    const ctx = ensureCtx();
    const trimmed = cutAudioBufferMiddle(ctx, state.buffer, region.startSec, region.endSec);
    if (!trimmed) {
      setErrorMsg('Cannot remove entire audio; at least 0.05s must remain.');
      return;
    }
    await applyNewBuffer(trimmed, `Removed selection · ${trimmed.duration.toFixed(2)}s left`);
  };

  const handleUndo = async () => {
    if (!state || undoStack.length === 0) return;
    stopPlayback(0);
    const prevBuf = undoStack[undoStack.length - 1]!;
    setUndoStack((s) => s.slice(0, -1));
    setRegion(null);
    const nextMeta = await persistEditedBuffer(prevBuf, state.captureMeta);
    setState({ ...state, buffer: prevBuf, captureMeta: nextMeta });
    setNotice('Reverted edit');
  };

  const handleReset = async () => {
    if (!state || !originalBufferRef.current) return;
    stopPlayback(0);
    const orig = originalBufferRef.current;
    setUndoStack([]);
    setRegion(null);
    const nextMeta = await persistEditedBuffer(orig, state.captureMeta);
    setState({ ...state, buffer: orig, captureMeta: nextMeta });
    setNotice('Restored original audio');
  };

  const handleExport = async (format: 'wav' | 'mp3') => {
    if (!state?.buffer) return;
    setExportBusy(true);
    try {
      const buf = state.buffer;
      const left = buf.getChannelData(0);
      const right = buf.numberOfChannels >= 2 ? buf.getChannelData(1) : left;
      const base = sanitizeFileBase(state.title);
      if (format === 'wav') {
        const bytes = encodePcm16StereoWav(left, right, buf.sampleRate);
        triggerDownload(bytes, 'audio/wav', `${base}.wav`);
      } else {
        const bytes = await encodeMp3InWorker([left, right], buf.sampleRate, 320);
        triggerDownload(bytes, 'audio/mpeg', `${base}.mp3`);
      }
      setNotice(`Exported ${base}.${format}`);
    } finally {
      setExportBusy(false);
    }
  };

  const handleFileLoad = async (file: File | undefined) => {
    if (!file) return;
    setErrorMsg(null);
    const ctx = ensureCtx();
    try {
      const arr = await file.arrayBuffer();
      const decoded = await ctx.decodeAudioData(arr);
      stopPlayback(0);
      originalBufferRef.current = decoded;
      setUndoStack([]);
      setRegion(null);
      setState({ buffer: decoded, title: file.name.replace(/\.[^.]+$/, ''), captureMeta: null });
      setNewProjName(file.name.replace(/\.[^.]+$/, ''));
    } catch {
      setErrorMsg(`Could not decode ${file.name}.`);
    }
  };

  const openStudioHandoff = async (mode: 'new' | 'existing', projectId?: string) => {
    if (!state) return;
    let captureId = state.captureMeta?.captureId;
    if (!captureId) {
      captureId = `cap-${Date.now()}`;
      const left = state.buffer.getChannelData(0);
      const right = state.buffer.numberOfChannels >= 2 ? state.buffer.getChannelData(1) : left;
      const wavBytes = encodePcm16StereoWav(left, right, state.buffer.sampleRate);
      await writeStagedCaptureWav(captureId, wavBytes);
      const meta: StagedCaptureResult = {
        captureId,
        title: state.title,
        url: '',
        startedAt: new Date().toISOString(),
        durationSec: state.buffer.duration,
        sampleRate: state.buffer.sampleRate,
        channels: state.buffer.numberOfChannels >= 2 ? 2 : 1,
        bytes: wavBytes.byteLength,
        silent: false,
        waveformBars: computeWaveformBars(left, right, 96),
        analysisStatus: 'done',
      };
      await writeStagedCaptureMeta(meta);
    }

    const req: StudioHandoffRequest = {
      captureId,
      mode,
      projectId,
      projectName: mode === 'new' ? newProjName.trim() || state.title : undefined,
      requestedAt: new Date().toISOString(),
    };
    await savePendingHandoff(req);
    setStudioModalOpen(false);

    const rt = (globalThis as unknown as {
      chrome?: {
        runtime?: {
          sendMessage?: (msg: unknown) => Promise<unknown>;
          getURL?: (path: string) => string;
        };
      };
    }).chrome?.runtime;

    if (window.location.protocol === 'chrome-extension:' && rt?.sendMessage) {
      await rt.sendMessage({ type: 'SYNPLER_OPEN_STUDIO_FROM_EDITOR', handoff: req }).catch(() => {});
      return;
    }

    const query = new URLSearchParams({ handoff: captureId, mode });
    if (projectId) query.set('projectId', projectId);
    if (req.projectName) query.set('projectName', req.projectName);
    const targetPath = window.location.protocol === 'chrome-extension:' ? 'studio.html' : 'index.html';
    window.location.href = `${targetPath}?${query.toString()}`;
  };

  const hasSelection = Boolean(region && region.endSec - region.startSec > 0.02);
  const buf = state?.buffer;
  const maxZoom = buf ? Math.max(250, Math.round(buf.sampleRate / 32)) : 1200;

  return (
    <div
      style={{
        minHeight: '100vh',
        background: 'var(--bg-1)',
        color: 'var(--text-primary)',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      {/* Top Bar */}
      <header className="topbar">
        <div className="topbar-row">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <SynplerLogoMark size={26} />
            <strong style={{ fontFamily: 'var(--font-display)', fontSize: 14.5, fontWeight: 600 }}>
              Synpler Editor
            </strong>
            {state && (
              <span className="badge-chip" style={{ color: 'var(--text-secondary)', borderRadius: 'var(--radius-sm)' }}>
                {state.title}
              </span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input
              ref={fileInputRef}
              type="file"
              accept="audio/*,.wav,.mp3,.flac,.ogg,.m4a"
              style={{ display: 'none' }}
              onChange={(e) => {
                void handleFileLoad(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              className="btn-pill btn-compact"
              onClick={() => fileInputRef.current?.click()}
            >
              <UploadIcon size={13} />
              <span>Load Audio</span>
            </button>

            {state && (
              <>
                <button
                  type="button"
                  className="btn-pill btn-compact"
                  data-testid="editor-export-wav-btn"
                  disabled={exportBusy}
                  onClick={() => void handleExport('wav')}
                >
                  Export WAV
                </button>
                <button
                  type="button"
                  className="btn-pill btn-compact"
                  data-testid="editor-export-mp3-btn"
                  disabled={exportBusy}
                  onClick={() => void handleExport('mp3')}
                >
                  Export MP3
                </button>
                <button
                  type="button"
                  className="btn-pill btn-compact btn-primary"
                  data-testid="editor-open-studio-btn"
                  onClick={() => {
                    void listProjectSummaries().then((list) => setProjects(list));
                    setStudioModalOpen(true);
                  }}
                >
                  Open in Studio →
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      <main
        style={{
          flex: 1,
          padding: 24,
          maxWidth: 1040,
          width: '100%',
          margin: '0 auto',
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
          boxSizing: 'border-box',
        }}
      >
        {loadingMsg && (
          <div className="studio-card" style={{ padding: 32, textAlign: 'center', color: 'var(--text-secondary)' }}>
            {loadingMsg}
          </div>
        )}

        {errorMsg && (
          <div
            style={{
              padding: 12,
              borderRadius: 'var(--radius-md)',
              background: 'rgba(239,68,68,0.14)',
              border: '1px solid rgba(239,68,68,0.4)',
              color: '#fca5a5',
              fontSize: 13,
            }}
          >
            {errorMsg}
          </div>
        )}

        {!loadingMsg && !state && (
          <div
            className="studio-card"
            style={{
              padding: 40,
              textAlign: 'center',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 12,
            }}
          >
            <h2 style={{ margin: 0, fontFamily: 'var(--font-display)' }}>Standalone Waveform Editor</h2>
            <p style={{ margin: 0, color: 'var(--text-secondary)', maxWidth: 440 }}>
              Record a tab with the Synpler extension or load an audio file below to play, trim, crop, and export.
            </p>
            <button type="button" className="btn-pill btn-primary" onClick={() => fileInputRef.current?.click()}>
              Load Audio File
            </button>
          </div>
        )}

        {state && buf && (
          <div className="studio-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }} data-testid="standalone-editor-card">
            {/* Metadata & Honest BPM/Key */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span
                  className="lcd-readout"
                  data-testid="editor-time-display"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {formatTimeMs(posSec)} / {formatTimeMs(buf.duration)}
                </span>
                {state.captureMeta?.bpm !== undefined && (
                  <span className="badge-chip mono" style={{ borderRadius: 'var(--radius-sm)' }}>
                    {state.captureMeta.bpm.toFixed(1)} BPM
                  </span>
                )}
                {state.captureMeta?.key && (
                  <span className="badge-chip" style={{ borderRadius: 'var(--radius-sm)' }}>
                    {state.captureMeta.key} {state.captureMeta.scale ?? ''}
                  </span>
                )}
                {state.captureMeta?.analysisNote && (
                  <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    {state.captureMeta.analysisNote}
                  </span>
                )}
              </div>

              {notice && (
                <span className="badge-chip" data-testid="editor-notice" style={{ color: '#86efac' }}>
                  {notice}
                </span>
              )}
            </div>

            {/* Playback + Zoom Controls */}
            <div className="studio-well" style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 10, padding: '8px 12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button
                  type="button"
                  data-testid="editor-play-btn"
                  className={`btn-pill btn-compact ${playing ? 'btn-emerald' : 'btn-cyan'}`}
                  onClick={() => void togglePlay()}
                >
                  {playing ? <PauseIcon size={12} /> : <PlayIcon size={12} />}
                  <span>{playing ? 'Pause' : 'Play'}</span>
                </button>
                <button
                  type="button"
                  data-testid="editor-stop-btn"
                  className="btn-pill btn-compact"
                  onClick={() => stopPlayback(region && loopSelection ? region.startSec : 0)}
                >
                  <StopIcon size={10} />
                  <span>Stop</span>
                </button>
                <button
                  type="button"
                  data-testid="editor-loop-btn"
                  className={`btn-pill btn-compact ${loopSelection ? 'btn-cyan' : ''}`}
                  onClick={() => setLoopSelection((v) => !v)}
                >
                  <LoopIcon size={12} />
                  <span>Loop Selection</span>
                </button>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
                <span style={{ color: 'var(--text-secondary)' }}>Zoom</span>
                <input
                  type="range"
                  min={0}
                  max={maxZoom}
                  step={10}
                  value={zoomPxPerSec}
                  onChange={(e) => setZoomPxPerSec(Number(e.target.value))}
                />
                <button type="button" className="btn-pill btn-compact" onClick={() => setZoomPxPerSec(0)}>
                  Fit
                </button>
              </div>
            </div>

            {/* Waveform */}
            <div
              style={{
                background: 'var(--bg-0)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-md)',
                padding: 8,
              }}
            >
              <div ref={waveWrapRef} data-testid="editor-waveform" />
            </div>

            {/* Selection Trim / Crop Bar */}
            <div
              className="studio-well"
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 10,
                padding: '10px 12px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12 }}>
                <strong style={{ color: 'var(--text-secondary)' }}>Trim Range</strong>
                <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <span style={{ color: 'var(--text-muted)' }}>Start (s)</span>
                  <input
                    type="number"
                    className="mono"
                    data-testid="editor-start-input"
                    min={0}
                    max={buf.duration}
                    step={0.01}
                    value={region ? Number(region.startSec.toFixed(3)) : 0}
                    onChange={(e) => {
                      const s = Math.max(0, Math.min(buf.duration - 0.02, Number(e.target.value) || 0));
                      const en = Math.max(s + 0.05, region?.endSec ?? buf.duration);
                      setRegion({ startSec: s, endSec: Math.min(buf.duration, en) });
                    }}
                    style={{ width: 82 }}
                  />
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <span style={{ color: 'var(--text-muted)' }}>End (s)</span>
                  <input
                    type="number"
                    className="mono"
                    data-testid="editor-end-input"
                    min={0}
                    max={buf.duration}
                    step={0.01}
                    value={region ? Number(region.endSec.toFixed(3)) : Number(buf.duration.toFixed(3))}
                    onChange={(e) => {
                      const en = Math.max(0.05, Math.min(buf.duration, Number(e.target.value) || 0));
                      const s = Math.min(region?.startSec ?? 0, en - 0.02);
                      setRegion({ startSec: Math.max(0, s), endSec: en });
                    }}
                    style={{ width: 82 }}
                  />
                </label>
                {region && (
                  <button
                    type="button"
                    className="btn-pill btn-compact"
                    onClick={() => setRegion(null)}
                  >
                    Clear Selection
                  </button>
                )}
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                <button
                  type="button"
                  data-testid="editor-crop-btn"
                  className="btn-pill btn-compact btn-primary"
                  disabled={!hasSelection}
                  onClick={() => void handleCropSelection()}
                >
                  Crop to Selection
                </button>
                <button
                  type="button"
                  data-testid="editor-cut-btn"
                  className="btn-pill btn-compact"
                  disabled={!hasSelection}
                  onClick={() => void handleCutSelection()}
                >
                  Cut Selection
                </button>
                <button
                  type="button"
                  data-testid="editor-undo-btn"
                  className="btn-pill btn-compact"
                  disabled={undoStack.length === 0}
                  onClick={() => void handleUndo()}
                >
                  Undo
                </button>
                <button
                  type="button"
                  data-testid="editor-reset-btn"
                  className="btn-pill btn-compact"
                  disabled={undoStack.length === 0}
                  onClick={() => void handleReset()}
                >
                  Reset
                </button>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Open in Studio Destination Modal */}
      <Dialog.Root open={studioModalOpen} onOpenChange={setStudioModalOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="dialog-content" style={{ width: 420 }} data-testid="editor-studio-modal">
            <Dialog.Title style={{ margin: '0 0 10px', fontSize: 17, fontFamily: 'var(--font-display)' }}>
              Open Recording in Studio
            </Dialog.Title>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="studio-well" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <strong style={{ fontSize: 13 }}>1. New Project</strong>
                <input
                  type="text"
                  value={newProjName}
                  onChange={(e) => setNewProjName(e.target.value)}
                  placeholder="Project name..."
                />
                <button
                  type="button"
                  className="btn-pill btn-primary"
                  data-testid="editor-new-project-btn"
                  onClick={() => void openStudioHandoff('new')}
                >
                  Create New Project
                </button>
              </div>

              <div className="studio-well" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <strong style={{ fontSize: 13 }}>2. Existing Project</strong>
                {projects.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    No existing projects found yet.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 170, overflowY: 'auto' }}>
                    {projects.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        className="btn-pill btn-compact"
                        style={{ justifyContent: 'space-between' }}
                        onClick={() => void openStudioHandoff('existing', p.id)}
                      >
                        <span>{p.name}</span>
                        <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>{p.assetCount} assets</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <Dialog.Close asChild>
                  <button type="button" className="btn-pill btn-compact">Cancel</button>
                </Dialog.Close>
              </div>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
