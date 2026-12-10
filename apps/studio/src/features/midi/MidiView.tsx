import { useEffect, useRef, useState } from 'react';
import { shouldIgnoreStudioShortcut } from '../../app/shortcuts.js';
import {
  duplicateMidiNotes,
  quantizeMidiNotes,
  transposeMidiNotes,
} from '../../audio/dsp/midi-editor.js';
import type { QuantizeGrid } from '../../audio/dsp/quantize.js';
import { midiTransport } from '../../audio/engine/midi-transport.js';
import { transportEngine } from '../../audio/engine/transport.js';
import {
  createMidiClipAction,
  deleteMidiClipAction,
  deleteMidiNotesAction,
  duplicateMidiClipAction,
  renameMidiClipAction,
  replaceMidiClipNotesAction,
  selectMidiClipAction,
  updateMidiClipSettingsAction,
  updateMidiNotesAction,
} from '../../state/actions/midi.js';
import { setTrackInstrumentAction } from '../../state/actions/project.js';
import { BUILTIN_INSTRUMENTS, type InstrumentId, type Track } from '../../state/schema.js';
import { useStudioStore } from '../../state/store.js';
import {
  exportMidiClipFile,
  exportMidiClipWav,
  sendMidiClipToDaw,
  updateMidiClipInDaw,
} from './midi-actions.js';
import { PianoRollCanvas } from './PianoRollCanvas.js';

interface MidiViewProps {
  scopedClipId?: string;
  trackContext?: Track;
}

export function MidiView({ scopedClipId, trackContext }: MidiViewProps = {}) {
  const project = useStudioStore((s) => s.project);
  const ui = useStudioStore((s) => s.ui);
  const clipsList = Object.values(project.midi.clips);
  const activeClip = scopedClipId
    ? project.midi.clips[scopedClipId]
    : project.midi.activeClipId
      ? project.midi.clips[project.midi.activeClipId]
      : clipsList[0];

  const [selectedNoteIds, setSelectedNoteIds] = useState<string[]>([]);
  const [snap, setSnap] = useState<QuantizeGrid>('1/16');
  const [quantizeEnds, setQuantizeEnds] = useState(false);
  const [pxPerBeat, setPxPerBeat] = useState(64);
  const [rowHeight, setRowHeight] = useState(14);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [placement, setPlacement] = useState<'bar1' | 'playhead'>('bar1');
  const beginTransaction = useStudioStore((s) => s.beginTransaction);
  const commitTransaction = useStudioStore((s) => s.commitTransaction);

  const activeClipRef = useRef(activeClip);
  activeClipRef.current = activeClip;
  const selectedNoteIdsRef = useRef(selectedNoteIds);
  selectedNoteIdsRef.current = selectedNoteIds;
  const trackContextIdRef = useRef<string | null>(trackContext?.id ?? null);
  trackContextIdRef.current = trackContext?.id ?? null;

  const isPlaying = midiTransport.isPlaying();

  // Clear stale note selections when switching active clip
  useEffect(() => {
    setSelectedNoteIds([]);
  }, [activeClip?.id]);

  // Keyboard shortcuts when Piano Roll editor is active
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const clip = activeClipRef.current;
      if (!clip) return;
      const storeState = useStudioStore.getState();
      const selectedTrack = storeState.ui.selectedTrackId
        ? storeState.project.daw.tracks[storeState.ui.selectedTrackId]
        : undefined;
      const scopedTrackId = trackContextIdRef.current;
      const isScopedInstrumentOpen =
        scopedTrackId !== null &&
        storeState.ui.bottomEditorOpen &&
        storeState.ui.bottomEditorMode === 'editor' &&
        selectedTrack?.id === scopedTrackId;
      if (!isScopedInstrumentOpen && storeState.ui.activeTab !== 'midi') return;
      if (shouldIgnoreStudioShortcut(e.target)) return;

      const sel = selectedNoteIdsRef.current;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (sel.length > 0) {
          e.preventDefault();
          deleteMidiNotesAction(clip.id, sel);
          setSelectedNoteIds([]);
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
        if (sel.length > 0) {
          e.preventDefault();
          const { notes, duplicatedIds } = duplicateMidiNotes(
            clip.notes,
            new Set(sel),
            clip.lengthBars * 4,
          );
          replaceMidiClipNotesAction(clip.id, 'Duplicate MIDI notes', notes);
          setSelectedNoteIds(duplicatedIds);
        }
        return;
      }

      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        if (sel.length > 0) {
          e.preventDefault();
          const step = e.shiftKey ? 12 : 1;
          const delta = e.key === 'ArrowUp' ? step : -step;
          const next = transposeMidiNotes(clip.notes, new Set(sel), delta);
          replaceMidiClipNotesAction(clip.id, 'Transpose MIDI notes', next);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const togglePlay = async () => {
    if (isPlaying) {
      midiTransport.stop();
    } else {
      const buses = await transportEngine.getModuleBuses();
      await midiTransport.play(buses.moduleBus, buses.metronomeBus);
    }
  };

  if (!activeClip) {
    return (
      <div
        data-testid="midi-view"
        style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
      >
        <h2 style={{ margin: 0 }}>MIDI &amp; Piano Roll</h2>
        <p style={{ color: 'var(--text-secondary)', margin: 0 }}>
          Create an empty MIDI clip to compose in the piano roll, or use{' '}
          <strong>Extract MIDI</strong> from Audio Lab or the Library sidebar.
        </p>
        <div>
          <button
            type="button"
            data-testid="midi-new-clip-btn"
            onClick={() => createMidiClipAction()}
            style={{ borderColor: 'var(--accent-midi)' }}
          >
            + New MIDI Clip
          </button>
        </div>
      </div>
    );
  }

  const midiRenderAssetIds = new Set(
    Object.values(project.assets)
      .filter(
        (a) =>
          a.origin?.sourceRef?.kind === 'midiClip' &&
          a.origin.sourceRef.id === activeClip.id,
      )
      .map((a) => a.id),
  );
  const hasInDaw = Object.values(project.daw.clips).some((c) => midiRenderAssetIds.has(c.assetId));

  const selectedNotes = activeClip.notes.filter((n) => selectedNoteIds.includes(n.id));
  const avgVelMidi =
    selectedNotes.length > 0
      ? Math.round(
          (selectedNotes.reduce((s, n) => s + n.velocity, 0) / selectedNotes.length) * 127,
        )
      : 108;

  const effectiveQuantizeSnap: Exclude<QuantizeGrid, 'off'> =
    snap === 'off' ? '1/16' : snap;

  return (
    <div
      data-testid="midi-view"
      style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
    >
      {/* Top Clip & Transport Bar */}
      <div
        className="studio-card"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '10px 14px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <strong style={{ color: 'var(--accent-midi)' }}>
            {trackContext ? `${trackContext.name} · Piano Roll` : 'Clip:'}
          </strong>
          {!trackContext &&
            (editingName ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  renameMidiClipAction(activeClip.id, nameDraft);
                  setEditingName(false);
                }}
              >
                <input
                  type="text"
                  autoFocus
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  onBlur={() => {
                    renameMidiClipAction(activeClip.id, nameDraft);
                    setEditingName(false);
                  }}
                  style={{ width: 140 }}
                />
              </form>
            ) : (
              <select
                aria-label="Active MIDI clip"
                data-testid="midi-clip-select"
                value={activeClip.id}
                onChange={(e) => {
                  if (isPlaying) midiTransport.stop();
                  selectMidiClipAction(e.target.value);
                }}
              >
                {clipsList.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            ))}

          {activeClip.experimental && (
            <span
              data-testid="midi-experimental-badge"
              style={{
                fontSize: 10,
                padding: '2px 6px',
                borderRadius: 'var(--radius-sm)',
                background: 'rgba(245, 158, 11, 0.2)',
                color: 'var(--status-warn)',
                fontWeight: 700,
              }}
              title="Transcribed from full-mix audio (experimental)"
            >
              EXPERIMENTAL
            </span>
          )}

          {!trackContext && (
            <>
              <button
                type="button"
                data-testid="midi-new-clip-btn"
                onClick={() => createMidiClipAction()}
                style={{ fontSize: 12 }}
              >
                + New
              </button>
              <button
                type="button"
                onClick={() => {
                  setNameDraft(activeClip.name);
                  setEditingName(true);
                }}
                style={{ fontSize: 12 }}
              >
                Rename
              </button>
              <button
                type="button"
                data-testid="midi-duplicate-clip-btn"
                onClick={() => duplicateMidiClipAction(activeClip.id)}
                style={{ fontSize: 12 }}
              >
                Duplicate
              </button>
              <button
                type="button"
                data-testid="midi-delete-clip-btn"
                onClick={() => {
                  if (isPlaying) midiTransport.stop();
                  deleteMidiClipAction(activeClip.id);
                }}
                style={{ fontSize: 12 }}
              >
                Delete
              </button>
            </>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            data-testid="midi-play-btn"
            onClick={() => void togglePlay()}
            style={{
              borderColor: isPlaying ? 'var(--accent-midi)' : undefined,
              color: isPlaying ? 'var(--accent-midi)' : undefined,
              minWidth: 64,
            }}
          >
            {isPlaying ? 'Stop' : 'Play'}
          </button>

          <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
            <span>Inst</span>
            <select
              aria-label="MIDI Instrument"
              data-testid="midi-instrument-select"
              value={trackContext?.instrument ?? activeClip.instrument}
              onChange={(e) => {
                const nextInst = e.target.value as InstrumentId;
                if (trackContext) {
                  setTrackInstrumentAction(trackContext.id, nextInst);
                } else {
                  updateMidiClipSettingsAction(activeClip.id, { instrument: nextInst });
                }
              }}
            >
              {(['Keys', 'Synths & Bass', 'Pads & Atmosphere', 'Plucks & Mallets', 'Strings', 'Sampler'] as const).map(
                (cat) => (
                  <optgroup key={cat} label={cat}>
                    {BUILTIN_INSTRUMENTS.filter((inst) => inst.category === cat).map((inst) => (
                      <option key={inst.id} value={inst.id}>
                        {inst.label}
                      </option>
                    ))}
                  </optgroup>
                ),
              )}
            </select>
          </label>

          <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
            <span>Vol {activeClip.gainDb.toFixed(0)}dB</span>
            <input
              type="range"
              aria-label="MIDI Volume"
              min={-36}
              max={6}
              step={1}
              value={activeClip.gainDb}
              onPointerDown={() => beginTransaction('Adjust MIDI volume')}
              onPointerUp={() => commitTransaction()}
              onPointerCancel={() => commitTransaction()}
              onChange={(e) =>
                updateMidiClipSettingsAction(activeClip.id, { gainDb: Number(e.target.value) })
              }
              style={{ width: 68 }}
            />
          </label>

          <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
            <span>Bars</span>
            <input
              type="number"
              aria-label="Clip length bars"
              data-testid="midi-bars-input"
              min={1}
              max={64}
              value={activeClip.lengthBars}
              onChange={(e) =>
                updateMidiClipSettingsAction(activeClip.id, { lengthBars: Number(e.target.value) })
              }
              style={{ width: 52 }}
            />
          </label>
        </div>
      </div>

      {/* Editor Tools + Export / DAW Bar */}
      <div
        className="studio-card"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '10px 14px',
          fontSize: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <span>Snap</span>
            <select
              aria-label="Piano roll snap"
              data-testid="midi-snap-select"
              value={snap}
              onChange={(e) => setSnap(e.target.value as QuantizeGrid)}
            >
              <option value="1/4">1/4</option>
              <option value="1/8">1/8</option>
              <option value="1/16">1/16</option>
              <option value="1/32">1/32</option>
              <option value="off">Off</option>
            </select>
          </label>

          <button
            type="button"
            data-testid="midi-quantize-btn"
            onClick={() => {
              const next = quantizeMidiNotes(
                activeClip.notes,
                new Set(selectedNoteIds),
                effectiveQuantizeSnap,
                quantizeEnds,
                activeClip.lengthBars * 4,
              );
              replaceMidiClipNotesAction(activeClip.id, 'Quantize MIDI notes', next);
            }}
          >
            Quantize
          </button>
          <label style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
            <input
              type="checkbox"
              checked={quantizeEnds}
              onChange={(e) => setQuantizeEnds(e.target.checked)}
            />
            <span>Ends</span>
          </label>

          <button
            type="button"
            data-testid="midi-transpose-down-btn"
            disabled={selectedNoteIds.length === 0}
            onClick={() =>
              replaceMidiClipNotesAction(
                activeClip.id,
                'Transpose -1',
                transposeMidiNotes(activeClip.notes, new Set(selectedNoteIds), -1),
              )
            }
          >
            -1st
          </button>
          <button
            type="button"
            data-testid="midi-transpose-up-btn"
            disabled={selectedNoteIds.length === 0}
            onClick={() =>
              replaceMidiClipNotesAction(
                activeClip.id,
                'Transpose +1',
                transposeMidiNotes(activeClip.notes, new Set(selectedNoteIds), 1),
              )
            }
          >
            +1st
          </button>

          <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <span>Vel {avgVelMidi}</span>
            <input
              type="range"
              aria-label="Selected Notes Velocity"
              data-testid="midi-velocity-slider"
              min={1}
              max={127}
              disabled={selectedNoteIds.length === 0}
              value={avgVelMidi}
              onPointerDown={() => beginTransaction('Adjust note velocity')}
              onPointerUp={() => commitTransaction()}
              onPointerCancel={() => commitTransaction()}
              onChange={(e) => {
                const vel = Number(e.target.value) / 127;
                updateMidiNotesAction(
                  activeClip.id,
                  selectedNoteIds.map((id) => ({ id, velocity: vel })),
                  'Adjust note velocity',
                );
              }}
              style={{ width: 64 }}
            />
          </label>

          <label style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
            <span>Zoom X</span>
            <input
              type="range"
              min={32}
              max={160}
              step={8}
              value={pxPerBeat}
              onChange={(e) => setPxPerBeat(Number(e.target.value))}
              style={{ width: 52 }}
            />
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
            <span>Zoom Y</span>
            <input
              type="range"
              min={10}
              max={24}
              step={2}
              value={rowHeight}
              onChange={(e) => setRowHeight(Number(e.target.value))}
              style={{ width: 52 }}
            />
          </label>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            data-testid="midi-export-mid-btn"
            onClick={() => exportMidiClipFile(activeClip.id)}
          >
            Export .mid
          </button>
          <button
            type="button"
            data-testid="midi-export-wav-btn"
            onClick={() => void exportMidiClipWav(activeClip.id)}
          >
            Export WAV
          </button>
          {!trackContext && (
            <>
              <select
                aria-label="DAW Placement"
                value={placement}
                onChange={(e) => setPlacement(e.target.value as 'bar1' | 'playhead')}
              >
                <option value="bar1">Place at Bar 1</option>
                <option value="playhead">Place at Playhead</option>
              </select>
              <button
                type="button"
                data-testid="midi-send-daw-btn"
                onClick={() => void sendMidiClipToDaw(activeClip.id, placement)}
                style={{ borderColor: 'var(--accent-daw)' }}
              >
                Send to DAW
              </button>
              {hasInDaw && (
                <button
                  type="button"
                  data-testid="midi-update-daw-btn"
                  onClick={() => void updateMidiClipInDaw(activeClip.id)}
                  style={{ borderColor: 'var(--accent-midi)' }}
                >
                  Update in DAW
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Piano Roll Grid */}
      <PianoRollCanvas
        clip={activeClip}
        snap={snap}
        pxPerBeat={pxPerBeat}
        rowHeight={rowHeight}
        selectedNoteIds={selectedNoteIds}
        onSelectNoteIds={setSelectedNoteIds}
        playheadBeat={isPlaying ? ui.transportBeat : null}
      />

      <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
        Click grid to add note · Shift+drag to marquee-select · Drag note to move, right edge to
        resize · Del to delete · Ctrl+D duplicate · ArrowUp/Down transpose (Shift = octave) · Click
        keys to audition. Notes: {activeClip.notes.length}.
      </div>
    </div>
  );
}
