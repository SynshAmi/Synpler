import { useEffect, useRef, useState } from 'react';
import WaveSurfer from 'wavesurfer.js';
import RegionsPlugin, { type Region } from 'wavesurfer.js/dist/plugins/regions.esm.js';
import { computePeaks, deserializePeaks, peaksToWaveSurferChannels } from '../../audio/dsp/peaks.js';
import { bufferCache } from '../../audio/engine/buffer-cache.js';
import { ensureAudioContextRunning } from '../../audio/engine/context.js';
import { transportEngine } from '../../audio/engine/transport.js';
import { setSamplerSourceAction } from '../../state/actions/lab.js';
import {
  assignSlicesToPadsAction,
  assignSingleSliceToPadAction,
  deleteSliceAction,
  setSamplerSnapToZeroAction,
  updateSliceAction,
} from '../../state/actions/sampler.js';
import type { Asset, PadBank, PadId, Slice } from '../../state/schema.js';
import { useStudioStore } from '../../state/store.js';
import { readPeaksBytes } from '../../storage/opfs.js';
import {
  chopBeatGridAction,
  chopEqualAction,
  chopTransientsAction,
  exportSliceWav,
  runManualZeroCrossingSliceAdd,
} from './sampler-actions.js';
import { splitSliceAction } from '../../state/actions/sampler.js';
import { cropRegionToNewAsset } from '../lab/lab-actions.js';

interface SourceSliceViewProps {
  projectId: string;
  sourceAsset?: Asset;
  slices: Slice[];
  snapToZero: boolean;
  activeBank: PadBank;
  selectedPadId: PadId;
  selectedSliceId: string | null;
  onSelectSlice: (sliceId: string | null) => void;
}

const SLICE_COLORS = [
  'rgba(245, 165, 36, 0.24)',
  'rgba(72, 201, 176, 0.24)',
  'rgba(91, 141, 239, 0.24)',
  'rgba(217, 119, 255, 0.24)',
];

export function SourceSliceView({
  projectId,
  sourceAsset,
  slices,
  snapToZero,
  activeBank,
  selectedPadId,
  selectedSliceId,
  onSelectSlice,
}: SourceSliceViewProps) {
  const assets = useStudioStore((s) => s.project.assets);
  const assetList = Object.values(assets);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const wsRef = useRef<WaveSurfer | null>(null);
  const regionsRef = useRef<ReturnType<typeof RegionsPlugin.create> | null>(null);
  const wsLoadedRef = useRef(false);
  const suppressSyncRef = useRef(false);

  const [wsReady, setWsReady] = useState(false);
  const [zoomPxPerSec, setZoomPxPerSec] = useState(0);
  const [playheadSec, setPlayheadSec] = useState(0);
  const [sampleTrim, setSampleTrim] = useState<{ startSec: number; endSec: number }>({
    startSec: 0,
    endSec: sourceAsset?.durationSec ?? 0,
  });
  const [draftRange, setDraftRange] = useState<{ startSec: number; endSec: number } | null>(null);
  const [chopMode, setChopMode] = useState<'equal' | 'grid' | 'transients'>('equal');
  const [chopWriteMode, setChopWriteMode] = useState<'replace' | 'add'>('replace');
  const [equalCount, setEqualCount] = useState<2 | 4 | 8 | 16 | 32>(8);
  const [gridSubdiv, setGridSubdiv] = useState<0.25 | 1 | 2 | 4>(1);
  const [sensitivity, setSensitivity] = useState(0.5);
  const [dropActive, setDropActive] = useState(false);
  const [samplerNotice, setSamplerNotice] = useState<string | null>(null);
  const [croppingBusy, setCroppingBusy] = useState(false);
  const pendingDropRangeRef = useRef<{ assetId: string; startSec: number; endSec: number } | null>(
    null,
  );
  const [playingPreviewKey, setPlayingPreviewKey] = useState<string | null>(null);
  const previewSourceRef = useRef<{ source: AudioBufferSourceNode; gain: GainNode } | null>(null);
  const previewMetaRef = useRef<{
    startSec: number;
    endSec: number;
    startCtxTime: number;
    ctx: AudioContext;
  } | null>(null);
  const rafCursorRef = useRef<number | null>(null);
  const lastScrubAudioMsRef = useRef(0);
  const previewReqIdRef = useRef(0);

  const stopAudioPreview = () => {
    previewReqIdRef.current++;
    if (rafCursorRef.current !== null) {
      cancelAnimationFrame(rafCursorRef.current);
      rafCursorRef.current = null;
    }
    previewMetaRef.current = null;
    const active = previewSourceRef.current;
    previewSourceRef.current = null;
    if (active) {
      try {
        active.gain.gain.setValueAtTime(active.gain.gain.value, active.gain.context.currentTime);
        active.gain.gain.linearRampToValueAtTime(0, active.gain.context.currentTime + 0.015);
        active.source.stop(active.gain.context.currentTime + 0.02);
      } catch {
        try {
          active.source.stop();
        } catch {
          // Ignore already stopped
        }
      }
    }
    setPlayingPreviewKey(null);
  };

  const toggleAudioPreview = async (key: string, startSec: number, endSec: number) => {
    if (!sourceAsset) return;
    if (playingPreviewKey === key) {
      stopAudioPreview();
      return;
    }
    stopAudioPreview();
    const myReq = ++previewReqIdRef.current;
    const ctx = await ensureAudioContextRunning();
    if (myReq !== previewReqIdRef.current) return;
    const { moduleBus } = await transportEngine.getModuleBuses();
    if (myReq !== previewReqIdRef.current) return;
    const buf = await bufferCache.getBuffer(projectId, sourceAsset);
    if (myReq !== previewReqIdRef.current) return;

    const safeStart = Math.max(0, Math.min(buf.duration - 0.01, startSec));
    const safeEnd = Math.max(safeStart + 0.01, Math.min(buf.duration, endSec));
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const gain = ctx.createGain();
    gain.gain.value = 0.9;
    src.connect(gain);
    gain.connect(moduleBus);
    previewSourceRef.current = { source: src, gain };
    previewMetaRef.current = {
      startSec: safeStart,
      endSec: safeEnd,
      startCtxTime: ctx.currentTime,
      ctx,
    };
    setPlayheadSec(safeStart);
    wsRef.current?.setTime(safeStart);
    setPlayingPreviewKey(key);

    const tickCursor = () => {
      const meta = previewMetaRef.current;
      if (!meta) return;
      const pos = Math.min(meta.endSec, meta.startSec + Math.max(0, meta.ctx.currentTime - meta.startCtxTime));
      setPlayheadSec(pos);
      wsRef.current?.setTime(pos);
      if (pos < meta.endSec) {
        rafCursorRef.current = requestAnimationFrame(tickCursor);
      }
    };
    rafCursorRef.current = requestAnimationFrame(tickCursor);

    src.onended = () => {
      if (previewSourceRef.current?.source === src) {
        previewSourceRef.current = null;
        previewMetaRef.current = null;
        if (rafCursorRef.current !== null) {
          cancelAnimationFrame(rafCursorRef.current);
          rafCursorRef.current = null;
        }
        setPlayingPreviewKey((curr) => (curr === key ? null : curr));
      }
    };
    src.start(ctx.currentTime, safeStart, safeEnd - safeStart);
  };

  const scrubToPosition = (posSec: number, auditionGrain = true) => {
    if (!sourceAsset) return;
    const clamped = Math.max(0, Math.min(sourceAsset.durationSec, posSec));
    setPlayheadSec(clamped);
    wsRef.current?.setTime(clamped);
    if (!auditionGrain) return;
    const nowMs = performance.now();
    if (nowMs - lastScrubAudioMsRef.current < 75) return;
    lastScrubAudioMsRef.current = nowMs;
    const grainEnd = Math.min(sourceAsset.durationSec, clamped + 0.14);
    if (grainEnd > clamped + 0.015) {
      void toggleAudioPreview('scrub', clamped, grainEnd);
    }
  };

  const sourceAssetId = sourceAsset?.id;
  const sourceDurationSec = sourceAsset?.durationSec ?? 0;
  useEffect(() => {
    const pending = pendingDropRangeRef.current;
    if (pending && sourceAssetId && pending.assetId === sourceAssetId) {
      pendingDropRangeRef.current = null;
      setDraftRange({ startSec: pending.startSec, endSec: pending.endSec });
      setSampleTrim({ startSec: pending.startSec, endSec: pending.endSec });
    } else {
      setDraftRange(null);
      setSampleTrim({ startSec: 0, endSec: sourceDurationSec });
    }
    setPlayheadSec(0);
    stopAudioPreview();
    return () => stopAudioPreview();
  }, [sourceAssetId, sourceDurationSec]);

  const clearDraftSelection = () => {
    setDraftRange(null);
    const rp = regionsRef.current;
    if (rp) {
      for (const r of rp.getRegions()) {
        if (!r.id.startsWith('slice:')) r.remove();
      }
    }
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !sourceAsset) return;
    let disposed = false;
    wsLoadedRef.current = false;
    setWsReady(false);

    const rp = RegionsPlugin.create();
    regionsRef.current = rp;

    const ws = WaveSurfer.create({
      container,
      height: 116,
      waveColor: '#2dd4ff',
      progressColor: '#ff5634',
      cursorColor: '#ffffff',
      minPxPerSec: zoomPxPerSec,
      fillParent: true,
      interact: true,
      duration: sourceAsset.durationSec,
      peaks: [new Float32Array([0, 0])],
      plugins: [rp],
    });
    wsRef.current = ws;

    rp.enableDragSelection({
      color: 'rgba(255, 255, 255, 0.16)',
      drag: true,
      resize: true,
    });

    rp.on('region-created', (reg: Region) => {
      if (suppressSyncRef.current) return;
      if (!reg.id.startsWith('slice:')) {
        // Temporary manual selection range for Add Slice
        for (const r of rp.getRegions()) {
          if (!r.id.startsWith('slice:') && r.id !== reg.id) r.remove();
        }
        setDraftRange({
          startSec: Number(reg.start.toFixed(4)),
          endSec: Number(reg.end.toFixed(4)),
        });
      }
    });

    rp.on('region-updated', (reg: Region) => {
      if (suppressSyncRef.current) return;
      if (reg.id.startsWith('slice:')) {
        const sid = reg.id.slice('slice:'.length);
        updateSliceAction(sourceAsset.id, sid, {
          startSec: Math.max(0, Number(reg.start.toFixed(4))),
          endSec: Math.min(sourceAsset.durationSec, Number(reg.end.toFixed(4))),
        });
      } else {
        setDraftRange({
          startSec: Number(reg.start.toFixed(4)),
          endSec: Number(reg.end.toFixed(4)),
        });
      }
    });

    rp.on('region-clicked', (reg: Region) => {
      if (reg.id.startsWith('slice:')) {
        onSelectSlice(reg.id.slice('slice:'.length));
      }
    });

    ws.on('click', (relativeX: number) => {
      const seekSec = Math.max(0, Math.min(sourceAsset.durationSec, relativeX * sourceAsset.durationSec));
      setPlayheadSec(seekSec);
      ws.setTime(seekSec);
      void toggleAudioPreview('cursor', seekSec, sampleTrim.endSec > seekSec + 0.02 ? sampleTrim.endSec : sourceAsset.durationSec);
    });

    void (async () => {
      let wsPeaks: Float32Array[];
      const opfs = await readPeaksBytes(projectId, sourceAsset.id);
      if (disposed) return;
      if (opfs) {
        wsPeaks = peaksToWaveSurferChannels(deserializePeaks(opfs), true);
      } else {
        const buf = await bufferCache.getBuffer(projectId, sourceAsset);
        if (disposed) return;
        wsPeaks = peaksToWaveSurferChannels(computePeaks([buf.getChannelData(0)]), true);
      }
      if (disposed) return;
      try {
        await ws.load('', wsPeaks, sourceAsset.durationSec);
      } catch {
        return;
      }
      if (disposed) return;
      wsLoadedRef.current = true;
      setWsReady(true);
    })();

    return () => {
      disposed = true;
      wsLoadedRef.current = false;
      regionsRef.current = null;
      wsRef.current = null;
      ws.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, sourceAsset?.id, sourceAsset?.durationSec]);

  useEffect(() => {
    const ws = wsRef.current;
    if (!ws || !wsReady || !wsLoadedRef.current || !ws.getDecodedData()) return;
    ws.zoom(zoomPxPerSec);
  }, [zoomPxPerSec, wsReady]);

  // Render slice regions on WaveSurfer
  useEffect(() => {
    const rp = regionsRef.current;
    if (!rp || !wsReady || !wsLoadedRef.current) return;

    suppressSyncRef.current = true;
    for (const r of rp.getRegions()) {
      if (r.id.startsWith('slice:')) r.remove();
    }
    slices.forEach((sl, idx) => {
      const label = document.createElement('span');
      label.textContent = `${idx + 1}`;
      label.style.fontSize = '10px';
      label.style.fontWeight = '700';
      label.style.padding = '1px 4px';
      label.style.background = 'rgba(11,13,18,0.8)';
      label.style.color = '#e9edf5';
      rp.addRegion({
        id: `slice:${sl.id}`,
        start: sl.startSec,
        end: sl.endSec,
        color:
          selectedSliceId === sl.id
            ? 'rgba(245, 165, 36, 0.42)'
            : SLICE_COLORS[idx % SLICE_COLORS.length]!,
        drag: true,
        resize: true,
        content: label,
      });
    });
    if (draftRange && wsLoadedRef.current) {
      const hasDraft = rp.getRegions().some((r) => !r.id.startsWith('slice:'));
      if (!hasDraft) {
        rp.addRegion({
          id: 'draft-selection',
          start: draftRange.startSec,
          end: draftRange.endSec,
          color: 'rgba(255, 255, 255, 0.16)',
          drag: true,
          resize: true,
        });
      }
    }
    suppressSyncRef.current = false;
  }, [slices, selectedSliceId, wsReady, draftRange]);

  const bpmConfidenceLow =
    sourceAsset?.overrides?.bpm === undefined &&
    sourceAsset?.analysis?.bpmConfidenceLevel === 'low';

  const selectedSlice = slices.find((s) => s.id === selectedSliceId) ?? null;

  const handleDropOnSampler = (e: React.DragEvent) => {
    setDropActive(false);
    const clipJson = e.dataTransfer.getData('application/x-synpler-clip');
    if (clipJson) {
      try {
        const parsed = JSON.parse(clipJson) as {
          assetId?: string;
          startSec?: number;
          endSec?: number;
          name?: string;
        };
        if (parsed.assetId) {
          e.preventDefault();
          const a = assets[parsed.assetId];
          const isSubRange =
            a &&
            parsed.startSec !== undefined &&
            parsed.endSec !== undefined &&
            (parsed.startSec > 0.01 || parsed.endSec < a.durationSec - 0.01);
          if (isSubRange && parsed.startSec !== undefined && parsed.endSec !== undefined) {
            pendingDropRangeRef.current = {
              assetId: parsed.assetId,
              startSec: parsed.startSec,
              endSec: parsed.endSec,
            };
            if (sourceAsset?.id === parsed.assetId) {
              setDraftRange({ startSec: parsed.startSec, endSec: parsed.endSec });
            }
            setSamplerNotice(
              `Loaded arrangement clip "${parsed.name ?? a.name}" (${parsed.startSec.toFixed(2)}–${parsed.endSec.toFixed(2)}s)`,
            );
          } else {
            setSamplerNotice(`Loaded arrangement clip "${parsed.name ?? a?.name ?? 'Audio'}"`);
          }
          setSamplerSourceAction(parsed.assetId);
          return;
        }
      } catch {
        // Fall through to asset drop
      }
    }
    const aid = e.dataTransfer.getData('application/x-synpler-asset');
    if (aid) {
      e.preventDefault();
      setSamplerNotice(null);
      setSamplerSourceAction(aid);
    }
  };

  return (
    <div
      data-testid="sampler-source-panel"
      onDragOver={(e) => {
        if (
          e.dataTransfer.types.includes('application/x-synpler-clip') ||
          e.dataTransfer.types.includes('application/x-synpler-asset')
        ) {
          e.preventDefault();
          if (!dropActive) setDropActive(true);
        }
      }}
      onDragLeave={() => setDropActive(false)}
      onDrop={handleDropOnSampler}
      className="studio-card"
      style={{
        padding: 16,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        borderColor: dropActive ? 'var(--accent-sampler)' : undefined,
      }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <strong style={{ color: 'var(--accent-sampler)' }}>Source &amp; Slicing</strong>
          <select
            aria-label="Sampler Source"
            data-testid="sampler-source-select"
            value={sourceAsset?.id ?? ''}
            onChange={(e) => {
              if (e.target.value) {
                setSamplerNotice(null);
                setSamplerSourceAction(e.target.value);
              }
            }}
          >
            <option value="">Select source audio…</option>
            {assetList.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} ({a.durationSec.toFixed(1)}s)
              </option>
            ))}
          </select>

          <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
            <input
              type="checkbox"
              data-testid="sampler-zero-snap-checkbox"
              checked={snapToZero}
              onChange={(e) => setSamplerSnapToZeroAction(e.target.checked)}
            />
            <span>Snap zero-crossings</span>
          </label>
        </div>

        {sourceAsset && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn-pill btn-compact"
              data-testid="sampler-preview-source-btn"
              onClick={() => void toggleAudioPreview('source', 0, sourceAsset.durationSec)}
              style={{
                fontSize: 12,
                padding: '4px 11px',
                fontWeight: 600,
                borderColor:
                  playingPreviewKey === 'source'
                    ? 'var(--accent-sampler)'
                    : 'rgba(245, 165, 36, 0.5)',
                background:
                  playingPreviewKey === 'source'
                    ? 'rgba(245, 165, 36, 0.22)'
                    : 'rgba(245, 165, 36, 0.08)',
              }}
            >
              {playingPreviewKey === 'source' ? '■ Stop Sample' : '▶ Play Full Sample'}
            </button>
            <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
              {sourceAsset.durationSec.toFixed(2)}s
            </span>
            <span>Zoom</span>
            <input
              type="range"
              min={0}
              max={Math.max(200, Math.round(sourceAsset.sampleRate / 32))}
              step={10}
              value={zoomPxPerSec}
              onChange={(e) => setZoomPxPerSec(Number(e.target.value))}
            />
            <button type="button" onClick={() => setZoomPxPerSec(0)} style={{ fontSize: 11, padding: '2px 7px' }}>
              Fit
            </button>
          </div>
        )}
      </div>

      {samplerNotice && (
        <div
          data-testid="sampler-notice"
          className="badge-chip"
          style={{ alignSelf: 'flex-start', color: '#fbbf24' }}
        >
          {samplerNotice}
        </div>
      )}

      {sourceAsset ? (
        <>
          <div
            ref={containerRef}
            data-testid="sampler-waveform"
            style={{
              background: 'var(--bg-0)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-sm)',
              padding: 6,
            }}
          />

          {/* Moving Playback Cursor & Scrub Bar */}
          <div
            data-testid="sampler-scrub-bar"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '6px 10px',
              background: 'var(--bg-2)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-sm)',
              fontSize: 12,
            }}
          >
            <button
              type="button"
              data-testid="sampler-play-from-cursor-btn"
              onClick={() =>
                void toggleAudioPreview(
                  'cursor',
                  playheadSec,
                  sampleTrim.endSec > playheadSec + 0.02 ? sampleTrim.endSec : sourceAsset.durationSec,
                )
              }
              style={{ fontSize: 11, padding: '3px 9px', borderColor: 'var(--accent-sampler)' }}
            >
              {playingPreviewKey === 'cursor' ? '■ Stop' : '▶ Play from Cursor'}
            </button>
            <span style={{ color: 'var(--text-secondary)', fontSize: 11 }}>Scrub</span>
            <input
              type="range"
              aria-label="Scrub sample playback position"
              data-testid="sampler-scrub-slider"
              min={0}
              max={Math.max(0.05, sourceAsset.durationSec)}
              step={0.01}
              value={Math.min(playheadSec, sourceAsset.durationSec)}
              onChange={(e) => scrubToPosition(Number(e.target.value), true)}
              style={{ flex: 1 }}
            />
            <span className="mono" data-testid="sampler-playhead-readout" style={{ fontSize: 11, color: 'var(--text-primary)', minWidth: 92, textAlign: 'right' }}>
              {playheadSec.toFixed(2)}s / {sourceAsset.durationSec.toFixed(2)}s
            </span>
          </div>

          {/* Source Sample Editor (non-destructive Trim & Crop) */}
          <div
            data-testid="sampler-sample-editor-bar"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: 8,
              padding: '8px 10px',
              background: 'var(--bg-2)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-sm)',
              fontSize: 12,
            }}
          >
            <strong style={{ fontSize: 11.5, color: 'var(--accent-lab)' }}>Source Sample Editor</strong>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <span style={{ color: 'var(--text-secondary)' }}>Start (s)</span>
              <input
                type="number"
                data-testid="sampler-trim-start-input"
                min={0}
                max={Math.max(0, sampleTrim.endSec - 0.02)}
                step={0.01}
                value={Number(sampleTrim.startSec.toFixed(3))}
                onChange={(e) => {
                  const v = Math.max(0, Math.min(sampleTrim.endSec - 0.02, Number(e.target.value) || 0));
                  setSampleTrim((prev) => ({ ...prev, startSec: v }));
                }}
                style={{ width: 70, fontSize: 11 }}
              />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <span style={{ color: 'var(--text-secondary)' }}>End (s)</span>
              <input
                type="number"
                data-testid="sampler-trim-end-input"
                min={Math.min(sourceAsset.durationSec, sampleTrim.startSec + 0.02)}
                max={sourceAsset.durationSec}
                step={0.01}
                value={Number(sampleTrim.endSec.toFixed(3))}
                onChange={(e) => {
                  const v = Math.max(
                    sampleTrim.startSec + 0.02,
                    Math.min(sourceAsset.durationSec, Number(e.target.value) || sourceAsset.durationSec),
                  );
                  setSampleTrim((prev) => ({ ...prev, endSec: v }));
                }}
                style={{ width: 70, fontSize: 11 }}
              />
            </label>
            {draftRange && (
              <button
                type="button"
                data-testid="sampler-use-selection-trim-btn"
                onClick={() => setSampleTrim({ startSec: draftRange.startSec, endSec: draftRange.endSec })}
                style={{ fontSize: 11, padding: '3px 8px' }}
              >
                Use Waveform Selection
              </button>
            )}
            <button
              type="button"
              data-testid="sampler-preview-trim-btn"
              onClick={() => void toggleAudioPreview('sample-trim', sampleTrim.startSec, sampleTrim.endSec)}
              style={{ fontSize: 11, padding: '3px 8px' }}
            >
              {playingPreviewKey === 'sample-trim' ? '■ Stop Trim' : '▶ Preview Trim'}
            </button>
            <button
              type="button"
              disabled={
                croppingBusy ||
                sampleTrim.endSec - sampleTrim.startSec < 0.02 ||
                (sampleTrim.startSec < 0.002 && sampleTrim.endSec > sourceAsset.durationSec - 0.002)
              }
              data-testid="sampler-apply-trim-btn"
              onClick={() => {
                setCroppingBusy(true);
                void cropRegionToNewAsset(sourceAsset.id, sampleTrim.startSec, sampleTrim.endSec)
                  .then((newId) => {
                    if (newId) {
                      setDraftRange(null);
                      setSamplerSourceAction(newId);
                      setSamplerNotice('Created new trimmed sample (original preserved in Library)');
                    }
                  })
                  .finally(() => setCroppingBusy(false));
              }}
              style={{ fontSize: 11, padding: '3px 8px', borderColor: 'var(--accent-lab)' }}
            >
              {croppingBusy ? 'Trimming…' : 'Apply Trim (New Sample)'}
            </button>
            {(sampleTrim.startSec > 0.002 || sampleTrim.endSec < sourceAsset.durationSec - 0.002) && (
              <button
                type="button"
                data-testid="sampler-reset-trim-btn"
                onClick={() => setSampleTrim({ startSec: 0, endSec: sourceAsset.durationSec })}
                style={{ fontSize: 11, padding: '3px 7px' }}
              >
                Reset
              </button>
            )}
          </div>

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 8,
              fontSize: 11.5,
              color: 'var(--text-secondary)',
            }}
          >
            <span>
              <strong>Chops &amp; Slicing:</strong> Click waveform to seek, drag to select a range, or drag slice edges to fine-tune chop boundaries.
            </span>
            <span style={{ color: 'var(--text-muted)' }}>
              Drop any Arrangement clip (⋮⋮) or Library item here
            </span>
          </div>

          {/* Chopping & Slicing toolbar */}
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, fontSize: 12 }}>
            <select
              aria-label="Chop mode"
              data-testid="sampler-chop-mode"
              value={chopMode}
              onChange={(e) => setChopMode(e.target.value as 'equal' | 'grid' | 'transients')}
            >
              <option value="equal">Equal divisions</option>
              <option value="grid">Beat grid</option>
              <option value="transients">Transients (onsets)</option>
            </select>

            {chopMode === 'equal' && (
              <select
                aria-label="Equal divisions count"
                data-testid="sampler-equal-count"
                value={equalCount}
                onChange={(e) => setEqualCount(Number(e.target.value) as 2 | 4 | 8 | 16 | 32)}
              >
                {[2, 4, 8, 16, 32].map((n) => (
                  <option key={n} value={n}>
                    {n} slices
                  </option>
                ))}
              </select>
            )}

            {chopMode === 'grid' && (
              <>
                <select
                  aria-label="Beat grid subdivision"
                  data-testid="sampler-grid-subdiv"
                  value={gridSubdiv}
                  onChange={(e) => setGridSubdiv(Number(e.target.value) as 0.25 | 1 | 2 | 4)}
                >
                  <option value={0.25}>1/4 beat</option>
                  <option value={1}>1 beat</option>
                  <option value={2}>2 beats</option>
                  <option value={4}>1 bar</option>
                </select>
                {bpmConfidenceLow && (
                  <span style={{ color: 'var(--status-warn)', fontSize: 11 }}>
                    Warning: low BPM confidence (override BPM in Lab if needed)
                  </span>
                )}
              </>
            )}

            {chopMode === 'transients' && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <span>Sensitivity</span>
                <input
                  type="range"
                  data-testid="sampler-transient-sensitivity"
                  min={0}
                  max={1}
                  step={0.05}
                  value={sensitivity}
                  onChange={(e) => setSensitivity(Number(e.target.value))}
                />
                <span className="mono">{Math.round(sensitivity * 100)}%</span>
              </label>
            )}

            <select
              aria-label="Chop action mode"
              data-testid="sampler-chop-write-mode"
              value={chopWriteMode}
              onChange={(e) => setChopWriteMode(e.target.value as 'replace' | 'add')}
            >
              <option value="replace">Replace existing slices</option>
              <option value="add">Add to existing slices</option>
            </select>

            <button
              type="button"
              data-testid="sampler-chop-btn"
              onClick={() => {
                const range = draftRange ?? undefined;
                if (chopMode === 'equal') {
                  void chopEqualAction(sourceAsset.id, equalCount, chopWriteMode, range);
                } else if (chopMode === 'grid') {
                  void chopBeatGridAction(sourceAsset.id, gridSubdiv, chopWriteMode, range);
                } else {
                  void chopTransientsAction(sourceAsset.id, sensitivity, chopWriteMode, range);
                }
              }}
              style={{ borderColor: 'var(--accent-sampler)' }}
            >
              Chop
            </button>

            <span style={{ color: 'var(--border-strong)' }}>|</span>

            <button
              type="button"
              data-testid="sampler-add-slice-btn"
              onClick={() => {
                const r = draftRange ?? {
                  startSec: 0,
                  endSec: Math.min(sourceAsset.durationSec, 0.5),
                };
                void runManualZeroCrossingSliceAdd(sourceAsset.id, r.startSec, r.endSec);
              }}
              style={{ borderColor: 'var(--accent-sampler)' }}
            >
              + Manual Slice
            </button>

            {draftRange && (
              <>
                <button
                  type="button"
                  data-testid="sampler-preview-range-btn"
                  onClick={() =>
                    void toggleAudioPreview('draft-range', draftRange.startSec, draftRange.endSec)
                  }
                  style={{ fontSize: 11, padding: '3px 8px' }}
                >
                  {playingPreviewKey === 'draft-range' ? '■ Stop Range' : '▶ Play Selection'}
                </button>
                <button
                  type="button"
                  disabled={croppingBusy}
                  data-testid="sampler-crop-sample-btn"
                  onClick={() => {
                    setCroppingBusy(true);
                    void cropRegionToNewAsset(
                      sourceAsset.id,
                      draftRange.startSec,
                      draftRange.endSec,
                    )
                      .then((newId) => {
                        if (newId) {
                          setDraftRange(null);
                          setSamplerSourceAction(newId);
                          setSamplerNotice('Cropped selection into a new editable sample');
                        }
                      })
                      .finally(() => setCroppingBusy(false));
                  }}
                  style={{ fontSize: 11, padding: '3px 8px', borderColor: 'var(--accent-lab)' }}
                >
                  {croppingBusy ? 'Cropping…' : 'Crop to Sample'}
                </button>
                <button
                  type="button"
                  data-testid="sampler-clear-range-btn"
                  onClick={clearDraftSelection}
                  style={{ fontSize: 11, padding: '3px 7px' }}
                >
                  Clear ({draftRange.startSec.toFixed(2)}–{draftRange.endSec.toFixed(2)}s)
                </button>
              </>
            )}

            <button
              type="button"
              disabled={slices.length === 0}
              data-testid="sampler-assign-all-btn"
              onClick={() => assignSlicesToPadsAction(slices, activeBank)}
            >
              Assign slices to Bank {activeBank} ({slices.length})
            </button>
          </div>

          {/* Slice pills */}
          {slices.length > 0 && (
            <div
              data-testid="sampler-slice-list"
              style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}
            >
              {slices.map((sl, idx) => {
                const slicePreviewKey = `slice:${sl.id}`;
                const isPreviewing = playingPreviewKey === slicePreviewKey;
                return (
                  <div
                    key={sl.id}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData('application/x-synpler-slice', JSON.stringify(sl));
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      borderRadius: 6,
                      border: `1px solid ${
                        selectedSliceId === sl.id
                          ? 'var(--accent-sampler)'
                          : 'var(--border-subtle)'
                      }`,
                      background: isPreviewing ? 'rgba(245, 165, 36, 0.14)' : 'var(--bg-2)',
                      overflow: 'hidden',
                    }}
                  >
                    <button
                      type="button"
                      data-testid={`sampler-preview-slice-${idx}`}
                      title={`Audition ${sl.name ?? `Slice ${idx + 1}`}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectSlice(sl.id);
                        void toggleAudioPreview(slicePreviewKey, sl.startSec, sl.endSec);
                      }}
                      style={{
                        fontSize: 11,
                        padding: '3px 6px',
                        border: 'none',
                        borderRight: '1px solid var(--border-subtle)',
                        borderRadius: 0,
                        background: 'transparent',
                        color: isPreviewing ? 'var(--accent-sampler)' : 'var(--text-primary)',
                      }}
                    >
                      {isPreviewing ? '■' : '▶'}
                    </button>
                    <button
                      type="button"
                      data-testid={`sampler-slice-pill-${idx}`}
                      onClick={() => onSelectSlice(sl.id)}
                      style={{
                        fontSize: 11,
                        padding: '3px 8px',
                        border: 'none',
                        borderRadius: 0,
                        background: 'transparent',
                      }}
                    >
                      #{idx + 1} ({sl.startSec.toFixed(2)}–{sl.endSec.toFixed(2)}s)
                    </button>
                  </div>
                );
              })}

              {selectedSlice && (
                <div
                  data-testid="sampler-slice-editor"
                  className="studio-well"
                  style={{
                    width: '100%',
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: 8,
                    padding: '6px 10px',
                    marginTop: 4,
                    fontSize: 11.5,
                  }}
                >
                  <strong style={{ color: 'var(--accent-sampler)' }}>
                    Edit Slice #{slices.findIndex((s) => s.id === selectedSlice.id) + 1}
                  </strong>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <span>Start (s)</span>
                    <input
                      type="number"
                      className="mono"
                      data-testid="sampler-slice-start-input"
                      step={0.01}
                      min={0}
                      max={Math.max(0, Number((selectedSlice.endSec - 0.02).toFixed(3)))}
                      value={Number(selectedSlice.startSec.toFixed(3))}
                      onChange={(e) => {
                        const raw = Number(e.target.value);
                        if (!Number.isFinite(raw)) return;
                        const clamped = Math.max(0, Math.min(selectedSlice.endSec - 0.02, raw));
                        updateSliceAction(sourceAsset.id, selectedSlice.id, {
                          startSec: Number(clamped.toFixed(4)),
                        });
                      }}
                      style={{ width: 72, fontSize: 11, padding: '2px 5px' }}
                    />
                  </label>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <span>End (s)</span>
                    <input
                      type="number"
                      className="mono"
                      data-testid="sampler-slice-end-input"
                      step={0.01}
                      min={Number((selectedSlice.startSec + 0.02).toFixed(3))}
                      max={Number(sourceAsset.durationSec.toFixed(3))}
                      value={Number(selectedSlice.endSec.toFixed(3))}
                      onChange={(e) => {
                        const raw = Number(e.target.value);
                        if (!Number.isFinite(raw)) return;
                        const clamped = Math.min(
                          sourceAsset.durationSec,
                          Math.max(selectedSlice.startSec + 0.02, raw),
                        );
                        updateSliceAction(sourceAsset.id, selectedSlice.id, {
                          endSec: Number(clamped.toFixed(4)),
                        });
                      }}
                      style={{ width: 72, fontSize: 11, padding: '2px 5px' }}
                    />
                  </label>
                  <button
                    type="button"
                    data-testid="sampler-split-slice-btn"
                    onClick={() => {
                      const nextId = splitSliceAction(sourceAsset.id, selectedSlice.id);
                      if (nextId) onSelectSlice(nextId);
                    }}
                    style={{ fontSize: 11, padding: '3px 8px' }}
                  >
                    Split slice
                  </button>
                  <button
                    type="button"
                    data-testid="sampler-assign-selected-pad-btn"
                    onClick={() => assignSingleSliceToPadAction(selectedPadId, selectedSlice)}
                    style={{ fontSize: 11, padding: '3px 8px', borderColor: 'var(--accent-sampler)' }}
                  >
                    Assign to {selectedPadId}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void exportSliceWav(
                        sourceAsset.id,
                        selectedSlice.startSec,
                        selectedSlice.endSec,
                        selectedSlice.name ?? 'slice',
                      )
                    }
                    style={{ fontSize: 11, padding: '3px 8px' }}
                  >
                    Export slice WAV
                  </button>
                  <button
                    type="button"
                    data-testid="sampler-delete-slice-btn"
                    onClick={() => {
                      deleteSliceAction(sourceAsset.id, selectedSlice.id);
                      onSelectSlice(null);
                    }}
                    style={{ fontSize: 11, padding: '3px 8px', color: 'var(--status-err)' }}
                  >
                    Delete slice
                  </button>
                </div>
              )}
            </div>
          )}
        </>
      ) : (
        <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
          Select a source audio above, or drag a clip (⋮⋮) from the Arrangement / an asset from the Library sidebar to start slicing.
        </div>
      )}
    </div>
  );
}
