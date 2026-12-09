import { useEffect, useState } from 'react';
import { formatTimeMs } from '../../audio/dsp/time.js';
import { transportEngine } from '../../audio/engine/transport.js';
import {
  addSliceInSamplerAction,
  sendRegionToDawAction,
  setSamplerSourceAction,
} from '../../state/actions/lab.js';
import type { Asset } from '../../state/schema.js';
import { useStudioStore } from '../../state/store.js';
import { loadSettings } from '../../storage/settings.js';
import { matchAssetToProjectTempo } from '../daw/tempo-match.js';
import { runAssetAnalysis } from '../analysis/run-analysis.js';
import { AnalysisPanel } from './AnalysisPanel.js';
import { cropRegionToNewAsset, exportRegionAsWav } from './lab-actions.js';
import { ExtractMidiDialog } from '../midi/ExtractMidiDialog.js';
import { SeparateStemsDialog } from '../stems/SeparateStemsDialog.js';
import { StemPreviewMixer } from '../stems/StemPreviewMixer.js';
import { WaveformView } from './WaveformView.js';

interface LabViewProps {
  asset?: Asset;
}

export function LabView({ asset }: LabViewProps) {
  const projectId = useStudioStore((s) => s.project.id);
  const assets = useStudioStore((s) => s.project.assets);
  const samplerSourceAssetId = useStudioStore((s) => s.project.sampler.sourceAssetId);
  const ui = useStudioStore((s) => s.ui);
  const setUi = useStudioStore((s) => s.setUi);

  const [zoomPxPerSec, setZoomPxPerSec] = useState(0);
  const [stereoView, setStereoView] = useState(() => loadSettings().waveformStereo);
  const [showBeatGrid, setShowBeatGrid] = useState(true);
  const [showOnsets, setShowOnsets] = useState(true);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [stemsDialogOpen, setStemsDialogOpen] = useState(false);
  const [midiDialogOpen, setMidiDialogOpen] = useState(false);

  const region = asset ? ui.labRegionByAsset[asset.id] ?? null : null;
  const maxSampleZoomPxPerSec = asset ? Math.max(250, Math.round(asset.sampleRate / 32)) : 1500;

  // Reset zoom and ensure analysis runs when opening an asset in Audio Lab
  useEffect(() => {
    setZoomPxPerSec(0);
    setActionNotice(null);
    if (useStudioStore.getState().ui.activeTab === 'lab') {
      transportEngine.stopLab();
    }
    if (asset && !asset.analysis) {
      void runAssetAnalysis(asset.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asset?.id]);

  if (!asset) {
    return (
      <div>
        <h2 style={{ marginTop: 0 }}>Audio Lab</h2>
        <p style={{ color: 'var(--text-secondary)' }}>
          Import an audio file from the Library sidebar or drop files anywhere in Synpler.
        </p>
      </div>
    );
  }

  const updateRegion = (next: { startSec: number; endSec: number } | null) => {
    const cur = useStudioStore.getState().ui.labRegionByAsset;
    const updated = { ...cur };
    if (next && next.endSec > next.startSec) {
      updated[asset.id] = {
        startSec: Math.max(0, next.startSec),
        endSec: Math.min(asset.durationSec, next.endSec),
      };
    } else {
      delete updated[asset.id];
    }
    setUi({ labRegionByAsset: updated });
    transportEngine.syncLabLoop();
  };

  const toggleLoopSelection = () => {
    setUi({ labLoopSelection: !ui.labLoopSelection });
    transportEngine.syncLabLoop();
  };

  const hasRegion = Boolean(region && region.endSec - region.startSec > 0.005);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }} data-testid="lab-asset-card">
      {/* Header & Asset actions */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 12 }}>
          <h2 style={{ margin: 0 }}>{asset.name}</h2>
          <span className="mono" style={{ fontSize: 13, color: 'var(--accent-lab)' }} data-testid="lab-time-display">
            {formatTimeMs(ui.labPositionSec)} / {formatTimeMs(asset.durationSec)}
          </span>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          <button
            type="button"
            data-testid="lab-set-sampler-source-btn"
            onClick={() => {
              setSamplerSourceAction(asset.id);
              setActionNotice('Set as Sampler source');
            }}
            style={{
              borderColor: samplerSourceAssetId === asset.id ? 'var(--accent-sampler)' : undefined,
            }}
          >
            {samplerSourceAssetId === asset.id ? 'Sampler Source ✓' : 'Set as Sampler source'}
          </button>
          <button
            type="button"
            data-testid="lab-separate-stems-btn"
            onClick={() => setStemsDialogOpen(true)}
            style={{
              borderColor: ui.mlOnline ? undefined : 'var(--border-subtle)',
            }}
          >
            Separate stems
          </button>
          <button
            type="button"
            data-testid="lab-extract-midi-btn"
            onClick={() => setMidiDialogOpen(true)}
          >
            Extract MIDI
          </button>
          <button
            type="button"
            data-testid="lab-match-tempo-btn"
            onClick={() => {
              void matchAssetToProjectTempo(asset.id).then((res) => {
                if (res.error) setActionNotice(res.error);
                else if (res.warning) setActionNotice(`Tempo-matched (${res.warning})`);
                else setActionNotice('Rendered tempo-matched copy to Library');
              });
            }}
          >
            Match to tempo
          </button>
        </div>
      </div>

      {/* Transport + Waveform controls */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: 8,
          background: 'var(--bg-1)',
          border: '1px solid var(--border-subtle)',
          borderRadius: 'var(--radius-md)',
          padding: '8px 12px',
        }}
      >
        <button
          type="button"
          data-testid="lab-play-btn"
          onClick={() =>
            ui.transportPlaying ? transportEngine.pauseLab() : void transportEngine.playLab()
          }
          style={{ borderColor: ui.transportPlaying ? 'var(--accent-lab)' : undefined, minWidth: 68 }}
        >
          {ui.transportPlaying ? 'Pause' : 'Play'}
        </button>
        <button type="button" data-testid="lab-stop-btn" onClick={() => transportEngine.stopLab()}>
          Stop
        </button>
        <button
          type="button"
          data-testid="lab-loop-btn"
          onClick={toggleLoopSelection}
          style={{
            borderColor: ui.labLoopSelection ? 'var(--accent-lab)' : undefined,
            color: ui.labLoopSelection ? 'var(--accent-lab)' : undefined,
          }}
        >
          Loop selection
        </button>

        <span style={{ color: 'var(--border-strong)' }}>|</span>

        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
          <span>Zoom</span>
          <input
            type="range"
            aria-label="Waveform Zoom"
            data-testid="lab-zoom-slider"
            min={0}
            max={maxSampleZoomPxPerSec}
            step={10}
            value={zoomPxPerSec}
            onChange={(e) => setZoomPxPerSec(Number(e.target.value))}
          />
        </label>
        <button
          type="button"
          data-testid="lab-zoom-fit-btn"
          onClick={() => setZoomPxPerSec(0)}
          style={{ fontSize: 11, padding: '3px 8px' }}
        >
          Fit
        </button>
        <button
          type="button"
          data-testid="lab-zoom-sample-btn"
          onClick={() => setZoomPxPerSec(maxSampleZoomPxPerSec)}
          style={{ fontSize: 11, padding: '3px 8px' }}
          title={`Zoom to ~1 px = 32 samples (${maxSampleZoomPxPerSec} px/s)`}
        >
          1px = 32 smpl
        </button>

        <span style={{ color: 'var(--border-strong)' }}>|</span>

        {asset.channels === 2 && (
          <button
            type="button"
            data-testid="lab-stereo-toggle-btn"
            onClick={() => setStereoView((v) => !v)}
            style={{ fontSize: 11, padding: '3px 8px' }}
          >
            {stereoView ? 'View: Stereo' : 'View: Summed'}
          </button>
        )}

        <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
          <input
            type="checkbox"
            checked={showBeatGrid}
            onChange={(e) => setShowBeatGrid(e.target.checked)}
          />
          <span>Beat grid</span>
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
          <input
            type="checkbox"
            checked={showOnsets}
            onChange={(e) => setShowOnsets(e.target.checked)}
          />
          <span>Onsets</span>
        </label>
      </div>

      {/* WaveSurfer Canvas */}
      <WaveformView
        projectId={projectId}
        asset={asset}
        zoomPxPerSec={zoomPxPerSec}
        stereoView={stereoView}
        showBeatGrid={showBeatGrid}
        showOnsets={showOnsets}
        region={region}
        onRegionChange={updateRegion}
      />

      {/* Region selection & Region actions */}
      <div
        data-testid="lab-region-bar"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          background: 'var(--bg-1)',
          border: '1px solid var(--border-subtle)',
          borderRadius: 'var(--radius-md)',
          padding: '8px 12px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12 }}>
          <strong>Region:</strong>
          <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <span>Start (s)</span>
            <input
              type="number"
              className="mono"
              data-testid="lab-region-start-input"
              step={0.01}
              min={0}
              max={asset.durationSec}
              value={region ? Number(region.startSec.toFixed(4)) : 0}
              onChange={(e) => {
                const start = Math.max(0, Math.min(asset.durationSec - 0.01, Number(e.target.value) || 0));
                const end = Math.max(start + 0.05, region?.endSec ?? Math.min(asset.durationSec, start + 1));
                updateRegion({ startSec: start, endSec: end });
              }}
              style={{ width: 82 }}
            />
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <span>End (s)</span>
            <input
              type="number"
              className="mono"
              data-testid="lab-region-end-input"
              step={0.01}
              min={0}
              max={asset.durationSec}
              value={region ? Number(region.endSec.toFixed(4)) : 0}
              onChange={(e) => {
                const end = Math.max(0.01, Math.min(asset.durationSec, Number(e.target.value) || 0));
                const start = Math.min(region?.startSec ?? 0, end - 0.01);
                updateRegion({ startSec: Math.max(0, start), endSec: end });
              }}
              style={{ width: 82 }}
            />
          </label>
          {hasRegion && (
            <button type="button" onClick={() => updateRegion(null)} style={{ fontSize: 11, padding: '3px 8px' }}>
              Clear
            </button>
          )}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          <button
            type="button"
            disabled={!hasRegion}
            data-testid="lab-add-slice-btn"
            onClick={() => {
              if (!region) return;
              addSliceInSamplerAction(asset.id, region.startSec, region.endSec);
              setActionNotice('Added slice to Sampler');
            }}
          >
            Add as slice in Sampler
          </button>
          <button
            type="button"
            disabled={!hasRegion}
            data-testid="lab-crop-asset-btn"
            onClick={() => {
              if (!region) return;
              void cropRegionToNewAsset(asset.id, region.startSec, region.endSec).then((id) => {
                if (id) setActionNotice('Cropped region to new asset');
              });
            }}
          >
            Crop to new asset
          </button>
          <button
            type="button"
            disabled={!hasRegion}
            data-testid="lab-export-region-btn"
            onClick={() => {
              if (!region) return;
              void exportRegionAsWav(asset.id, region.startSec, region.endSec);
            }}
          >
            Export region WAV
          </button>
          <button
            type="button"
            disabled={!hasRegion}
            data-testid="lab-send-daw-btn"
            onClick={() => {
              if (!region) return;
              sendRegionToDawAction(asset.id, region.startSec, region.endSec);
              setActionNotice('Sent region to DAW Track 1');
            }}
          >
            Send region to DAW
          </button>
        </div>
      </div>

      {actionNotice && (
        <div
          data-testid="lab-action-notice"
          style={{ fontSize: 12, color: 'var(--accent-lab)', paddingLeft: 4 }}
        >
          {actionNotice}
        </div>
      )}

      {/* Analysis Panel */}
      <AnalysisPanel asset={asset} />

      {/* Stems Preview Mixer (when this asset has separated stems) */}
      <StemPreviewMixer
        stems={Object.values(assets).filter(
          (a) => a.kind === 'stem' && a.origin?.parentAssetId === asset.id,
        )}
      />

      <SeparateStemsDialog
        open={stemsDialogOpen}
        onOpenChange={setStemsDialogOpen}
        asset={asset}
      />

      <ExtractMidiDialog
        open={midiDialogOpen}
        onOpenChange={setMidiDialogOpen}
        asset={asset}
        region={region}
        onRequestSeparateStems={() => setStemsDialogOpen(true)}
      />
    </div>
  );
}
