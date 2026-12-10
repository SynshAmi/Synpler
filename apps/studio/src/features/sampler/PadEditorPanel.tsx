import { useEffect, useState } from 'react';
import { onVariantRenderStatusChange } from '../../audio/engine/variants.js';
import {
  clearPadAction,
  setPadRandomSourceAction,
  updatePadAction,
} from '../../state/actions/sampler.js';
import type { PadId } from '../../state/schema.js';
import { useStudioStore } from '../../state/store.js';
import {
  exportPadWav,
  getPadVariantRegionKey,
  performPadDown,
  performPadUp,
  schedulePadVariantRender,
} from './sampler-actions.js';

interface PadEditorPanelProps {
  padId: PadId;
}

export function PadEditorPanel({ padId }: PadEditorPanelProps) {
  const beginTransaction = useStudioStore((s) => s.beginTransaction);
  const commitTransaction = useStudioStore((s) => s.commitTransaction);
  const pad = useStudioStore((s) => s.project.sampler.pads[padId]);
  const assets = useStudioStore((s) => s.project.assets);
  const assetList = Object.values(assets);
  const [rendering, setRendering] = useState(false);

  const regionKey = getPadVariantRegionKey(padId);

  useEffect(() => {
    setRendering(false);
    return onVariantRenderStatusChange((rk, isBusy) => {
      if (rk === regionKey) setRendering(isBusy);
    });
  }, [regionKey]);

  if (!pad) return null;

  const classicSpeed = Math.pow(2, (pad.semitones + pad.cents / 100) / 12);

  return (
    <div
      data-testid="sampler-pad-editor"
      className="studio-card"
      style={{
        padding: 16,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span
            className="badge-chip mono"
            style={{
              padding: '4px 10px',
              background: 'var(--accent-primary-soft)',
              borderColor: 'rgba(255,86,52,0.45)',
              color: '#ffb4a4',
              fontSize: 12,
            }}
          >
            PAD {pad.id}
          </span>
          <input
            type="text"
            aria-label="Pad Name"
            data-testid="pad-name-input"
            value={pad.name ?? ''}
            placeholder="Pad name..."
            onChange={(e) => updatePadAction(padId, { name: e.target.value }, 'Rename pad')}
            style={{ width: 150 }}
          />
          {rendering && (
            <span data-testid="pad-variant-spinner" style={{ fontSize: 11, color: 'var(--status-warn)' }}>
              Rendering stretch…
            </span>
          )}
        </div>

        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            className="btn-pill btn-compact btn-primary"
            data-testid="pad-audition-btn"
            onPointerDown={() => void performPadDown(padId)}
            onPointerUp={() => performPadUp(padId)}
            onPointerCancel={() => performPadUp(padId)}
          >
            Audition
          </button>
          <button
            type="button"
            className="btn-pill btn-compact"
            data-testid="pad-export-wav-btn"
            disabled={!pad.region && !pad.random}
            onClick={() => void exportPadWav(padId)}
          >
            Export WAV
          </button>
          <button type="button" className="btn-pill btn-compact btn-danger" onClick={() => clearPadAction(padId)}>
            Clear
          </button>
        </div>
      </div>

      {/* Playback & Trim */}
      <div
        style={{
          background: 'var(--bg-2)',
          border: '1px solid var(--border-subtle)',
          borderRadius: 'var(--radius-md)',
          padding: 12,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
          Playback &amp; Trim
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 8, fontSize: 12 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <span style={{ color: 'var(--text-secondary)' }}>Source</span>
            <select
              data-testid="pad-random-select"
              value={pad.random?.assetId ?? ''}
              onChange={(e) => setPadRandomSourceAction(padId, e.target.value || undefined)}
            >
              <option value="">Fixed Region</option>
              {assetList.map((a) => (
                <option key={a.id} value={a.id}>
                  Random slice: {a.name}
                </option>
              ))}
            </select>
          </label>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <span style={{ color: 'var(--text-secondary)' }}>Trigger mode</span>
            <select
              data-testid="pad-mode-select"
              value={pad.mode}
              onChange={(e) =>
                updatePadAction(padId, { mode: e.target.value as 'oneshot' | 'gate' | 'loop' })
              }
            >
              <option value="oneshot">One-shot</option>
              <option value="gate">Gate</option>
              <option value="loop">Loop</option>
            </select>
          </label>

          {pad.region && (
            <>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                <span style={{ color: 'var(--text-secondary)' }}>Start (s)</span>
                <input
                  type="number"
                  className="mono"
                  step={0.01}
                  min={0}
                  value={Number(pad.region.startSec.toFixed(4))}
                  onChange={(e) => {
                    const s = Math.max(0, Number(e.target.value) || 0);
                    if (pad.region && s < pad.region.endSec) {
                      updatePadAction(padId, { region: { ...pad.region, startSec: s } });
                      schedulePadVariantRender(padId);
                    }
                  }}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                <span style={{ color: 'var(--text-secondary)' }}>End (s)</span>
                <input
                  type="number"
                  className="mono"
                  step={0.01}
                  min={0.01}
                  value={Number(pad.region.endSec.toFixed(4))}
                  onChange={(e) => {
                    const en = Math.max(0.01, Number(e.target.value) || 0.01);
                    if (pad.region && en > pad.region.startSec) {
                      updatePadAction(padId, { region: { ...pad.region, endSec: en } });
                      schedulePadVariantRender(padId);
                    }
                  }}
                />
              </label>
            </>
          )}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 8, fontSize: 12, alignItems: 'center' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <span className="mono" style={{ color: 'var(--text-secondary)' }}>Gain ({pad.gainDb.toFixed(1)} dB)</span>
            <input
              type="range"
              min={-60}
              max={6}
              step={0.5}
              value={pad.gainDb}
              onPointerDown={() => beginTransaction('Adjust pad gain')}
              onPointerUp={() => commitTransaction()}
              onPointerCancel={() => commitTransaction()}
              onChange={(e) => updatePadAction(padId, { gainDb: Number(e.target.value) })}
            />
          </label>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <span className="mono" style={{ color: 'var(--text-secondary)' }}>Pan ({pad.pan.toFixed(2)})</span>
            <input
              type="range"
              min={-1}
              max={1}
              step={0.05}
              value={pad.pan}
              onPointerDown={() => beginTransaction('Adjust pad pan')}
              onPointerUp={() => commitTransaction()}
              onPointerCancel={() => commitTransaction()}
              onChange={(e) => updatePadAction(padId, { pan: Number(e.target.value) })}
            />
          </label>

          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginTop: 14 }}>
            <input
              type="checkbox"
              data-testid="pad-reverse-checkbox"
              checked={pad.reverse}
              onChange={(e) => {
                updatePadAction(padId, { reverse: e.target.checked });
                schedulePadVariantRender(padId);
              }}
            />
            <span>Reverse</span>
          </label>
        </div>
      </div>

      {/* Sound Shaping: Envelope, Pitch & Choke */}
      <details
        open
        style={{
          background: 'var(--bg-2)',
          border: '1px solid var(--border-subtle)',
          borderRadius: 'var(--radius-md)',
          padding: '8px 12px',
        }}
      >
        <summary
          style={{
            cursor: 'pointer',
            fontSize: 11.5,
            fontWeight: 600,
            color: 'var(--text-secondary)',
            userSelect: 'none',
          }}
        >
          Envelope, Pitch &amp; Choke
        </summary>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 10 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 8, fontSize: 12 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <span className="mono" style={{ color: 'var(--text-secondary)' }}>Attack ({pad.attackMs} ms)</span>
              <input
                type="number"
                className="mono"
                min={0}
                max={500}
                value={pad.attackMs}
                onChange={(e) =>
                  updatePadAction(padId, {
                    attackMs: Math.max(0, Math.min(500, Number(e.target.value) || 0)),
                  })
                }
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <span className="mono" style={{ color: 'var(--text-secondary)' }}>Release ({pad.releaseMs} ms)</span>
              <input
                type="number"
                className="mono"
                min={0}
                max={2000}
                value={pad.releaseMs}
                onChange={(e) =>
                  updatePadAction(padId, {
                    releaseMs: Math.max(0, Math.min(2000, Number(e.target.value) || 0)),
                  })
                }
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <span style={{ color: 'var(--text-secondary)' }}>Choke group</span>
              <input
                type="number"
                className="mono"
                data-testid="pad-choke-input"
                min={0}
                max={8}
                value={pad.chokeGroup}
                onChange={(e) =>
                  updatePadAction(padId, {
                    chokeGroup: Math.max(0, Math.min(8, Number(e.target.value) || 0)),
                  })
                }
              />
            </label>

            <label
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginTop: 18 }}
              title="When global mode is Polyphonic, allow rapid hits on this same pad to overlap"
            >
              <input
                type="checkbox"
                data-testid="pad-poly-checkbox"
                checked={pad.poly}
                onChange={(e) => updatePadAction(padId, { poly: e.target.checked })}
              />
              <span>Pad overlap</span>
            </label>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 8, fontSize: 12 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <span
                style={{ color: 'var(--text-secondary)' }}
                title="Independent mode uses Signalsmith Stretch; extreme values may introduce artefacts"
              >
                Pitch mode
              </span>
              <select
                data-testid="pad-pitch-mode-select"
                value={pad.pitchMode}
                onChange={(e) => {
                  const pm = e.target.value as 'classic' | 'independent';
                  updatePadAction(padId, { pitchMode: pm });
                  if (pm === 'independent') schedulePadVariantRender(padId);
                }}
              >
                <option value="classic">Classic (speed linked)</option>
                <option value="independent">Independent (time-stretch)</option>
              </select>
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <span className="mono" style={{ color: 'var(--text-secondary)' }}>Semitones ({pad.semitones})</span>
              <input
                type="number"
                className="mono"
                data-testid="pad-semitones-input"
                min={-24}
                max={24}
                value={pad.semitones}
                onChange={(e) => {
                  const st = Math.max(-24, Math.min(24, Math.round(Number(e.target.value) || 0)));
                  updatePadAction(padId, { semitones: st });
                  if (pad.pitchMode === 'independent') schedulePadVariantRender(padId);
                }}
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <span className="mono" style={{ color: 'var(--text-secondary)' }}>Cents ({pad.cents})</span>
              <input
                type="number"
                className="mono"
                min={-50}
                max={50}
                value={pad.cents}
                onChange={(e) => {
                  const c = Math.max(-50, Math.min(50, Math.round(Number(e.target.value) || 0)));
                  updatePadAction(padId, { cents: c });
                  if (pad.pitchMode === 'independent') schedulePadVariantRender(padId);
                }}
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <span className="mono" style={{ color: 'var(--text-secondary)' }}>
                Speed ({(pad.pitchMode === 'classic' ? classicSpeed : pad.speed).toFixed(2)}×)
              </span>
              <input
                type="number"
                className="mono"
                data-testid="pad-speed-input"
                disabled={pad.pitchMode === 'classic'}
                step={0.05}
                min={0.25}
                max={4}
                value={
                  pad.pitchMode === 'classic'
                    ? Number(classicSpeed.toFixed(2))
                    : pad.speed
                }
                onChange={(e) => {
                  const sp = Math.max(0.25, Math.min(4, Number(e.target.value) || 1));
                  updatePadAction(padId, { speed: sp });
                  schedulePadVariantRender(padId);
                }}
              />
            </label>
          </div>
        </div>
      </details>
    </div>
  );
}
