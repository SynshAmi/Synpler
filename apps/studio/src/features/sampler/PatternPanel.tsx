import { useState } from 'react';
import { quantizeBeat } from '../../audio/dsp/quantize.js';
import { samplerTransport } from '../../audio/engine/sampler-transport.js';
import { transportEngine } from '../../audio/engine/transport.js';
import {
  clearSamplerPatternAction,
  createSamplerPatternAction,
  deletePatternEventAction,
  deleteSamplerPatternAction,
  duplicateSamplerPatternAction,
  movePatternEventAction,
  renameSamplerPatternAction,
  selectSamplerPatternAction,
  updateSamplerPatternSettingsAction,
} from '../../state/actions/sampler.js';
import type { PadEvent, PadId, SamplerPattern } from '../../state/schema.js';
import { useStudioStore } from '../../state/store.js';
import {
  exportPatternMidi,
  exportPatternWav,
  sendPatternToDaw,
  sendSamplerPatternToPianoRoll,
  startSamplerPatternRecord,
  updatePatternInDaw,
} from './sampler-actions.js';

export function PatternPanel() {
  const project = useStudioStore((s) => s.project);
  const sampler = project.sampler;
  const ui = useStudioStore((s) => s.ui);
  const beginTransaction = useStudioStore((s) => s.beginTransaction);
  const commitTransaction = useStudioStore((s) => s.commitTransaction);

  const patterns = Object.values(sampler.patterns);
  const activePattern: SamplerPattern | undefined = sampler.activePatternId
    ? sampler.patterns[sampler.activePatternId]
    : patterns[0];

  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const [dawPlacement, setDawPlacement] = useState<'bar1' | 'playhead'>('bar1');
  const [recordMetronome, setRecordMetronome] = useState(true);

  if (!activePattern) return null;

  const totalBeats = activePattern.lengthBars * 4;
  const patRenderAssetIds = new Set(
    Object.values(project.assets)
      .filter(
        (a) =>
          a.origin?.sourceRef?.kind === 'samplerPattern' &&
          a.origin.sourceRef.id === activePattern.id,
      )
      .map((a) => a.id),
  );
  const hasInDaw = Object.values(project.daw.clips).some((c) => patRenderAssetIds.has(c.assetId));
  const usedPadIds: PadId[] = [];
  const seenPads = new Set<PadId>();
  for (const ev of activePattern.events) {
    if (!seenPads.has(ev.padId)) {
      seenPads.add(ev.padId);
      usedPadIds.push(ev.padId);
    }
  }

  const handleHitDrag = (ev: PadEvent, laneEl: HTMLDivElement, startClientX: number) => {
    const rect = laneEl.getBoundingClientRect();
    if (rect.width <= 0) return;

    const origBeat = ev.startBeat;
    beginTransaction('Move hit in pattern');
    const onMove = (me: PointerEvent) => {
      const dx = me.clientX - startClientX;
      const deltaBeats = (dx / rect.width) * totalBeats;
      const rawNext = Math.max(0, Math.min(totalBeats - 0.05, origBeat + deltaBeats));
      const finalBeat =
        activePattern.quantize === 'off'
          ? rawNext
          : quantizeBeat(rawNext, activePattern.quantize, activePattern.swing, totalBeats);
      movePatternEventAction(activePattern.id, ev.id, finalBeat);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      commitTransaction();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  return (
    <div
      data-testid="sampler-pattern-panel"
      className="studio-card"
      style={{
        padding: 16,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      }}
    >
      {/* Pattern Header & CRUD */}
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <strong style={{ color: 'var(--accent-sampler)' }}>Patterns</strong>
          {renaming ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                renameSamplerPatternAction(activePattern.id, renameDraft);
                setRenaming(false);
              }}
            >
              <input
                type="text"
                value={renameDraft}
                onChange={(e) => setRenameDraft(e.target.value)}
                onBlur={() => {
                  renameSamplerPatternAction(activePattern.id, renameDraft);
                  setRenaming(false);
                }}
                autoFocus
                style={{ width: 130 }}
              />
            </form>
          ) : (
            <select
              aria-label="Active Pattern"
              data-testid="sampler-pattern-select"
              value={activePattern.id}
              onChange={(e) => {
                if (samplerTransport.isPlaying()) samplerTransport.stop();
                selectSamplerPatternAction(e.target.value);
              }}
            >
              {patterns.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}

          <button type="button" onClick={() => createSamplerPatternAction()} style={{ fontSize: 11, padding: '3px 7px' }}>
            + New
          </button>
          <button
            type="button"
            onClick={() => {
              setRenameDraft(activePattern.name);
              setRenaming(true);
            }}
            style={{ fontSize: 11, padding: '3px 7px' }}
          >
            Rename
          </button>
          <button
            type="button"
            onClick={() => duplicateSamplerPatternAction(activePattern.id)}
            style={{ fontSize: 11, padding: '3px 7px' }}
          >
            Duplicate
          </button>
          <button
            type="button"
            disabled={patterns.length <= 1}
            onClick={() => {
              if (samplerTransport.isPlaying()) samplerTransport.stop();
              deleteSamplerPatternAction(activePattern.id);
            }}
            style={{ fontSize: 11, padding: '3px 7px' }}
          >
            Delete
          </button>
        </div>

        {/* Play / Record / DAW / Export */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            data-testid="sampler-play-pattern-btn"
            onClick={() =>
              ui.transportPlaying
                ? samplerTransport.stop()
                : void transportEngine.playActiveTab()
            }
          >
            {ui.transportPlaying && !ui.samplerRecording ? 'Stop' : 'Play Pattern'}
          </button>
          <button
            type="button"
            data-testid="sampler-record-pattern-btn"
            onClick={() =>
              ui.samplerRecording
                ? samplerTransport.stop()
                : void startSamplerPatternRecord(recordMetronome)
            }
            style={{
              borderColor: ui.samplerRecording ? 'var(--status-err)' : undefined,
              color: ui.samplerRecording ? 'var(--status-err)' : undefined,
            }}
          >
            {ui.samplerRecording ? ui.samplerCountInText || 'Stop Rec' : '● Record'}
          </button>

          <select
            aria-label="DAW Placement"
            value={dawPlacement}
            onChange={(e) => setDawPlacement(e.target.value as 'bar1' | 'playhead')}
          >
            <option value="bar1">At Bar 1</option>
            <option value="playhead">At Playhead</option>
          </select>
          <button
            type="button"
            data-testid="sampler-send-daw-btn"
            onClick={() => void sendPatternToDaw(activePattern.id, dawPlacement)}
            style={{ borderColor: 'var(--accent-daw)' }}
          >
            Send Audio to DAW
          </button>
          <button
            type="button"
            data-testid="sampler-edit-piano-roll-btn"
            onClick={() => sendSamplerPatternToPianoRoll(activePattern.id, dawPlacement)}
            style={{ borderColor: 'var(--accent-midi)' }}
          >
            Edit in Piano Roll (MIDI)
          </button>
          {hasInDaw && (
            <button
              type="button"
              data-testid="sampler-update-daw-btn"
              onClick={() => void updatePatternInDaw(activePattern.id)}
              style={{ borderColor: 'var(--accent-sampler)' }}
            >
              Update in DAW
            </button>
          )}
          <button type="button" onClick={() => void exportPatternWav(activePattern.id)} style={{ fontSize: 11 }}>
            Export WAV
          </button>
          <button type="button" onClick={() => exportPatternMidi(activePattern.id)} style={{ fontSize: 11 }}>
            Export MIDI
          </button>
        </div>
      </div>

      {/* Quantize / Swing / Bars / Clear */}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, fontSize: 12 }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <span>Bars</span>
          <select
            data-testid="sampler-pattern-bars-select"
            value={activePattern.lengthBars}
            onChange={(e) =>
              updateSamplerPatternSettingsAction(activePattern.id, {
                lengthBars: Number(e.target.value) as 1 | 2 | 4 | 8,
              })
            }
          >
            {[1, 2, 4, 8].map((b) => (
              <option key={b} value={b}>
                {b} {b === 1 ? 'bar' : 'bars'}
              </option>
            ))}
          </select>
        </label>

        <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <span>Quantize</span>
          <select
            data-testid="sampler-quantize-select"
            value={activePattern.quantize}
            onChange={(e) =>
              updateSamplerPatternSettingsAction(activePattern.id, {
                quantize: e.target.value as SamplerPattern['quantize'],
              })
            }
          >
            <option value="off">Off (raw)</option>
            <option value="1/4">1/4</option>
            <option value="1/8">1/8</option>
            <option value="1/16">1/16</option>
            <option value="1/32">1/32</option>
          </select>
        </label>

        <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <span>Swing ({activePattern.swing}%)</span>
          <input
            type="range"
            data-testid="sampler-swing-slider"
            min={50}
            max={75}
            step={1}
            value={activePattern.swing}
            onPointerDown={() => beginTransaction('Adjust pattern swing')}
            onPointerUp={() => commitTransaction()}
            onPointerCancel={() => commitTransaction()}
            onChange={(e) =>
              updateSamplerPatternSettingsAction(activePattern.id, {
                swing: Number(e.target.value),
              })
            }
          />
        </label>

        <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <input
            type="checkbox"
            checked={recordMetronome}
            onChange={(e) => setRecordMetronome(e.target.checked)}
          />
          <span>Rec metronome</span>
        </label>

        <button
          type="button"
          data-testid="sampler-clear-pattern-btn"
          onClick={() => clearSamplerPatternAction(activePattern.id)}
          style={{ fontSize: 11, padding: '3px 8px' }}
        >
          Clear pattern
        </button>

        {selectedEventId && (
          <button
            type="button"
            data-testid="sampler-delete-hit-btn"
            onClick={() => {
              deletePatternEventAction(activePattern.id, selectedEventId);
              setSelectedEventId(null);
            }}
            style={{ fontSize: 11, padding: '3px 8px', color: 'var(--status-err)' }}
          >
            Delete selected hit
          </button>
        )}
      </div>

      {/* Hit Lanes */}
      <div
        data-testid="sampler-hit-lanes"
        style={{
          background: 'var(--bg-0)',
          border: '1px solid var(--border-subtle)',
          borderRadius: 'var(--radius-sm)',
          padding: 8,
          position: 'relative',
          display: 'flex',
          flexDirection: 'column',
          gap: 4,
        }}
      >
        {usedPadIds.length === 0 ? (
          <div style={{ color: 'var(--text-muted)', fontSize: 12, padding: 8 }}>
            No recorded hits in this pattern yet. Press ● Record to record pad hits with 1-bar count-in.
          </div>
        ) : (
          usedPadIds.map((pid) => {
            const laneEvents = activePattern.events.filter((e) => e.padId === pid);
            const padName = sampler.pads[pid]?.name || pid;
            return (
              <div
                key={pid}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  height: 24,
                }}
              >
                <span className="mono" style={{ width: 90, fontSize: 11, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {pid} {padName !== pid ? padName : ''}
                </span>

                <div
                  style={{
                    flex: 1,
                    height: 20,
                    background: 'var(--bg-2)',
                    borderRadius: 3,
                    position: 'relative',
                  }}
                >
                  {/* Playhead inside lane */}
                  {ui.transportPlaying && (
                    <div
                      style={{
                        position: 'absolute',
                        left: `${Math.min(100, (ui.transportBeat / totalBeats) * 100)}%`,
                        top: 0,
                        bottom: 0,
                        width: 2,
                        background: '#e9edf5',
                        pointerEvents: 'none',
                      }}
                    />
                  )}

                  {laneEvents.map((ev) => {
                    const dispBeat = quantizeBeat(
                      ev.startBeat,
                      activePattern.quantize,
                      activePattern.swing,
                      totalBeats,
                    );
                    const leftPct = (dispBeat / totalBeats) * 100;
                    const widthPct = Math.max(
                      1.5,
                      ((ev.durationBeats ?? 0.25) / totalBeats) * 100,
                    );
                    const selected = selectedEventId === ev.id;
                    return (
                      <div
                        key={ev.id}
                        data-testid={`hit-block-${ev.id}`}
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          setSelectedEventId(ev.id);
                          const laneDiv = e.currentTarget.parentElement as HTMLDivElement;
                          handleHitDrag(ev, laneDiv, e.clientX);
                        }}
                        title={`Beat ${dispBeat.toFixed(2)} (raw ${ev.startBeat.toFixed(2)})`}
                        style={{
                          position: 'absolute',
                          left: `${leftPct}%`,
                          width: `${Math.min(100 - leftPct, widthPct)}%`,
                          top: 2,
                          bottom: 2,
                          background: selected ? '#ffd17a' : 'var(--accent-sampler)',
                          borderRadius: 2,
                          cursor: 'ew-resize',
                          border: selected ? '1px solid #fff' : undefined,
                        }}
                      />
                    );
                  })}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
