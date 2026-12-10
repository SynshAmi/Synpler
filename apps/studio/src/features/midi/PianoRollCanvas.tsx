import { nanoid } from 'nanoid';
import { useEffect, useRef, useState } from 'react';
import { midiPitchToPadId, midiToNoteName, snapBeatValue } from '../../audio/dsp/midi-editor.js';
import type { QuantizeGrid } from '../../audio/dsp/quantize.js';
import {
  addMidiNoteAction,
  updateMidiNotesAction,
} from '../../state/actions/midi.js';
import type { MidiClip, Note } from '../../state/schema.js';
import { useStudioStore } from '../../state/store.js';
import { auditionPianoRollPitch } from './midi-actions.js';

const MIN_PITCH = 12; // C0
const MAX_PITCH = 108; // C8
const PITCH_COUNT = MAX_PITCH - MIN_PITCH + 1;

function isBlackKey(midi: number): boolean {
  const n = midi % 12;
  return n === 1 || n === 3 || n === 6 || n === 8 || n === 10;
}

interface PianoRollCanvasProps {
  clip: MidiClip;
  snap: QuantizeGrid;
  pxPerBeat: number;
  rowHeight: number;
  selectedNoteIds: string[];
  onSelectNoteIds: (ids: string[]) => void;
  playheadBeat: number | null;
}

type DragState =
  | {
      kind: 'move';
      originX: number;
      originY: number;
      initialPositions: Array<{ id: string; startBeat: number; pitch: number }>;
    }
  | {
      kind: 'resize';
      originX: number;
      noteId: string;
      initialDur: number;
      startBeat: number;
    }
  | {
      kind: 'marquee';
      originX: number;
      originY: number;
      curX: number;
      curY: number;
    };

export function PianoRollCanvas({
  clip,
  snap,
  pxPerBeat,
  rowHeight,
  selectedNoteIds,
  onSelectNoteIds,
  playheadBeat,
}: PianoRollCanvasProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const [marqueeRect, setMarqueeRect] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);

  const samplerPads = useStudioStore((s) => s.project.sampler.pads);
  const totalBeats = clip.lengthBars * 4;
  const gridWidth = Math.max(400, totalBeats * pxPerBeat);
  const gridHeight = PITCH_COUNT * rowHeight;
  const defaultNewDur = snap === 'off' ? 0.25 : snap === '1/4' ? 1 : snap === '1/8' ? 0.5 : snap === '1/16' ? 0.25 : 0.125;

  // Center initial vertical scroll around Pad A1 (MIDI 36..51) for sampler or Middle C (MIDI 60)
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const focusPitch = clip.instrument === 'sampler' ? 50 : 68;
    const targetRow = MAX_PITCH - focusPitch;
    el.scrollTop = Math.max(0, targetRow * rowHeight);
  }, [clip.id, clip.instrument, rowHeight]);

  const latestRef = useRef({
    clip,
    snap,
    pxPerBeat,
    rowHeight,
    totalBeats,
    gridWidth,
    gridHeight,
    onSelectNoteIds,
  });
  latestRef.current = {
    clip,
    snap,
    pxPerBeat,
    rowHeight,
    totalBeats,
    gridWidth,
    gridHeight,
    onSelectNoteIds,
  };

  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      const drag = dragRef.current;
      const grid = gridRef.current;
      if (!drag || !grid) return;

      const cur = latestRef.current;
      const rect = grid.getBoundingClientRect();
      if (drag.kind === 'move') {
        const deltaBeatsRaw = (e.clientX - drag.originX) / cur.pxPerBeat;
        const deltaPitch = -Math.round((e.clientY - drag.originY) / cur.rowHeight);
        const patches = drag.initialPositions.map((init) => ({
          id: init.id,
          startBeat: snapBeatValue(
            Math.max(0, Math.min(cur.totalBeats - 0.0625, init.startBeat + deltaBeatsRaw)),
            cur.snap,
          ),
          pitch: Math.max(MIN_PITCH, Math.min(MAX_PITCH, init.pitch + deltaPitch)),
        }));
        updateMidiNotesAction(cur.clip.id, patches, 'Move MIDI note');
      } else if (drag.kind === 'resize') {
        const deltaBeats = (e.clientX - drag.originX) / cur.pxPerBeat;
        const rawEnd = drag.startBeat + drag.initialDur + deltaBeats;
        const snappedEnd = Math.max(drag.startBeat + 0.0625, snapBeatValue(rawEnd, cur.snap));
        const nextDur = Math.max(
          0.0625,
          Math.min(cur.totalBeats - drag.startBeat, snappedEnd - drag.startBeat),
        );
        updateMidiNotesAction(cur.clip.id, [{ id: drag.noteId, durationBeats: nextDur }], 'Resize MIDI note');
      } else if (drag.kind === 'marquee') {
        const curX = Math.max(0, Math.min(cur.gridWidth, e.clientX - rect.left));
        const curY = Math.max(0, Math.min(cur.gridHeight, e.clientY - rect.top));
        drag.curX = curX;
        drag.curY = curY;
        const left = Math.min(drag.originX, curX);
        const top = Math.min(drag.originY, curY);
        const width = Math.abs(curX - drag.originX);
        const height = Math.abs(curY - drag.originY);
        setMarqueeRect({ left, top, width, height });

        const b0 = left / cur.pxPerBeat;
        const b1 = (left + width) / cur.pxPerBeat;
        const pHigh = MAX_PITCH - Math.floor(top / cur.rowHeight);
        const pLow = MAX_PITCH - Math.floor((top + height) / cur.rowHeight);
        const hits = cur.clip.notes
          .filter(
            (n) =>
              n.pitch >= pLow &&
              n.pitch <= pHigh &&
              n.startBeat + n.durationBeats >= b0 &&
              n.startBeat <= b1,
          )
          .map((n) => n.id);
        cur.onSelectNoteIds(hits);
      }
    };

    const onMouseUp = () => {
      if (!dragRef.current) return;
      if (dragRef.current.kind === 'move' || dragRef.current.kind === 'resize') {
        useStudioStore.getState().commitTransaction();
      }
      dragRef.current = null;
      setMarqueeRect(null);
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, []);

  const handleGridMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || e.target !== gridRef.current) return;
    const rect = gridRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    if (e.shiftKey) {
      dragRef.current = { kind: 'marquee', originX: x, originY: y, curX: x, curY: y };
      return;
    }

    const pitch = Math.max(MIN_PITCH, Math.min(MAX_PITCH, MAX_PITCH - Math.floor(y / rowHeight)));
    const startBeat = Math.min(totalBeats - 0.0625, snapBeatValue(x / pxPerBeat, snap));
    const newNote: Note = {
      id: nanoid(),
      pitch,
      startBeat,
      durationBeats: Math.min(totalBeats - startBeat, defaultNewDur),
      velocity: 0.85,
    };
    addMidiNoteAction(clip.id, newNote);
    onSelectNoteIds([newNote.id]);
    void auditionPianoRollPitch(clip.instrument, pitch, clip.gainDb);
  };

  const selectedSet = new Set(selectedNoteIds);

  return (
    <div
      ref={scrollContainerRef}
      data-testid="piano-roll-scroll"
      style={{
        height: 440,
        overflow: 'auto',
        background: 'var(--bg-0)',
        border: '1px solid var(--border-subtle)',
        borderRadius: 'var(--radius-sm)',
        display: 'flex',
        position: 'relative',
      }}
    >
      {/* Vertical Piano Keys (C0..C8) */}
      <div
        style={{
          width: clip.instrument === 'sampler' ? 96 : 64,
          flexShrink: 0,
          position: 'sticky',
          left: 0,
          zIndex: 5,
          background: 'var(--bg-1)',
          borderRight: '1px solid var(--border-strong)',
          height: gridHeight,
        }}
      >
        {Array.from({ length: PITCH_COUNT }, (_, idx) => {
          const pitch = MAX_PITCH - idx;
          const black = isBlackKey(pitch);
          const isC = pitch % 12 === 0;
          return (
            <button
              key={pitch}
              type="button"
              data-testid={`piano-key-${pitch}`}
              onClick={() => void auditionPianoRollPitch(clip.instrument, pitch, clip.gainDb)}
              style={{
                width: '100%',
                height: rowHeight,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '0 6px',
                borderRadius: 0,
                border: 'none',
                borderBottom: isC
                  ? '1px solid var(--border-strong)'
                  : '1px solid rgba(255,255,255,0.06)',
                background: black ? '#1c1f29' : '#2a2f3e',
                color: isC ? 'var(--accent-midi)' : 'var(--text-secondary)',
                fontSize: 10,
                fontFamily: 'monospace',
              }}
            >
              <span
                style={{
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  textAlign: 'left',
                }}
              >
                {clip.instrument === 'sampler'
                  ? (() => {
                      const pid = midiPitchToPadId(pitch);
                      if (!pid) return isC ? midiToNoteName(pitch) : '';
                      const p = samplerPads[pid];
                      return p?.name ? `${pid} · ${p.name}` : `Pad ${pid}`;
                    })()
                  : isC || black
                    ? midiToNoteName(pitch)
                    : ''}
              </span>
              <span style={{ opacity: 0.45 }}>{pitch}</span>
            </button>
          );
        })}
      </div>

      {/* Note Grid */}
      <div
        ref={gridRef}
        data-testid="piano-roll-grid"
        onMouseDown={handleGridMouseDown}
        style={{
          position: 'relative',
          width: gridWidth,
          height: gridHeight,
          flexShrink: 0,
          backgroundSize: `${pxPerBeat}px ${rowHeight}px`,
          backgroundImage: `
            linear-gradient(to right, rgba(255,255,255,0.07) 1px, transparent 1px),
            linear-gradient(to bottom, rgba(255,255,255,0.05) 1px, transparent 1px)
          `,
          cursor: 'crosshair',
          userSelect: 'none',
        }}
      >
        {/* Bar lines */}
        {Array.from({ length: clip.lengthBars }, (_, barIdx) => (
          <div
            key={barIdx}
            style={{
              position: 'absolute',
              left: barIdx * 4 * pxPerBeat,
              top: 0,
              bottom: 0,
              borderLeft: '1px solid rgba(255,255,255,0.2)',
              pointerEvents: 'none',
            }}
          />
        ))}

        {/* Playhead */}
        {playheadBeat !== null && (
          <div
            style={{
              position: 'absolute',
              left: playheadBeat * pxPerBeat,
              top: 0,
              bottom: 0,
              width: 2,
              background: 'var(--accent-midi)',
              pointerEvents: 'none',
              zIndex: 4,
            }}
          />
        )}

        {/* Notes */}
        {clip.notes.map((n) => {
          const top = (MAX_PITCH - n.pitch) * rowHeight + 1;
          const left = n.startBeat * pxPerBeat;
          const width = Math.max(8, n.durationBeats * pxPerBeat);
          const selected = selectedSet.has(n.id);
          return (
            <div
              key={n.id}
              data-testid={`midi-note-${n.id}`}
              onMouseDown={(e) => {
                e.stopPropagation();
                if (e.shiftKey) {
                  const next = selected
                    ? selectedNoteIds.filter((id) => id !== n.id)
                    : [...selectedNoteIds, n.id];
                  onSelectNoteIds(next);
                  return;
                }
                const activeIds = selected ? selectedNoteIds : [n.id];
                if (!selected) onSelectNoteIds([n.id]);
                useStudioStore.getState().beginTransaction('Move MIDI notes');
                dragRef.current = {
                  kind: 'move',
                  originX: e.clientX,
                  originY: e.clientY,
                  initialPositions: clip.notes
                    .filter((item) => activeIds.includes(item.id))
                    .map((item) => ({
                      id: item.id,
                      startBeat: item.startBeat,
                      pitch: item.pitch,
                    })),
                };
              }}
              style={{
                position: 'absolute',
                top,
                left,
                width,
                height: Math.max(6, rowHeight - 2),
                borderRadius: 3,
                background: selected
                  ? 'var(--accent-midi)'
                  : `rgba(192, 132, 252, ${0.4 + n.velocity * 0.55})`,
                border: selected ? '1px solid #fff' : '1px solid rgba(255,255,255,0.35)',
                boxSizing: 'border-box',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                paddingLeft: 4,
                fontSize: 9,
                color: selected ? '#000' : '#fff',
                overflow: 'hidden',
                cursor: 'grab',
                zIndex: selected ? 3 : 2,
              }}
              title={`${midiToNoteName(n.pitch)} · vel ${Math.round(n.velocity * 127)}`}
            >
              <span style={{ pointerEvents: 'none', whiteSpace: 'nowrap' }}>
                {width > 28 ? midiToNoteName(n.pitch) : ''}
              </span>
              <div
                data-testid={`midi-note-resize-${n.id}`}
                onMouseDown={(e) => {
                  e.stopPropagation();
                  onSelectNoteIds([n.id]);
                  useStudioStore.getState().beginTransaction('Resize MIDI note');
                  dragRef.current = {
                    kind: 'resize',
                    originX: e.clientX,
                    noteId: n.id,
                    initialDur: n.durationBeats,
                    startBeat: n.startBeat,
                  };
                }}
                style={{
                  width: 6,
                  height: '100%',
                  cursor: 'ew-resize',
                  background: 'rgba(255,255,255,0.25)',
                  flexShrink: 0,
                }}
              />
            </div>
          );
        })}

        {/* Marquee selection box */}
        {marqueeRect && (
          <div
            style={{
              position: 'absolute',
              left: marqueeRect.left,
              top: marqueeRect.top,
              width: marqueeRect.width,
              height: marqueeRect.height,
              border: '1px dashed var(--accent-midi)',
              background: 'rgba(192, 132, 252, 0.15)',
              pointerEvents: 'none',
              zIndex: 6,
            }}
          />
        )}
      </div>
    </div>
  );
}
