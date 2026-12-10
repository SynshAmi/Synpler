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
import {
  LoopIcon,
  PauseIcon,
  PlayIcon,
  SparkleIcon,
  StopIcon,
  UploadIcon,
} from '../../ui/Icons.js';
import { runAssetAnalysis } from '../analysis/run-analysis.js';
import { matchAssetToProjectTempo } from '../daw/tempo-match.js';
import { ExtractMidiDialog } from '../midi/ExtractMidiDialog.js';
import { SeparateStemsDialog } from '../stems/SeparateStemsDialog.js';
import { StemPreviewMixer } from '../stems/StemPreviewMixer.js';
import { AnalysisPanel } from './AnalysisPanel.js';
import { cropRegionToNewAsset, exportRegionAsWav } from './lab-actions.js';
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
    transportEngine.stopLab();
    if (asset && !asset.analysis) {
      void runAssetAnalysis(asset.id);
    }
    return () => {
      transportEngine.stopLab();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asset?.id]);

  if (!asset) {
    return (
      <div
        className="studio-card"
        style={{
          maxWidth: 640,
          margin: '40px auto',
          padding: '36px 28px',
          textAlign: 'center',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 14,
          background: 'radial-gradient(circle at top, rgba(45,212,255,0.08), transparent 60%), var(--bg-3)',
        }}
      >
        <div
          style={{
            width: 52,
            height: 52,
            borderRadius: 14,
            background: 'var(--accent-lab-soft)',
            border: '1px solid rgba(45,212,255,0.35)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--accent-lab)',
          }}
        >
          <UploadIcon size={24} />
        </div>
        <h2 style={{ margin: 0, fontFamily: 'var(--font-display)', fontSize: 22 }}>Audio Lab</h2>
        <p style={{ color: 'var(--text-secondary)', margin: 0, maxWidth: 440, lineHeight: 1.55 }}>
          Import an audio file from the Library sidebar or drop files anywhere in Synpler to inspect waveforms, slice samples, separate stems, or extract MIDI.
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
  const effectiveBpm = asset.overrides?.bpm ?? asset.analysis?.bpm;
  const effectiveKey = asset.overrides?.key ?? asset.analysis?.key;
  const effectiveScale = asset.overrides?.scale ?? asset.analysis?.scale;
  const stems = Object.values(assets).filter(
    (a) => a.kind === 'stem' && a.origin?.parentAssetId === asset.id,
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }} data-testid="lab-asset-card">
      {/* Main Waveform Stage Card */}
      <div className="studio-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {/* Header & Quick Routing */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <span
              style={{
                width: 36,
                height: 36,
                borderRadius: 10,
                background: 'var(--accent-lab-soft)',
                border: '1px solid rgba(45,212,255,0.35)',
                color: 'var(--accent-lab)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontWeight: 800,
                fontSize: 14,
              }}
            >
              ≈
            </span>
            <div>
              <h2 style={{ margin: 0, fontFamily: 'var(--font-display)', fontSize: 18 }}>
                {asset.name}
              </h2>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                {effectiveBpm !== undefined && (
                  <span
                    className="badge-chip mono"
                    style={{
                      background: 'var(--accent-lab-soft)',
                      color: '#7ee7ff',
                      borderColor: 'rgba(45,212,255,0.3)',
                    }}
                  >
                    {effectiveBpm.toFixed(1)} BPM
                  </span>
                )}
                {effectiveKey && (
                  <span
                    className="badge-chip"
                    style={{
                      background: 'var(--accent-sequencer-soft)',
                      color: '#ddb7ff',
                      borderColor: 'rgba(183,109,255,0.3)',
                    }}
                  >
                    {effectiveKey} {effectiveScale ?? ''}
                  </span>
                )}
                {asset.analysis?.status === 'done' &&
                  effectiveBpm === undefined &&
                  !effectiveKey && (
                    <span
                      data-testid="lab-analysis-unavailable-badge"
                      className="badge-chip"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      {asset.analysis.bpmNote || asset.analysis.keyNote || 'No BPM or key detected'}
                    </span>
                  )}
                <span className="lcd-readout" style={{ padding: '2px 8px', fontSize: 12 }} data-testid="lab-time-display">
                  {formatTimeMs(ui.labPositionSec)} / {formatTimeMs(asset.durationSec)}
                </span>
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
            <button
              type="button"
              className={`btn-pill btn-compact ${samplerSourceAssetId === asset.id ? 'btn-primary' : ''}`}
              data-testid="lab-set-sampler-source-btn"
              onClick={() => {
                setSamplerSourceAction(asset.id);
                setActionNotice('Set as Sampler source');
              }}
            >
              {samplerSourceAssetId === asset.id ? 'Sampler Source ✓' : 'Set as Sampler source'}
            </button>
            <button
              type="button"
              className="btn-pill btn-compact"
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

        {/* Transport + Overlay Controls Bar */}
        <div
          className="studio-well"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '8px 12px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <button
              type="button"
              className={`btn-pill btn-compact ${ui.transportPlaying ? 'btn-emerald' : 'btn-cyan'}`}
              data-testid="lab-play-btn"
              onClick={() =>
                ui.transportPlaying ? transportEngine.pauseLab() : void transportEngine.playLab()
              }
              style={{ minWidth: 74 }}
            >
              {ui.transportPlaying ? <PauseIcon size={12} /> : <PlayIcon size={12} />}
              <span>{ui.transportPlaying ? 'Pause' : 'Play'}</span>
            </button>
            <button
              type="button"
              className="btn-pill btn-compact"
              data-testid="lab-stop-btn"
              onClick={() => transportEngine.stopLab()}
            >
              <StopIcon size={10} />
              <span>Stop</span>
            </button>
            <button
              type="button"
              className={`btn-pill btn-compact ${ui.labLoopSelection ? 'btn-cyan' : ''}`}
              data-testid="lab-loop-btn"
              onClick={toggleLoopSelection}
            >
              <LoopIcon size={12} />
              <span>Loop selection</span>
            </button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-secondary)' }}>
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
              className="btn-pill btn-compact"
              data-testid="lab-zoom-fit-btn"
              onClick={() => setZoomPxPerSec(0)}
              style={{ fontSize: 11, padding: '3px 9px' }}
            >
              Fit
            </button>
            <button
              type="button"
              className="btn-pill btn-compact"
              data-testid="lab-zoom-sample-btn"
              onClick={() => setZoomPxPerSec(maxSampleZoomPxPerSec)}
              style={{ fontSize: 11, padding: '3px 9px' }}
              title={`Zoom to ~1 px = 32 samples (${maxSampleZoomPxPerSec} px/s)`}
            >
              1px = 32 smpl
            </button>

            {asset.channels === 2 && (
              <button
                type="button"
                className={`btn-pill btn-compact ${stereoView ? 'btn-cyan' : ''}`}
                data-testid="lab-stereo-toggle-btn"
                onClick={() => setStereoView((v) => !v)}
                style={{ fontSize: 11, padding: '3px 9px' }}
              >
                {stereoView ? 'View: Stereo' : 'View: Summed'}
              </button>
            )}

            <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
              <input
                type="checkbox"
                checked={showBeatGrid}
                onChange={(e) => setShowBeatGrid(e.target.checked)}
              />
              <span>Beat grid</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
              <input
                type="checkbox"
                checked={showOnsets}
                onChange={(e) => setShowOnsets(e.target.checked)}
              />
              <span>Onsets</span>
            </label>
          </div>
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

        {/* Region selection & Creative Region Actions */}
        <div
          data-testid="lab-region-bar"
          className="studio-well"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '10px 12px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12 }}>
            <strong style={{ color: 'var(--text-secondary)' }}>Region</strong>
            <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <span style={{ color: 'var(--text-muted)' }}>Start (s)</span>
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
            <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <span style={{ color: 'var(--text-muted)' }}>End (s)</span>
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
              <button
                type="button"
                className="btn-pill btn-compact"
                onClick={() => updateRegion(null)}
                style={{ fontSize: 11, padding: '3px 9px' }}
              >
                Clear
              </button>
            )}
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            <button
              type="button"
              className="btn-pill btn-compact"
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
              className="btn-pill btn-compact"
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
              className="btn-pill btn-compact btn-cyan"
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
              className="btn-pill btn-compact btn-primary"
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
            className="badge-chip"
            style={{
              alignSelf: 'flex-start',
              padding: '5px 12px',
              background: 'var(--accent-lab-soft)',
              borderColor: 'rgba(45,212,255,0.4)',
              color: '#7ee7ff',
            }}
          >
            {actionNotice}
          </div>
        )}
      </div>

      {/* Stitch-inspired AI Tools Split Cards: Separate Stems & Extract MIDI */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 14 }}>
        <div
          className="studio-card"
          style={{
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            gap: 12,
            background: 'linear-gradient(135deg, rgba(183,109,255,0.08) 0%, var(--bg-3) 55%)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
            <span
              style={{
                width: 38,
                height: 38,
                borderRadius: 10,
                background: 'var(--accent-sequencer-soft)',
                border: '1px solid rgba(183,109,255,0.35)',
                color: '#ddb7ff',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <SparkleIcon size={18} />
            </span>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <strong style={{ fontFamily: 'var(--font-display)', fontSize: 15 }}>Separate Stems</strong>
                <span
                  className="badge-chip"
                  style={{
                    fontSize: 10,
                    background: 'var(--accent-sequencer-soft)',
                    color: '#ddb7ff',
                    borderColor: 'rgba(183,109,255,0.35)',
                  }}
                >
                  Demucs AI
                </span>
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
                Split Vocals, Drums, Bass, and Instruments into independent remixable stems.
              </div>
            </div>
          </div>
          <button
            type="button"
            className="btn-pill btn-violet"
            data-testid="lab-separate-stems-btn"
            onClick={() => setStemsDialogOpen(true)}
            style={{ width: '100%' }}
          >
            <SparkleIcon size={14} />
            <span>Separate stems</span>
          </button>
        </div>

        <div
          className="studio-card"
          style={{
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            gap: 12,
            background: 'linear-gradient(135deg, rgba(45,212,255,0.08) 0%, var(--bg-3) 55%)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
            <span
              style={{
                width: 38,
                height: 38,
                borderRadius: 10,
                background: 'var(--accent-lab-soft)',
                border: '1px solid rgba(45,212,255,0.35)',
                color: 'var(--accent-lab)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
                fontWeight: 700,
              }}
            >
              ♪
            </span>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <strong style={{ fontFamily: 'var(--font-display)', fontSize: 15 }}>Extract MIDI</strong>
                <span
                  className="badge-chip"
                  style={{
                    fontSize: 10,
                    background: 'var(--accent-lab-soft)',
                    color: '#7ee7ff',
                    borderColor: 'rgba(45,212,255,0.35)',
                  }}
                >
                  Basic Pitch
                </span>
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
                Transcribe melodies and chord progressions directly into editable Piano Roll MIDI clips.
              </div>
            </div>
          </div>
          <button
            type="button"
            className="btn-pill btn-cyan"
            data-testid="lab-extract-midi-btn"
            onClick={() => setMidiDialogOpen(true)}
            style={{ width: '100%' }}
          >
            <span>Extract MIDI</span>
          </button>
        </div>
      </div>

      {/* Stems Preview Mixer right above Analysis when stems exist */}
      <StemPreviewMixer stems={stems} />

      {/* Analysis Panel */}
      <AnalysisPanel asset={asset} />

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
