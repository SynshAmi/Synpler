import { useRef } from 'react';
import { DawInspector } from '../features/daw/DawInspector.js';
import { AudioTrackEditor } from '../features/editor/AudioTrackEditor.js';
import { MidiView } from '../features/midi/MidiView.js';
import { SamplerView } from '../features/sampler/SamplerView.js';
import { SequencerView } from '../features/sequencer/SequencerView.js';
import type { TrackKind } from '../state/schema.js';
import { useStudioStore } from '../state/store.js';

const TRACK_KIND_BADGE: Record<TrackKind, { label: string; color: string }> = {
  audio: { label: 'AUDIO', color: 'var(--accent-lab)' },
  instrument: { label: 'PIANO ROLL', color: 'var(--accent-midi)' },
  sequencer: { label: 'DRUMS', color: 'var(--accent-sequencer)' },
  sampler: { label: 'SAMPLER', color: 'var(--accent-sampler)' },
};

export function BottomEditorDock() {
  const project = useStudioStore((s) => s.project);
  const ui = useStudioStore((s) => s.ui);
  const setUi = useStudioStore((s) => s.setUi);
  const dockRef = useRef<HTMLElement | null>(null);

  if (!ui.bottomEditorOpen) return null;

  const selectedTrackId = ui.selectedTrackId ?? project.daw.trackOrder[0];
  const track = selectedTrackId ? project.daw.tracks[selectedTrackId] : undefined;
  if (!track) return null;

  const kind: TrackKind = track.kind ?? 'audio';
  const badge = TRACK_KIND_BADGE[kind];

  const handleResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startY = e.clientY;
    const measuredHeight = dockRef.current?.getBoundingClientRect().height ?? ui.bottomEditorHeight;
    const wasExpanded = ui.bottomEditorExpanded;

    const onMove = (me: PointerEvent) => {
      const dy = startY - me.clientY;
      if (wasExpanded && Math.abs(dy) < 2) return;
      const maxH = Math.max(240, window.innerHeight - 140);
      const next = Math.max(190, Math.min(maxH, Math.round(measuredHeight + dy)));
      setUi({
        bottomEditorExpanded: false,
        bottomEditorHeight: next,
      });
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  return (
    <section
      ref={dockRef}
      data-testid="bottom-editor-dock"
      className="bottom-dock"
      style={
        ui.bottomEditorExpanded
          ? { flex: 1, height: '100%' }
          : { height: ui.bottomEditorHeight }
      }
    >
      {/* Drag-to-resize splitter bar */}
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize bottom editor"
        data-testid="bottom-dock-resizer"
        className="bottom-dock-resizer"
        onPointerDown={handleResizePointerDown}
        title="Drag vertically to resize editor"
      >
        <span className="bottom-dock-grip" />
      </div>

      {/* Contextual Editor Header */}
      <div className="bottom-dock-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span
            className="status-dot"
            style={{ background: track.color, boxShadow: `0 0 8px ${track.color}` }}
          />
          <span
            className="badge-chip"
            style={{
              fontSize: 10,
              color: badge.color,
              borderColor: `color-mix(in srgb, ${badge.color} 45%, transparent)`,
              background: `color-mix(in srgb, ${badge.color} 14%, transparent)`,
            }}
          >
            {badge.label}
          </span>
          <strong
            data-testid="bottom-dock-track-name"
            style={{ fontFamily: 'var(--font-display)', fontSize: 13.5 }}
          >
            {track.name}
          </strong>

          <div
            style={{
              display: 'inline-flex',
              gap: 3,
              padding: 3,
              background: 'var(--bg-0)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-pill)',
              marginLeft: 6,
            }}
          >
            <button
              type="button"
              data-testid="bottom-dock-mode-editor"
              className={`btn-pill btn-compact ${ui.bottomEditorMode === 'editor' ? 'btn-cyan' : 'btn-ghost'}`}
              style={{ padding: '3px 10px', fontSize: 11.5 }}
              onClick={() => setUi({ bottomEditorMode: 'editor' })}
            >
              Editor
            </button>
            <button
              type="button"
              data-testid="bottom-dock-mode-mix"
              className={`btn-pill btn-compact ${ui.bottomEditorMode === 'mix' ? 'btn-cyan' : 'btn-ghost'}`}
              style={{ padding: '3px 10px', fontSize: 11.5 }}
              onClick={() => setUi({ bottomEditorMode: 'mix' })}
            >
              Mix &amp; FX
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            className="btn-pill btn-compact"
            data-testid="bottom-dock-expand-btn"
            onClick={() => setUi({ bottomEditorExpanded: !ui.bottomEditorExpanded })}
          >
            {ui.bottomEditorExpanded ? 'Restore Arrangement' : 'Expand'}
          </button>
          <button
            type="button"
            className="btn-pill btn-compact"
            data-testid="bottom-dock-close-btn"
            onClick={() => setUi({ bottomEditorOpen: false, bottomEditorExpanded: false })}
          >
            Collapse ▾
          </button>
        </div>
      </div>

      {/* Contextual Editor Body */}
      <div className="bottom-dock-body">
        {ui.bottomEditorMode === 'mix' ? (
          <DawInspector />
        ) : kind === 'instrument' ? (
          <MidiView scopedClipId={track.midiClipId} trackContext={track} />
        ) : kind === 'sequencer' ? (
          <SequencerView scopedSequenceId={track.sequenceId} trackContext={track} />
        ) : kind === 'sampler' ? (
          <SamplerView trackContext={track} />
        ) : (
          <AudioTrackEditor track={track} />
        )}
      </div>
    </section>
  );
}
