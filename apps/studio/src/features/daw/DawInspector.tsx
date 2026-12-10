import { useEffect, useState } from 'react';
import { FX_PRESETS } from '../../audio/dsp/daw-helpers.js';
import { transportEngine } from '../../audio/engine/transport.js';
import {
  applyTrackFxPresetAction,
  duplicateClipsAction,
  splitClipAtBeatAction,
  updateClipSettingsAction,
  updateTrackFxAction,
} from '../../state/actions/daw.js';
import { setMasterGainAction } from '../../state/actions/project.js';
import { useStudioStore } from '../../state/store.js';
import { matchAssetToProjectTempo } from './tempo-match.js';

export function DawInspector() {
  const project = useStudioStore((s) => s.project);
  const ui = useStudioStore((s) => s.ui);
  const beginTransaction = useStudioStore((s) => s.beginTransaction);
  const commitTransaction = useStudioStore((s) => s.commitTransaction);

  const selectedTrackId = ui.selectedTrackId ?? project.daw.trackOrder[0];
  const track = selectedTrackId ? project.daw.tracks[selectedTrackId] : undefined;
  const selectedClipId = ui.selectedClipIds[0];
  const clip = selectedClipId ? project.daw.clips[selectedClipId] : undefined;

  const [tempoNotice, setTempoNotice] = useState<string | null>(null);
  const [masterPeakDb, setMasterPeakDb] = useState(-120);
  const [clipped, setClipped] = useState(false);

  useEffect(() => {
    let raf = 0;
    const buf = new Float32Array(512);
    const poll = () => {
      const analyser = transportEngine.getActiveMasterAnalyser();
      if (analyser && ui.transportPlaying) {
        analyser.getFloatTimeDomainData(buf);
        let peak = 0;
        for (let i = 0; i < buf.length; i++) {
          const a = Math.abs(buf[i]!);
          if (a > peak) peak = a;
        }
        const db = peak <= 1e-6 ? -120 : 20 * Math.log10(peak);
        setMasterPeakDb(db);
        if (db >= -0.35) setClipped(true);
      } else {
        setMasterPeakDb(-120);
      }
      raf = requestAnimationFrame(poll);
    };
    raf = requestAnimationFrame(poll);
    return () => cancelAnimationFrame(raf);
  }, [ui.transportPlaying]);

  const meterPct = Math.max(0, Math.min(100, ((masterPeakDb + 60) / 60) * 100));

  return (
    <div
      data-testid="daw-inspector"
      className="mix-inspector-grid"
    >
      {/* Selected Clip Controls */}
      <div
        className="studio-card"
        style={{
          padding: 12,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          fontSize: 12,
        }}
      >
        <strong style={{ color: 'var(--text-primary)', fontSize: 13 }}>Clip Settings</strong>
        {clip ? (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>{project.assets[clip.assetId]?.name ?? 'Clip'}</span>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  data-testid="daw-clip-split-btn"
                  onClick={() => splitClipAtBeatAction(clip.id, ui.transportBeat)}
                  style={{ fontSize: 11, padding: '2px 7px' }}
                >
                  Split @ Playhead
                </button>
                <button
                  type="button"
                  data-testid="daw-clip-dup-btn"
                  onClick={() => duplicateClipsAction([clip.id])}
                  style={{ fontSize: 11, padding: '2px 7px' }}
                >
                  Duplicate
                </button>
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span>Gain ({clip.gainDb.toFixed(1)} dB)</span>
                <input
                  type="range"
                  data-testid="daw-clip-gain-slider"
                  min={-36}
                  max={12}
                  step={0.5}
                  value={clip.gainDb}
                  onPointerDown={() => beginTransaction('Adjust clip gain')}
                  onPointerUp={() => commitTransaction()}
                  onPointerCancel={() => commitTransaction()}
                  onChange={(e) =>
                    updateClipSettingsAction(clip.id, { gainDb: Number(e.target.value) })
                  }
                />
              </label>

              <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 14 }}>
                <input
                  type="checkbox"
                  data-testid="daw-clip-loop-checkbox"
                  checked={clip.loop}
                  onChange={(e) => updateClipSettingsAction(clip.id, { loop: e.target.checked })}
                />
                <span>Loop clip</span>
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span>Fade in (ms)</span>
                <input
                  type="number"
                  min={5}
                  max={5000}
                  value={Math.round(clip.fadeInSec * 1000)}
                  onChange={(e) =>
                    updateClipSettingsAction(clip.id, {
                      fadeInSec: Math.max(0.005, (Number(e.target.value) || 5) / 1000),
                    })
                  }
                />
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span>Fade out (ms)</span>
                <input
                  type="number"
                  min={5}
                  max={5000}
                  value={Math.round(clip.fadeOutSec * 1000)}
                  onChange={(e) =>
                    updateClipSettingsAction(clip.id, {
                      fadeOutSec: Math.max(0.005, (Number(e.target.value) || 5) / 1000),
                    })
                  }
                />
              </label>

              {clip.loop && (
                <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span>Loop length (beats)</span>
                  <input
                    type="number"
                    data-testid="daw-clip-loop-beats-input"
                    min={0.25}
                    step={0.5}
                    value={clip.loopLengthBeats ?? 4}
                    onChange={(e) =>
                      updateClipSettingsAction(clip.id, {
                        loopLengthBeats: Math.max(0.25, Number(e.target.value) || 4),
                      })
                    }
                  />
                </label>
              )}

              <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 14 }}>
                <input
                  type="checkbox"
                  data-testid="daw-clip-reverse-checkbox"
                  checked={clip.reverse}
                  onChange={(e) => updateClipSettingsAction(clip.id, { reverse: e.target.checked })}
                />
                <span>Reverse</span>
              </label>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button
                type="button"
                data-testid="daw-clip-tempo-match-btn"
                onClick={() => {
                  setTempoNotice(null);
                  void matchAssetToProjectTempo(clip.assetId, { clipId: clip.id }).then((res) => {
                    if (res.error) setTempoNotice(res.error);
                    else if (res.warning) setTempoNotice(res.warning);
                    else setTempoNotice('Clip matched to project tempo');
                  });
                }}
              >
                Match to project tempo ({project.bpm} BPM)
              </button>
            </div>
            {tempoNotice && <div style={{ color: 'var(--status-warn)' }}>{tempoNotice}</div>}
          </>
        ) : (
          <div style={{ color: 'var(--text-muted)' }}>Click a clip on the timeline to edit it.</div>
        )}
      </div>

      {/* Track FX Chain */}
      <div
        data-testid="daw-fx-panel"
        className="studio-card"
        style={{
          padding: 12,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          fontSize: 12,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <strong style={{ color: 'var(--text-primary)', fontSize: 13 }}>
            FX Chain {track ? `· ${track.name}` : ''}
          </strong>
          {track && (
            <select
              aria-label="FX Preset"
              data-testid="daw-fx-preset-select"
              defaultValue=""
              onChange={(e) => {
                if (e.target.value) applyTrackFxPresetAction(track.id, e.target.value);
                e.target.value = '';
              }}
              style={{ padding: '4px 8px', fontSize: 11.5 }}
            >
              <option value="">Apply preset…</option>
              {FX_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
        </div>

        {track ? (
          <div className="fx-chain-grid">
            {/* Filter */}
            <div style={{ background: 'var(--bg-2)', padding: 8, borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-subtle)' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                <input
                  type="checkbox"
                  data-testid="fx-filter-toggle"
                  checked={track.fx.filter.enabled}
                  onChange={(e) =>
                    updateTrackFxAction(track.id, (fx) => {
                      fx.filter.enabled = e.target.checked;
                    })
                  }
                />
                <span>Filter</span>
              </label>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 6 }}>
                <select
                  value={track.fx.filter.type}
                  onChange={(e) =>
                    updateTrackFxAction(track.id, (fx) => {
                      fx.filter.type = e.target.value as 'lowpass' | 'highpass' | 'bandpass';
                    })
                  }
                  style={{ padding: '4px 6px', fontSize: 11.5 }}
                >
                  <option value="lowpass">Low-pass</option>
                  <option value="highpass">High-pass</option>
                  <option value="bandpass">Band-pass</option>
                </select>
                <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
                  <span style={{ color: 'var(--text-secondary)', fontSize: 11 }}>Cutoff</span>
                  <input
                    type="number"
                    className="mono"
                    min={20}
                    max={20000}
                    value={Math.round(track.fx.filter.freq)}
                    onChange={(e) =>
                      updateTrackFxAction(track.id, (fx) => {
                        fx.filter.freq = Math.max(20, Math.min(20000, Number(e.target.value) || 500));
                      })
                    }
                    style={{ width: 64, padding: '3px 6px', fontSize: 11 }}
                  />
                </label>
                <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
                  <span style={{ color: 'var(--text-secondary)', fontSize: 11 }}>Q</span>
                  <input
                    type="number"
                    className="mono"
                    step={0.1}
                    min={0.1}
                    max={20}
                    value={track.fx.filter.q}
                    onChange={(e) =>
                      updateTrackFxAction(track.id, (fx) => {
                        fx.filter.q = Math.max(0.1, Math.min(20, Number(e.target.value) || 1));
                      })
                    }
                    style={{ width: 64, padding: '3px 6px', fontSize: 11 }}
                  />
                </label>
              </div>
            </div>

            {/* EQ */}
            <div style={{ background: 'var(--bg-2)', padding: 8, borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-subtle)' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                <input
                  type="checkbox"
                  data-testid="fx-eq-toggle"
                  checked={track.fx.eq.enabled}
                  onChange={(e) =>
                    updateTrackFxAction(track.id, (fx) => {
                      fx.eq.enabled = e.target.checked;
                    })
                  }
                />
                <span>3-Band EQ</span>
              </label>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 6 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Low ({track.fx.eq.lowDb} dB)</span>
                  <input
                    type="range"
                    min={-12}
                    max={12}
                    step={0.5}
                    value={track.fx.eq.lowDb}
                    onPointerDown={() => beginTransaction('Adjust EQ low')}
                    onPointerUp={() => commitTransaction()}
                    onPointerCancel={() => commitTransaction()}
                    onChange={(e) =>
                      updateTrackFxAction(track.id, (fx) => {
                        fx.eq.lowDb = Number(e.target.value);
                      })
                    }
                    style={{ width: '100%' }}
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Mid ({track.fx.eq.midDb} dB)</span>
                  <input
                    type="range"
                    min={-12}
                    max={12}
                    step={0.5}
                    value={track.fx.eq.midDb}
                    onPointerDown={() => beginTransaction('Adjust EQ mid')}
                    onPointerUp={() => commitTransaction()}
                    onPointerCancel={() => commitTransaction()}
                    onChange={(e) =>
                      updateTrackFxAction(track.id, (fx) => {
                        fx.eq.midDb = Number(e.target.value);
                      })
                    }
                    style={{ width: '100%' }}
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>High ({track.fx.eq.highDb} dB)</span>
                  <input
                    type="range"
                    min={-12}
                    max={12}
                    step={0.5}
                    value={track.fx.eq.highDb}
                    onPointerDown={() => beginTransaction('Adjust EQ high')}
                    onPointerUp={() => commitTransaction()}
                    onPointerCancel={() => commitTransaction()}
                    onChange={(e) =>
                      updateTrackFxAction(track.id, (fx) => {
                        fx.eq.highDb = Number(e.target.value);
                      })
                    }
                    style={{ width: '100%' }}
                  />
                </label>
              </div>
            </div>

            {/* Delay */}
            <div style={{ background: 'var(--bg-2)', padding: 8, borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-subtle)' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                <input
                  type="checkbox"
                  data-testid="fx-delay-toggle"
                  checked={track.fx.delay.enabled}
                  onChange={(e) =>
                    updateTrackFxAction(track.id, (fx) => {
                      fx.delay.enabled = e.target.checked;
                    })
                  }
                />
                <span>Delay</span>
              </label>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 6 }}>
                <select
                  value={track.fx.delay.time}
                  onChange={(e) =>
                    updateTrackFxAction(track.id, (fx) => {
                      fx.delay.time = e.target.value as '1/4' | '1/8' | '1/8d' | '1/16';
                    })
                  }
                  style={{ padding: '4px 6px', fontSize: 11.5 }}
                >
                  <option value="1/4">1/4</option>
                  <option value="1/8">1/8</option>
                  <option value="1/8d">1/8 dotted</option>
                  <option value="1/16">1/16</option>
                </select>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Feedback ({Math.round(track.fx.delay.feedback * 100)}%)</span>
                  <input
                    type="range"
                    min={0}
                    max={0.9}
                    step={0.05}
                    value={track.fx.delay.feedback}
                    onPointerDown={() => beginTransaction('Adjust delay feedback')}
                    onPointerUp={() => commitTransaction()}
                    onPointerCancel={() => commitTransaction()}
                    onChange={(e) =>
                      updateTrackFxAction(track.id, (fx) => {
                        fx.delay.feedback = Number(e.target.value);
                      })
                    }
                    style={{ width: '100%' }}
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Mix ({Math.round(track.fx.delay.mix * 100)}%)</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={track.fx.delay.mix}
                    onPointerDown={() => beginTransaction('Adjust delay mix')}
                    onPointerUp={() => commitTransaction()}
                    onPointerCancel={() => commitTransaction()}
                    onChange={(e) =>
                      updateTrackFxAction(track.id, (fx) => {
                        fx.delay.mix = Number(e.target.value);
                      })
                    }
                    style={{ width: '100%' }}
                  />
                </label>
              </div>
            </div>

            {/* Reverb */}
            <div style={{ background: 'var(--bg-2)', padding: 8, borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-subtle)' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                <input
                  type="checkbox"
                  data-testid="fx-reverb-toggle"
                  checked={track.fx.reverb.enabled}
                  onChange={(e) =>
                    updateTrackFxAction(track.id, (fx) => {
                      fx.reverb.enabled = e.target.checked;
                    })
                  }
                />
                <span>Reverb</span>
              </label>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 6 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Decay ({track.fx.reverb.decaySec.toFixed(1)}s)</span>
                  <input
                    type="range"
                    min={0.2}
                    max={10}
                    step={0.1}
                    value={track.fx.reverb.decaySec}
                    onPointerDown={() => beginTransaction('Adjust reverb decay')}
                    onPointerUp={() => commitTransaction()}
                    onPointerCancel={() => commitTransaction()}
                    onChange={(e) =>
                      updateTrackFxAction(track.id, (fx) => {
                        fx.reverb.decaySec = Number(e.target.value);
                      })
                    }
                    style={{ width: '100%' }}
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Pre-delay ({Math.round(track.fx.reverb.preDelaySec * 1000)}ms)</span>
                  <input
                    type="range"
                    min={0}
                    max={0.1}
                    step={0.005}
                    value={track.fx.reverb.preDelaySec}
                    onPointerDown={() => beginTransaction('Adjust reverb pre-delay')}
                    onPointerUp={() => commitTransaction()}
                    onPointerCancel={() => commitTransaction()}
                    onChange={(e) =>
                      updateTrackFxAction(track.id, (fx) => {
                        fx.reverb.preDelaySec = Number(e.target.value);
                      })
                    }
                    style={{ width: '100%' }}
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Mix ({Math.round(track.fx.reverb.mix * 100)}%)</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={track.fx.reverb.mix}
                    onPointerDown={() => beginTransaction('Adjust reverb mix')}
                    onPointerUp={() => commitTransaction()}
                    onPointerCancel={() => commitTransaction()}
                    onChange={(e) =>
                      updateTrackFxAction(track.id, (fx) => {
                        fx.reverb.mix = Number(e.target.value);
                      })
                    }
                    style={{ width: '100%' }}
                  />
                </label>
              </div>
            </div>
          </div>
        ) : null}
      </div>

      {/* Master Bus & Safety Meter */}
      <div
        data-testid="daw-master-panel"
        className="studio-card"
        style={{
          padding: 12,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          fontSize: 12,
        }}
      >
        <strong style={{ color: 'var(--text-primary)', fontSize: 13 }}>Master Output</strong>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span>Master Volume ({project.daw.masterGainDb.toFixed(1)} dB)</span>
          <input
            type="range"
            data-testid="daw-master-gain-slider"
            min={-60}
            max={12}
            step={0.5}
            value={project.daw.masterGainDb}
            onPointerDown={() => beginTransaction('Adjust master gain')}
            onPointerUp={() => commitTransaction()}
            onPointerCancel={() => commitTransaction()}
            onChange={(e) => setMasterGainAction(Number(e.target.value))}
          />
        </label>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span>Peak meter (Limiter −1 dB / Clipper −0.3 dB)</span>
            <button
              type="button"
              onClick={() => setClipped(false)}
              style={{
                fontSize: 10,
                padding: '1px 6px',
                borderColor: clipped ? 'var(--status-err)' : undefined,
                color: clipped ? 'var(--status-err)' : 'var(--text-secondary)',
              }}
            >
              {clipped ? 'CLIP' : 'OK'}
            </button>
          </div>
          <div style={{ height: 8, background: 'var(--bg-0)', borderRadius: 4, overflow: 'hidden' }}>
            <div
              style={{
                width: `${meterPct}%`,
                height: '100%',
                background: masterPeakDb > -1 ? 'var(--status-warn)' : 'var(--accent-daw)',
              }}
            />
          </div>
          <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
            {masterPeakDb > -119 ? `${masterPeakDb.toFixed(1)} dBFS` : '-∞ dBFS'}
          </span>
        </div>
      </div>
    </div>
  );
}
