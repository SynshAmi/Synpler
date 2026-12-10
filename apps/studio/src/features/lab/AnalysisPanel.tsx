import { useRef, useState } from 'react';
import { CHROMATIC_KEYS, toCamelotCode } from '../../audio/dsp/analysis.js';
import { formatDuration } from '../../audio/dsp/time.js';
import { clearAssetOverrideAction } from '../../state/actions/lab.js';
import { setAssetOverridesAction } from '../../state/actions/project.js';
import { MAX_BPM, MIN_BPM, type Asset } from '../../state/schema.js';
import { runAssetAnalysis } from '../analysis/run-analysis.js';

interface AnalysisPanelProps {
  asset: Asset;
}

function getFormatLabel(asset: Asset): string {
  const dot = asset.file.name.lastIndexOf('.');
  if (dot >= 0 && dot < asset.file.name.length - 1) {
    return asset.file.name.slice(dot + 1).toUpperCase();
  }
  return asset.file.mime || 'AUDIO';
}

export function AnalysisPanel({ asset }: AnalysisPanelProps) {
  const a = asset.analysis;
  const ov = asset.overrides;

  const [bpmDraft, setBpmDraft] = useState<string | null>(null);
  const tapTimesRef = useRef<number[]>([]);

  const effectiveBpm = ov?.bpm ?? a?.bpm;
  const bpmIsOverride = ov?.bpm !== undefined;
  const bpmIsLow = !bpmIsOverride && a?.bpmConfidenceLevel === 'low';

  const effectiveKey = ov?.key ?? a?.key;
  const effectiveScale = ov?.scale ?? a?.scale ?? 'major';
  const keyIsOverride = ov?.key !== undefined || ov?.scale !== undefined;
  const camelot =
    effectiveKey && effectiveScale ? toCamelotCode(effectiveKey, effectiveScale) : undefined;

  const commitBpm = (val: number) => {
    if (!Number.isFinite(val)) return;
    const clamped = Math.round(Math.max(MIN_BPM, Math.min(MAX_BPM, val)) * 10) / 10;
    setAssetOverridesAction(asset.id, { bpm: clamped });
  };

  const handleTapTempo = () => {
    const now = performance.now();
    const recent = tapTimesRef.current.filter((t) => now - t < 2500);
    recent.push(now);
    tapTimesRef.current = recent.slice(-6);
    if (recent.length >= 2) {
      let sum = 0;
      for (let i = 1; i < recent.length; i++) sum += recent[i]! - recent[i - 1]!;
      const avgMs = sum / (recent.length - 1);
      commitBpm(60000 / avgMs);
    }
  };

  return (
    <div
      data-testid="lab-analysis-panel"
      className="studio-card"
      style={{
        padding: 16,
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))',
        gap: 16,
      }}
    >
      {/* File metadata + levels */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong style={{ fontSize: 12, textTransform: 'uppercase', color: 'var(--text-secondary)' }}>
            File &amp; Levels
          </strong>
          <button
            type="button"
            data-testid="rerun-analysis-btn"
            onClick={() => void runAssetAnalysis(asset.id, true)}
            style={{ fontSize: 11, padding: '2px 8px' }}
          >
            Re-run analysis
          </button>
        </div>

        <div className="mono" style={{ fontSize: 12, color: 'var(--text-primary)' }}>
          {formatDuration(asset.durationSec)} ({asset.durationSec.toFixed(2)}s) · {asset.sampleRate} Hz ·{' '}
          {asset.channels === 2 ? 'Stereo' : 'Mono'}
        </div>
        <div className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
          {(asset.file.bytes / 1024).toFixed(1)} KB · {getFormatLabel(asset)}
        </div>
        <div className="mono" style={{ fontSize: 12, marginTop: 4 }} data-testid="analysis-levels">
          Peak: {a?.peakDb !== undefined ? `${a.peakDb.toFixed(2)} dBFS` : '—'} · Loudness:{' '}
          {a?.loudnessLufs !== undefined ? `${a.loudnessLufs.toFixed(2)} LUFS` : '—'}
        </div>
        {a?.status === 'failed' && (
          <div style={{ color: 'var(--status-err)', fontSize: 12 }}>
            Analysis error: {a.error ?? 'Unknown error'}
          </div>
        )}
      </div>

      {/* Estimated BPM + override */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <strong style={{ fontSize: 12, textTransform: 'uppercase', color: 'var(--text-secondary)' }}>
            BPM
          </strong>
          <span
            data-testid="analysis-bpm-badge"
            style={{
              fontSize: 11,
              padding: '1px 6px',
              borderRadius: 'var(--radius-sm)',
              background: bpmIsOverride ? 'rgba(72, 201, 176, 0.16)' : 'var(--bg-2)',
              color: bpmIsOverride ? 'var(--accent-lab)' : 'var(--text-secondary)',
            }}
          >
            {bpmIsOverride
              ? 'set by you'
              : effectiveBpm !== undefined
                ? `estimated · ${a?.bpmConfidenceLevel ?? 'pending'}${bpmIsLow ? ' confidence (low confidence)' : ' confidence'}`
                : a
                  ? 'unavailable'
                  : 'analyzing'}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span className="mono" style={{ fontSize: 18, fontWeight: 600 }} data-testid="analysis-bpm-value">
            {effectiveBpm !== undefined
              ? `${bpmIsLow ? '~' : ''}${effectiveBpm.toFixed(1)}`
              : a
                ? '—'
                : 'Analyzing…'}
          </span>

            {effectiveBpm !== undefined && (
              <>
                <button
                  type="button"
                  data-testid="analysis-bpm-half"
                  onClick={() => commitBpm(effectiveBpm * 0.5)}
                  style={{ fontSize: 11, padding: '2px 7px' }}
                  title="Set override to ×0.5 tempo"
                >
                  ×0.5
                </button>
                <button
                  type="button"
                  data-testid="analysis-bpm-double"
                  onClick={() => commitBpm(effectiveBpm * 2)}
                  style={{ fontSize: 11, padding: '2px 7px' }}
                  title="Set override to ×2 tempo"
                >
                  ×2
                </button>
              </>
            )}
          </div>
        {effectiveBpm === undefined && a?.bpmNote && (
          <div data-testid="analysis-bpm-note" style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
            {a.bpmNote}
          </div>
        )}

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <input
            type="number"
            className="mono"
            aria-label="Override BPM"
            data-testid="analysis-bpm-override-input"
            step={0.1}
            min={MIN_BPM}
            max={MAX_BPM}
            placeholder="Override BPM"
            value={bpmDraft ?? (effectiveBpm !== undefined ? effectiveBpm.toFixed(1) : '')}
            onFocus={() => setBpmDraft(effectiveBpm !== undefined ? effectiveBpm.toFixed(1) : '')}
            onChange={(e) => setBpmDraft(e.target.value)}
            onBlur={() => {
              if (bpmDraft !== null) {
                const parsed = Number(bpmDraft);
                if (Number.isFinite(parsed) && parsed > 0) commitBpm(parsed);
                setBpmDraft(null);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && bpmDraft !== null) {
                const parsed = Number(bpmDraft);
                if (Number.isFinite(parsed) && parsed > 0) commitBpm(parsed);
                setBpmDraft(null);
                (e.target as HTMLInputElement).blur();
              }
            }}
            style={{ width: 92 }}
          />
          <button
            type="button"
            data-testid="analysis-tap-tempo-btn"
            onClick={handleTapTempo}
            style={{ fontSize: 11, padding: '4px 8px' }}
          >
            Tap tempo
          </button>
          {bpmIsOverride && (
            <button
              type="button"
              data-testid="analysis-bpm-reset-btn"
              onClick={() => clearAssetOverrideAction(asset.id, 'bpm')}
              style={{ fontSize: 11, padding: '4px 8px' }}
            >
              Reset
            </button>
          )}
        </div>
      </div>

      {/* Estimated Key + Camelot + override */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <strong style={{ fontSize: 12, textTransform: 'uppercase', color: 'var(--text-secondary)' }}>
            Key
          </strong>
          <span
            data-testid="analysis-key-badge"
            style={{
              fontSize: 11,
              padding: '1px 6px',
              borderRadius: 'var(--radius-sm)',
              background: keyIsOverride ? 'rgba(72, 201, 176, 0.16)' : 'var(--bg-2)',
              color: keyIsOverride ? 'var(--accent-lab)' : 'var(--text-secondary)',
            }}
          >
            {keyIsOverride ? 'set by you' : effectiveKey ? 'estimate' : a ? 'unavailable' : 'analyzing'}
          </span>
          {camelot && (
            <span
              className="mono"
              data-testid="analysis-camelot"
              style={{
                fontSize: 11,
                padding: '1px 6px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--bg-2)',
                color: 'var(--accent-lab)',
              }}
            >
              {camelot}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
          <span className="mono" style={{ fontSize: 16, fontWeight: 600 }} data-testid="analysis-key-value">
            {effectiveKey ? `${effectiveKey} ${effectiveScale}` : a ? '—' : 'Analyzing…'}
          </span>
          {!keyIsOverride && effectiveKey && a?.keyStrength !== undefined && (
            <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
              strength {a.keyStrength.toFixed(2)}
            </span>
          )}
        </div>
        {!effectiveKey && a?.keyNote && (
          <div data-testid="analysis-key-note" style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
            {a.keyNote}
          </div>
        )}

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <select
            aria-label="Override Key"
            data-testid="analysis-key-select"
            value={effectiveKey ?? 'C'}
            onChange={(e) =>
              setAssetOverridesAction(asset.id, {
                key: e.target.value,
                scale: effectiveScale,
              })
            }
          >
            {CHROMATIC_KEYS.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
          <select
            aria-label="Override Scale"
            data-testid="analysis-scale-select"
            value={effectiveScale}
            onChange={(e) =>
              setAssetOverridesAction(asset.id, {
                key: effectiveKey ?? 'C',
                scale: e.target.value as 'major' | 'minor',
              })
            }
          >
            <option value="major">major</option>
            <option value="minor">minor</option>
          </select>
          {keyIsOverride && (
            <button
              type="button"
              data-testid="analysis-key-reset-btn"
              onClick={() => clearAssetOverrideAction(asset.id, 'key')}
              style={{ fontSize: 11, padding: '4px 8px' }}
            >
              Reset
            </button>
          )}
        </div>

        <div className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }} data-testid="analysis-markers-summary">
          Beats: {a?.beatsSec?.length ?? 0}
          {a?.firstDownbeatSec !== undefined ? ` (downbeat ${a.firstDownbeatSec.toFixed(2)}s)` : ''} ·
          Onsets: {a?.onsetsSec?.length ?? 0}
        </div>
      </div>
    </div>
  );
}
