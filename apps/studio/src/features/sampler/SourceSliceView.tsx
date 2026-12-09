import { useEffect, useRef, useState } from 'react';
import WaveSurfer from 'wavesurfer.js';
import RegionsPlugin, { type Region } from 'wavesurfer.js/dist/plugins/regions.esm.js';
import { computePeaks, deserializePeaks, peaksToWaveSurferChannels } from '../../audio/dsp/peaks.js';
import { bufferCache } from '../../audio/engine/buffer-cache.js';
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
  const [draftRange, setDraftRange] = useState<{ startSec: number; endSec: number } | null>(null);
  const [chopMode, setChopMode] = useState<'equal' | 'grid' | 'transients'>('equal');
  const [chopWriteMode, setChopWriteMode] = useState<'replace' | 'add'>('replace');
  const [equalCount, setEqualCount] = useState<2 | 4 | 8 | 16 | 32>(8);
  const [gridSubdiv, setGridSubdiv] = useState<0.25 | 1 | 2 | 4>(1);
  const [sensitivity, setSensitivity] = useState(0.5);

  useEffect(() => {
    setDraftRange(null);
  }, [sourceAsset?.id]);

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
      height: 110,
      waveColor: '#f5a524',
      progressColor: '#fbbf58',
      cursorColor: '#e9edf5',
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
        drag: false,
        resize: true,
        content: label,
      });
    });
    suppressSyncRef.current = false;
  }, [slices, selectedSliceId, wsReady]);

  const bpmConfidenceLow =
    sourceAsset?.overrides?.bpm === undefined &&
    sourceAsset?.analysis?.bpmConfidenceLevel === 'low';

  const selectedSlice = slices.find((s) => s.id === selectedSliceId) ?? null;

  return (
    <div
      data-testid="sampler-source-panel"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('application/x-synpler-asset')) e.preventDefault();
      }}
      onDrop={(e) => {
        const aid = e.dataTransfer.getData('application/x-synpler-asset');
        if (aid) {
          e.preventDefault();
          setSamplerSourceAction(aid);
        }
      }}
      style={{
        background: 'var(--bg-1)',
        border: '1px solid var(--border-subtle)',
        borderRadius: 'var(--radius-md)',
        padding: 12,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <strong style={{ color: 'var(--accent-sampler)' }}>Source &amp; Slicing</strong>
          <select
            aria-label="Sampler Source"
            data-testid="sampler-source-select"
            value={sourceAsset?.id ?? ''}
            onChange={(e) => e.target.value && setSamplerSourceAction(e.target.value)}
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
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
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

          {/* Chop toolbar */}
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
            >
              Add slice
            </button>

            {draftRange && (
              <button
                type="button"
                data-testid="sampler-clear-range-btn"
                onClick={clearDraftSelection}
                style={{ fontSize: 11, padding: '3px 7px' }}
              >
                Clear range ({draftRange.startSec.toFixed(2)}–{draftRange.endSec.toFixed(2)}s)
              </button>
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
              {slices.map((sl, idx) => (
                <button
                  key={sl.id}
                  type="button"
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData('application/x-synpler-slice', JSON.stringify(sl));
                  }}
                  onClick={() => onSelectSlice(sl.id)}
                  style={{
                    fontSize: 11,
                    padding: '3px 8px',
                    borderColor:
                      selectedSliceId === sl.id ? 'var(--accent-sampler)' : 'var(--border-subtle)',
                  }}
                >
                  #{idx + 1} ({sl.startSec.toFixed(2)}–{sl.endSec.toFixed(2)}s)
                </button>
              ))}

              {selectedSlice && (
                <>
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
                </>
              )}
            </div>
          )}
        </>
      ) : (
        <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
          Select a source asset above or drag an asset from the Library sidebar to start slicing.
        </div>
      )}
    </div>
  );
}
