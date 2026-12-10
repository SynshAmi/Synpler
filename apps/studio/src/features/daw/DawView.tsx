import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useRef, useState } from 'react';
import { shouldIgnoreStudioShortcut } from '../../app/shortcuts.js';
import {
  computeDawLoopSelection,
  computeSnappedClipTrimLeft,
  computeSnappedClipTrimRight,
  snapDawBeat,
  type DawSnapGrid,
} from '../../audio/dsp/daw-helpers.js';
import { secToBeats } from '../../audio/dsp/time.js';
import { transportEngine } from '../../audio/engine/transport.js';
import {
  deleteAutomationPointAction,
  deleteClipsAction,
  duplicateClipsAction,
  moveClipAction,
  pasteClipsAtBeatAction,
  placeAssetOnTrackAction,
  recolorTrackAction,
  reorderTrackAction,
  setDawLoopRegionAction,
  splitClipAtBeatAction,
  trimClipAction,
  upsertAutomationPointAction,
} from '../../state/actions/daw.js';
import {
  copyPatternClip,
  deletePatternClipAction,
  duplicatePatternClipAction,
  extendPatternClipAction,
  getCopiedPatternClipId,
  mergePatternClipsAction,
  movePatternClipAction,
  pastePatternClipAtBeatAction,
  resizePatternClipAction,
  splitPatternClipAtBeatAction,
  togglePatternClipLoopAction,
} from '../../state/actions/pattern-clips.js';
import {
  addTrackAction,
  deleteTrackAction,
  renameTrackAction,
  setTrackGainAction,
  setTrackPanAction,
  toggleTrackMuteAction,
  toggleTrackSoloAction,
} from '../../state/actions/project.js';
import {
  MAX_TRACKS,
  PAD_IDS,
  TRACK_COLORS,
  type AutomationLane,
  type Clip,
  type TrackKind,
} from '../../state/schema.js';
import { useStudioStore } from '../../state/store.js';
import { ClipWaveformCanvas } from './ClipWaveformCanvas.js';
import { ExportMixDialog } from './ExportMixDialog.js';
import { resampleLoopToAsset } from './export-mix.js';

const TRACK_HEIGHTS = { S: 56, M: 82, L: 114 } as const;

const TRACK_TYPE_META: Record<
  TrackKind,
  { badge: string; label: string; subtitle: string; color: string }
> = {
  audio: {
    badge: 'AUDIO',
    label: 'Audio Track',
    subtitle: 'Recorded or imported audio clips',
    color: 'var(--accent-lab)',
  },
  instrument: {
    badge: 'INST',
    label: 'Instrument Track',
    subtitle: 'Piano or synth with Piano Roll MIDI',
    color: 'var(--accent-midi)',
  },
  sequencer: {
    badge: 'DRUMS',
    label: 'Drum Sequencer Track',
    subtitle: 'Step grid & drum kit',
    color: 'var(--accent-sequencer)',
  },
  sampler: {
    badge: 'SAMPLER',
    label: 'Sampler Track',
    subtitle: 'Pad-based sampler chops',
    color: 'var(--accent-sampler)',
  },
};

const TRACK_KINDS: TrackKind[] = ['audio', 'instrument', 'sequencer', 'sampler'];

export function DawView() {
  const project = useStudioStore((s) => s.project);
  const ui = useStudioStore((s) => s.ui);
  const setUi = useStudioStore((s) => s.setUi);
  const beginTransaction = useStudioStore((s) => s.beginTransaction);
  const commitTransaction = useStudioStore((s) => s.commitTransaction);

  const [pxPerBeat, setPxPerBeat] = useState(24);
  const [snap, setSnap] = useState<DawSnapGrid>('beat');
  const [loopSnapEnabled, setLoopSnapEnabled] = useState(true);
  const [trackSize, setTrackSize] = useState<'S' | 'M' | 'L'>('M');
  const [renamingTrackId, setRenamingTrackId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteTrackId, setConfirmDeleteTrackId] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [autoParamByTrack, setAutoParamByTrack] = useState<
    Record<string, AutomationLane['param'] | 'off'>
  >({});
  const [selectedPatternClipIds, setSelectedPatternClipIds] = useState<string[]>([]);
  const [resampleNotice, setResampleNotice] = useState<string | null>(null);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const addMenuRef = useRef<HTMLDivElement | null>(null);
  const clipboardRef = useRef<Clip[]>([]);

  useEffect(() => {
    if (!addMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (addMenuRef.current && !addMenuRef.current.contains(e.target as Node)) {
        setAddMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [addMenuOpen]);

  const rowHeight = TRACK_HEIGHTS[trackSize];
  const tracks = project.daw.trackOrder
    .map((id) => project.daw.tracks[id])
    .filter((t): t is NonNullable<typeof t> => Boolean(t));

  // Determine timeline span cleanly up to 512 bars
  let maxClipBeat = 32 * 4;
  for (const c of Object.values(project.daw.clips)) {
    const durBeats =
      c.loop && c.loopLengthBeats !== undefined
        ? c.loopLengthBeats
        : secToBeats(Math.max(0.05, c.sourceEndSec - c.sourceStartSec), project.bpm);
    maxClipBeat = Math.max(maxClipBeat, c.startBeat + durBeats + 16);
  }
  for (const pc of Object.values(project.daw.patternClips ?? {})) {
    maxClipBeat = Math.max(maxClipBeat, pc.startBeat + pc.durationBeats + 16);
  }
  const totalBars = Math.min(512, Math.max(16, Math.ceil(maxClipBeat / 4)));
  const totalBeats = totalBars * 4;
  const timelineWidthPx = Math.max(800, totalBeats * pxPerBeat);

  // DAW keyboard shortcuts (S split, Ctrl+D duplicate, Ctrl+C/V copy/paste, Delete)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (shouldIgnoreStudioShortcut(e.target)) return;
      const store = useStudioStore.getState();
      const activeTrack = store.ui.selectedTrackId
        ? store.project.daw.tracks[store.ui.selectedTrackId]
        : undefined;
      if (
        store.ui.bottomEditorOpen &&
        store.ui.bottomEditorMode === 'editor' &&
        activeTrack?.kind === 'instrument'
      ) {
        return;
      }

      const mod = e.ctrlKey || e.metaKey;
      const selIds = store.ui.selectedClipIds;

      if (!mod && !e.altKey && e.code === 'KeyS') {
        e.preventDefault();
        for (const cid of selIds) {
          splitClipAtBeatAction(cid, store.ui.transportBeat);
        }
        return;
      }

      if (mod && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        const dup = duplicateClipsAction(selIds);
        if (dup.length > 0) setUi({ selectedClipIds: dup });
        return;
      }

      if (mod && e.key.toLowerCase() === 'c') {
        clipboardRef.current = selIds
          .map((id) => store.project.daw.clips[id])
          .filter((c): c is Clip => Boolean(c));
        return;
      }

      if (mod && e.key.toLowerCase() === 'v') {
        if (clipboardRef.current.length > 0) {
          e.preventDefault();
          const pasted = pasteClipsAtBeatAction(
            clipboardRef.current,
            store.ui.transportBeat,
            store.ui.selectedTrackId,
          );
          if (pasted.length > 0) setUi({ selectedClipIds: pasted });
        }
        return;
      }

      if (e.code === 'Delete' || e.code === 'Backspace') {
        if (selIds.length > 0) {
          e.preventDefault();
          deleteClipsAction(selIds);
          setUi({ selectedClipIds: [] });
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setUi]);

  const handleRulerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const rawBeatAt = (cx: number) => Math.max(0, (cx - rect.left) / pxPerBeat);
    const startRaw = rawBeatAt(e.clientX);
    let dragged = false;

    const onMove = (me: PointerEvent) => {
      if (Math.abs(me.clientX - e.clientX) > 6) {
        dragged = true;
        const curRaw = rawBeatAt(me.clientX);
        const sel = computeDawLoopSelection({
          anchorBeatRaw: startRaw,
          currentBeatRaw: curRaw,
          snap,
          loopSnapEnabled,
        });
        setDawLoopRegionAction({
          enabled: true,
          startBeat: sel.startBeat,
          endBeat: sel.endBeat,
        });
      }
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (!dragged) {
        const clickBeat = loopSnapEnabled
          ? snapDawBeat(startRaw, snap)
          : snapDawBeat(startRaw, 'off');
        transportEngine.seek(clickBeat);
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const handleLoopEdgeDrag = (edge: 'left' | 'right', e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const rulerEl = e.currentTarget.closest('[data-testid="daw-ruler"]');
    if (!rulerEl) return;
    const rect = rulerEl.getBoundingClientRect();
    const effectiveSnap: DawSnapGrid = loopSnapEnabled ? (snap === 'off' ? 'beat' : snap) : 'off';
    const minStep = effectiveSnap === 'bar' ? 4 : effectiveSnap === 'beat' ? 1 : 0.25;
    const fixedStart = project.daw.loopRegion.startBeat;
    const fixedEnd = project.daw.loopRegion.endBeat;

    const onMove = (me: PointerEvent) => {
      const rawBeat = Math.max(0, (me.clientX - rect.left) / pxPerBeat);
      const targetBeat = snapDawBeat(rawBeat, effectiveSnap);
      if (edge === 'left') {
        const nextStart = Math.min(Math.max(0, fixedEnd - minStep), targetBeat);
        setDawLoopRegionAction({ startBeat: nextStart, endBeat: fixedEnd });
      } else {
        const nextEnd = Math.max(fixedStart + minStep, targetBeat);
        setDawLoopRegionAction({ startBeat: fixedStart, endBeat: nextEnd });
      }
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

  const handleClipDrag = (
    clip: Clip,
    mode: 'move' | 'trim-left' | 'trim-right',
    e: React.PointerEvent,
  ) => {
    e.stopPropagation();
    const startX = e.clientX;
    const origStartBeat = clip.startBeat;
    const origSourceStart = clip.sourceStartSec;
    const origSourceEnd = clip.sourceEndSec;
    const origLoopBeats =
      clip.loopLengthBeats ??
      secToBeats(Math.max(0.05, clip.sourceEndSec - clip.sourceStartSec), project.bpm);
    const assetDurationSec = project.assets[clip.assetId]?.durationSec;

    beginTransaction(mode === 'move' ? 'Move clip' : 'Trim clip');

    const onMove = (me: PointerEvent) => {
      const dxBeats = (me.clientX - startX) / pxPerBeat;
      if (mode === 'move') {
        const nextBeat = snapDawBeat(origStartBeat + dxBeats, snap);
        moveClipAction(clip.id, nextBeat);
      } else if (mode === 'trim-left') {
        const res = computeSnappedClipTrimLeft({
          origStartBeat,
          origSourceStartSec: origSourceStart,
          origSourceEndSec: origSourceEnd,
          dxBeats,
          bpm: project.bpm,
          snap,
          loop: clip.loop,
        });
        trimClipAction(clip.id, res);
      } else {
        const res = computeSnappedClipTrimRight({
          origStartBeat,
          origSourceStartSec: origSourceStart,
          origSourceEndSec: origSourceEnd,
          origLoopLengthBeats: origLoopBeats,
          assetDurationSec,
          dxBeats,
          bpm: project.bpm,
          snap,
          loop: clip.loop,
        });
        trimClipAction(clip.id, res);
      }
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      commitTransaction();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const selectedTrackId = ui.selectedTrackId ?? tracks[0]?.id;
  const trackToDeleteCount = confirmDeleteTrackId
    ? Object.values(project.daw.clips).filter((c) => c.trackId === confirmDeleteTrackId).length
    : 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }} data-testid="daw-view">
      {/* Toolbar */}
      <div
        className="studio-card"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 8,
          padding: '10px 14px',
          fontSize: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div ref={addMenuRef} style={{ position: 'relative' }}>
            <button
              type="button"
              className="btn-pill btn-compact btn-primary"
              data-testid="daw-add-track-btn"
              disabled={tracks.length >= MAX_TRACKS}
              onClick={() => setAddMenuOpen((o) => !o)}
            >
              + Add Track ({tracks.length}/{MAX_TRACKS})
            </button>

            {addMenuOpen && (
              <div className="add-track-popover" data-testid="add-track-popover">
                <div
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    color: 'var(--text-secondary)',
                    padding: '4px 8px',
                  }}
                >
                  Add track
                </div>
                {TRACK_KINDS.map((kind) => {
                  const meta = TRACK_TYPE_META[kind];
                  return (
                    <button
                      key={kind}
                      type="button"
                      className="add-track-option"
                      data-testid={`add-track-${kind}`}
                      onClick={() => {
                        addTrackAction(undefined, kind);
                        setAddMenuOpen(false);
                      }}
                    >
                      <span
                        className="status-dot"
                        style={{
                          width: 8,
                          height: 8,
                          background: meta.color,
                        }}
                      />
                      <span style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                        <span style={{ fontWeight: 600, fontSize: 12.5 }}>{meta.label}</span>
                        <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                          {meta.subtitle}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <span>Snap</span>
            <select
              aria-label="Timeline Snap"
              data-testid="daw-snap-select"
              value={snap}
              onChange={(e) => setSnap(e.target.value as DawSnapGrid)}
            >
              <option value="bar">Bar</option>
              <option value="beat">Beat</option>
              <option value="off">Off</option>
            </select>
          </label>

          <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <span>Height</span>
            <select
              aria-label="Track Height"
              value={trackSize}
              onChange={(e) => setTrackSize(e.target.value as 'S' | 'M' | 'L')}
            >
              <option value="S">S</option>
              <option value="M">M</option>
              <option value="L">L</option>
            </select>
          </label>

          <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <span>Zoom</span>
            <input
              type="range"
              aria-label="Timeline Zoom"
              min={4}
              max={128}
              step={2}
              value={pxPerBeat}
              onChange={(e) => setPxPerBeat(Number(e.target.value))}
            />
          </label>

          <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <input
              type="checkbox"
              data-testid="daw-loop-region-checkbox"
              checked={project.daw.loopRegion.enabled}
              onChange={(e) => setDawLoopRegionAction({ enabled: e.target.checked })}
            />
            <span>
              Loop ({project.daw.loopRegion.startBeat.toFixed(1)}–{project.daw.loopRegion.endBeat.toFixed(1)} b)
            </span>
          </label>

          <label
            style={{ display: 'flex', alignItems: 'center', gap: 4 }}
            title="Snap loop start and end selection to bar/beat grid"
          >
            <input
              type="checkbox"
              data-testid="daw-loop-snap-checkbox"
              checked={loopSnapEnabled}
              onChange={(e) => setLoopSnapEnabled(e.target.checked)}
            />
            <span>Loop Snap</span>
          </label>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            data-testid="daw-resample-all-btn"
            title="Render the active loop region to a new audio file in Library"
            onClick={() => {
              setResampleNotice(null);
              void resampleLoopToAsset({}).then((res) => {
                if (!res) setResampleNotice('Nothing to bounce in the loop region.');
              });
            }}
          >
            Bounce Loop
          </button>
          <button
            type="button"
            disabled={!selectedTrackId}
            data-testid="daw-resample-track-btn"
            title="Render the selected track to a new audio file in Library"
            onClick={() => {
              if (!selectedTrackId) return;
              setResampleNotice(null);
              void resampleLoopToAsset({ onlySelectedTrackId: selectedTrackId }).then((res) => {
                if (!res) setResampleNotice('Selected track has no clips to bounce.');
              });
            }}
          >
            Bounce Track
          </button>
          <button
            type="button"
            data-testid="daw-export-mix-btn"
            onClick={() => setExportOpen(true)}
            style={{ borderColor: 'var(--accent-daw)' }}
          >
            Export Mix…
          </button>
        </div>
      </div>

      {selectedPatternClipIds.length > 0 && (() => {
        const primaryId = selectedPatternClipIds[0]!;
        const primaryPc = project.daw.patternClips?.[primaryId];
        if (!primaryPc) return null;
        const canMerge =
          selectedPatternClipIds.length === 2 &&
          (() => {
            const b = project.daw.patternClips?.[selectedPatternClipIds[1]!];
            return Boolean(b && b.trackId === primaryPc.trackId && b.kind === primaryPc.kind);
          })();
        return (
          <div
            data-testid="daw-pattern-toolbar"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: 6,
              padding: '6px 10px',
              background: 'var(--bg-2)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-sm)',
              fontSize: 12,
            }}
          >
            <strong style={{ fontSize: 11.5, color: 'var(--accent-midi)' }}>Pattern Clip</strong>
            <button
              type="button"
              data-testid="pattern-loop-btn"
              onClick={() => togglePatternClipLoopAction(primaryPc.id)}
              style={{
                fontSize: 11,
                padding: '3px 8px',
                borderColor: primaryPc.loop ? 'var(--accent-midi)' : undefined,
                color: primaryPc.loop ? 'var(--accent-midi)' : undefined,
              }}
            >
              {primaryPc.loop ? 'Loop: ON' : 'Loop'}
            </button>
            <button
              type="button"
              data-testid="pattern-extend-btn"
              title="Add 1 empty bar to this pattern without duplicating existing notes/hits"
              onClick={() => extendPatternClipAction(primaryPc.id, 1)}
              style={{ fontSize: 11, padding: '3px 8px' }}
            >
              + Extend 1 Bar
            </button>
            <button
              type="button"
              data-testid="pattern-split-btn"
              onClick={() => {
                const res = splitPatternClipAtBeatAction(primaryPc.id, ui.transportBeat);
                if (res) setSelectedPatternClipIds([res[0], res[1]]);
              }}
              style={{ fontSize: 11, padding: '3px 8px' }}
            >
              Split at Playhead
            </button>
            <button
              type="button"
              data-testid="pattern-merge-btn"
              disabled={!canMerge}
              title="Shift+click 2 compatible patterns on the same track to merge"
              onClick={() => {
                if (!canMerge) return;
                const merged = mergePatternClipsAction(
                  selectedPatternClipIds[0]!,
                  selectedPatternClipIds[1]!,
                );
                if (merged) setSelectedPatternClipIds([merged]);
              }}
              style={{ fontSize: 11, padding: '3px 8px' }}
            >
              Merge (2)
            </button>
            <button
              type="button"
              data-testid="pattern-copy-btn"
              onClick={() => copyPatternClip(primaryPc.id)}
              style={{ fontSize: 11, padding: '3px 8px' }}
            >
              Copy
            </button>
            <button
              type="button"
              data-testid="pattern-paste-btn"
              disabled={!getCopiedPatternClipId()}
              onClick={() => {
                const pasted = pastePatternClipAtBeatAction(primaryPc.trackId, ui.transportBeat);
                if (pasted) setSelectedPatternClipIds([pasted]);
              }}
              style={{ fontSize: 11, padding: '3px 8px' }}
            >
              Paste
            </button>
            <button
              type="button"
              data-testid="pattern-dup-btn"
              onClick={() => {
                const dup = duplicatePatternClipAction(primaryPc.id);
                if (dup) setSelectedPatternClipIds([dup]);
              }}
              style={{ fontSize: 11, padding: '3px 8px' }}
            >
              Duplicate
            </button>
            <button
              type="button"
              data-testid="pattern-delete-btn"
              onClick={() => {
                deletePatternClipAction(primaryPc.id);
                setSelectedPatternClipIds([]);
              }}
              style={{ fontSize: 11, padding: '3px 8px', color: 'var(--status-err)' }}
            >
              Delete
            </button>
          </div>
        );
      })()}

      {resampleNotice && (
        <div
          data-testid="daw-resample-notice"
          style={{
            fontSize: 12,
            color: 'var(--status-warn)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            padding: '4px 8px',
            background: 'rgba(245, 165, 36, 0.12)',
            borderRadius: 'var(--radius-sm)',
          }}
        >
          <span>{resampleNotice}</span>
          <button
            type="button"
            onClick={() => setResampleNotice(null)}
            style={{ fontSize: 10, padding: '1px 5px' }}
          >
            ×
          </button>
        </div>
      )}

      {/* Arrangement Grid (Headers + Scrollable Lanes) */}
      <div
        style={{
          display: 'flex',
          border: '1px solid var(--border-subtle)',
          borderRadius: 'var(--radius-md)',
          background: 'var(--bg-0)',
          overflow: 'hidden',
        }}
      >
        {/* Fixed Left Track Headers */}
        <div
          style={{
            width: 245,
            flexShrink: 0,
            borderRight: '1px solid var(--border-subtle)',
            background: 'var(--bg-2)',
          }}
        >
          <div
            style={{
              height: 28,
              borderBottom: '1px solid var(--border-subtle)',
              display: 'flex',
              alignItems: 'center',
              padding: '0 10px',
              fontSize: 11,
              color: 'var(--text-secondary)',
            }}
          >
            Tracks
          </div>

          {tracks.map((track, idx) => {
            const selected = selectedTrackId === track.id;
            const activeAuto = autoParamByTrack[track.id] ?? 'off';
            const kind: TrackKind = track.kind ?? 'audio';
            const kindMeta = TRACK_TYPE_META[kind];
            return (
              <div
                key={track.id}
                data-testid={`daw-track-header-${track.id}`}
                onClick={() =>
                  setUi({
                    selectedTrackId: track.id,
                    bottomEditorOpen: true,
                  })
                }
                style={{
                  height: activeAuto !== 'off' ? rowHeight + 46 : rowHeight,
                  borderBottom: '1px solid var(--border-subtle)',
                  borderLeft: `3px solid ${track.color}`,
                  padding: '6px 8px',
                  background: selected ? 'rgba(255, 255, 255, 0.05)' : 'transparent',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  gap: 4,
                  fontSize: 11,
                  cursor: 'pointer',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <input
                    type="color"
                    aria-label="Track Color"
                    value={track.color}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => recolorTrackAction(track.id, e.target.value)}
                    style={{ width: 12, height: 12, padding: 0, border: 'none', background: 'none', flexShrink: 0 }}
                  />
                  <span
                    className="badge-chip"
                    data-testid={`track-kind-badge-${track.id}`}
                    style={{
                      fontSize: 9.5,
                      borderRadius: 'var(--radius-sm)',
                      padding: '1px 5px',
                      color: kindMeta.color,
                      borderColor: 'var(--border-subtle)',
                      background: 'var(--bg-0)',
                    }}
                  >
                    {kindMeta.badge}
                  </span>
                  {renamingTrackId === track.id ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        renameTrackAction(track.id, renameDraft);
                        setRenamingTrackId(null);
                      }}
                      style={{ flex: 1 }}
                    >
                      <input
                        type="text"
                        value={renameDraft}
                        onChange={(e) => setRenameDraft(e.target.value)}
                        onBlur={() => {
                          renameTrackAction(track.id, renameDraft);
                          setRenamingTrackId(null);
                        }}
                        autoFocus
                        style={{ width: '100%', fontSize: 11 }}
                      />
                    </form>
                  ) : (
                    <span
                      onDoubleClick={() => {
                        setRenameDraft(track.name);
                        setRenamingTrackId(track.id);
                      }}
                      style={{
                        flex: 1,
                        fontWeight: 600,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                      title="Double-click to rename"
                    >
                      {track.name}
                    </span>
                  )}

                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={(e) => {
                      e.stopPropagation();
                      reorderTrackAction(track.id, idx - 1);
                    }}
                    style={{ padding: '1px 4px', fontSize: 10 }}
                    title="Move track up"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    disabled={idx === tracks.length - 1}
                    onClick={(e) => {
                      e.stopPropagation();
                      reorderTrackAction(track.id, idx + 1);
                    }}
                    style={{ padding: '1px 4px', fontSize: 10 }}
                    title="Move track down"
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    disabled={tracks.length <= 1}
                    onClick={(e) => {
                      e.stopPropagation();
                      const count = Object.values(project.daw.clips).filter(
                        (c) => c.trackId === track.id,
                      ).length;
                      if (count > 0) setConfirmDeleteTrackId(track.id);
                      else deleteTrackAction(track.id);
                    }}
                    style={{ padding: '1px 5px', fontSize: 10, color: 'var(--status-err)' }}
                    title="Delete track"
                  >
                    ×
                  </button>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <button
                    type="button"
                    data-testid={`track-mute-${track.id}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleTrackMuteAction(track.id);
                    }}
                    style={{
                      padding: '1px 5px',
                      fontSize: 10,
                      background: track.mute ? 'var(--status-warn)' : undefined,
                      color: track.mute ? '#000' : undefined,
                    }}
                  >
                    M
                  </button>
                  <button
                    type="button"
                    data-testid={`track-solo-${track.id}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleTrackSoloAction(track.id);
                    }}
                    style={{
                      padding: '1px 5px',
                      fontSize: 10,
                      background: track.solo ? 'var(--accent-daw)' : undefined,
                      color: track.solo ? '#000' : undefined,
                    }}
                  >
                    S
                  </button>

                  <input
                    type="range"
                    aria-label="Track Gain"
                    min={-60}
                    max={12}
                    step={0.5}
                    value={track.gainDb}
                    onPointerDown={() => beginTransaction('Adjust track volume')}
                    onPointerUp={() => commitTransaction()}
                    onChange={(e) => setTrackGainAction(track.id, Number(e.target.value))}
                    style={{ flex: 1, minWidth: 50 }}
                  />

                  <input
                    type="range"
                    aria-label="Track Pan"
                    min={-1}
                    max={1}
                    step={0.05}
                    value={track.pan}
                    onPointerDown={() => beginTransaction('Adjust track pan')}
                    onPointerUp={() => commitTransaction()}
                    onChange={(e) => setTrackPanAction(track.id, Number(e.target.value))}
                    style={{ width: 48 }}
                  />

                  <select
                    aria-label="Automation Lane"
                    value={activeAuto}
                    onChange={(e) =>
                      setAutoParamByTrack((m) => ({
                        ...m,
                        [track.id]: e.target.value as AutomationLane['param'] | 'off',
                      }))
                    }
                    style={{ fontSize: 10, padding: '1px 3px' }}
                  >
                    <option value="off">Auto</option>
                    <option value="gain">Vol</option>
                    <option value="pan">Pan</option>
                    <option value="filterFreq">Cutoff</option>
                  </select>
                </div>
              </div>
            );
          })}
        </div>

        {/* Scrollable Right Timeline Canvas */}
        <div style={{ flex: 1, overflowX: 'auto', position: 'relative' }}>
          <div style={{ width: timelineWidthPx, position: 'relative' }}>
            {/* Ruler */}
            <div
              data-testid="daw-ruler"
              onPointerDown={handleRulerPointerDown}
              style={{
                height: 28,
                borderBottom: '1px solid var(--border-subtle)',
                background: 'var(--bg-2)',
                position: 'relative',
                cursor: 'pointer',
                userSelect: 'none',
                touchAction: 'none',
              }}
            >
              {project.daw.loopRegion.enabled && (
                <div
                  data-testid="daw-loop-overlay"
                  style={{
                    position: 'absolute',
                    left: project.daw.loopRegion.startBeat * pxPerBeat,
                    width:
                      (project.daw.loopRegion.endBeat - project.daw.loopRegion.startBeat) *
                      pxPerBeat,
                    top: 0,
                    bottom: 0,
                    background: 'rgba(91, 141, 239, 0.25)',
                    borderLeft: '2px solid var(--accent-daw)',
                    borderRight: '2px solid var(--accent-daw)',
                    pointerEvents: 'none',
                  }}
                >
                  <div
                    data-testid="daw-loop-handle-left"
                    title="Drag to resize loop start"
                    onPointerDown={(e) => handleLoopEdgeDrag('left', e)}
                    style={{
                      position: 'absolute',
                      left: -4,
                      top: 0,
                      bottom: 0,
                      width: 8,
                      cursor: 'ew-resize',
                      pointerEvents: 'auto',
                    }}
                  />
                  <div
                    data-testid="daw-loop-handle-right"
                    title="Drag to resize loop end"
                    onPointerDown={(e) => handleLoopEdgeDrag('right', e)}
                    style={{
                      position: 'absolute',
                      right: -4,
                      top: 0,
                      bottom: 0,
                      width: 8,
                      cursor: 'ew-resize',
                      pointerEvents: 'auto',
                    }}
                  />
                </div>
              )}
              {Array.from({ length: totalBars }, (_, barIdx) => (
                <div
                  key={barIdx}
                  className="mono"
                  style={{
                    position: 'absolute',
                    left: barIdx * 4 * pxPerBeat,
                    top: 0,
                    bottom: 0,
                    borderLeft: '1px solid var(--border-strong)',
                    paddingLeft: 4,
                    fontSize: 10,
                    color: 'var(--text-secondary)',
                    pointerEvents: 'none',
                  }}
                >
                  {barIdx + 1}
                </div>
              ))}
            </div>

            {/* Playhead line */}
            <div
              style={{
                position: 'absolute',
                left: ui.transportBeat * pxPerBeat,
                top: 0,
                bottom: 0,
                width: 2,
                background: '#e9edf5',
                zIndex: 20,
                pointerEvents: 'none',
              }}
            />

            {/* Track Lanes */}
            {tracks.map((track) => {
              const kind: TrackKind = track.kind ?? 'audio';
              const activeAuto = autoParamByTrack[track.id] ?? 'off';
              const trackClips = Object.values(project.daw.clips).filter(
                (c) => c.trackId === track.id,
              );
              const trackPatternClips = Object.values(project.daw.patternClips ?? {}).filter(
                (pc) => pc.trackId === track.id,
              );
              const autoLane =
                activeAuto !== 'off'
                  ? track.automation.find((l) => l.param === activeAuto)
                  : undefined;
              const linkedMidi = track.midiClipId ? project.midi.clips[track.midiClipId] : undefined;
              const linkedSeq = track.sequenceId ? project.sequencer.sequences[track.sequenceId] : undefined;
              const samplerSource = track.samplerSourceAssetId
                ? project.assets[track.samplerSourceAssetId]
                : undefined;
              const populatedPadsCount = PAD_IDS.filter(
                (pid) => Boolean(project.sampler.pads[pid]?.region || project.sampler.pads[pid]?.random),
              ).length;

              return (
                <div
                  key={track.id}
                  data-testid={`daw-track-lane-${track.id}`}
                  onClick={() => {
                    if (kind !== 'audio' || trackClips.length === 0) {
                      setUi({ selectedTrackId: track.id, bottomEditorOpen: true });
                    }
                  }}
                  onDragOver={(e) => {
                    if (kind === 'audio' && e.dataTransfer.types.includes('application/x-synpler-asset')) {
                      e.preventDefault();
                    }
                  }}
                  onDrop={(e) => {
                    if (kind !== 'audio') return;
                    const aid = e.dataTransfer.getData('application/x-synpler-asset');
                    if (aid) {
                      e.preventDefault();
                      const rect = e.currentTarget.getBoundingClientRect();
                      const dropBeat = snapDawBeat((e.clientX - rect.left) / pxPerBeat, snap);
                      const cid = placeAssetOnTrackAction(aid, track.id, dropBeat);
                      if (cid) {
                        setUi({
                          selectedClipIds: [cid],
                          selectedTrackId: track.id,
                          selectedAssetId: aid,
                          bottomEditorOpen: true,
                        });
                      }
                    }
                  }}
                  style={{
                    height: activeAuto !== 'off' ? rowHeight + 46 : rowHeight,
                    borderBottom: '1px solid var(--border-subtle)',
                    position: 'relative',
                    background:
                      selectedTrackId === track.id ? 'rgba(255, 255, 255, 0.02)' : undefined,
                  }}
                >
                  {/* Main Clip Strip */}
                  <div style={{ height: rowHeight, position: 'relative' }}>
                    {kind === 'audio' && trackClips.length === 0 && (
                      <div
                        style={{
                          position: 'absolute',
                          inset: '6px 12px',
                          border: '1px dashed rgba(255,255,255,0.1)',
                          borderRadius: 6,
                          display: 'flex',
                          alignItems: 'center',
                          paddingLeft: 12,
                          fontSize: 11.5,
                          color: 'var(--text-muted)',
                          cursor: 'pointer',
                        }}
                      >
                        Drop audio here or click to load in editor
                      </div>
                    )}

                    {trackPatternClips.map((pc) => {
                      const patSelected = selectedPatternClipIds.includes(pc.id);
                      const mc = pc.kind === 'midi' ? project.midi.clips[pc.refId] : undefined;
                      const seq = pc.kind === 'sequence' ? project.sequencer.sequences[pc.refId] : undefined;
                      const baseBeats =
                        pc.kind === 'midi'
                          ? Math.max(4, (mc?.lengthBars ?? 1) * 4)
                          : Math.max(4, (seq?.lengthBars ?? 1) * 4);
                      const wPx = Math.max(48, pc.durationBeats * pxPerBeat);
                      const cycleCount = pc.loop ? Math.max(1, Math.ceil(pc.durationBeats / baseBeats)) : 1;
                      const headerBg =
                        pc.kind === 'midi' ? (track.instrument === 'sampler' ? '#ff5634' : track.color) : track.color;
                      return (
                        <div
                          key={pc.id}
                          data-testid={`daw-pattern-clip-${pc.id}`}
                          onPointerDown={(e) => {
                            if (e.altKey) {
                              e.stopPropagation();
                              const rect = e.currentTarget.parentElement!.getBoundingClientRect();
                              const splitB = snapDawBeat((e.clientX - rect.left) / pxPerBeat, snap);
                              const res = splitPatternClipAtBeatAction(pc.id, splitB);
                              if (res) setSelectedPatternClipIds([res[0], res[1]]);
                              return;
                            }
                            e.stopPropagation();
                            setUi({
                              selectedTrackId: track.id,
                              selectedClipIds: [],
                              bottomEditorOpen: true,
                            });
                            if (pc.kind === 'midi' && mc) {
                              useStudioStore.getState().mutateProjectSilent((d) => {
                                d.midi.activeClipId = mc.id;
                              });
                            } else if (pc.kind === 'sequence' && seq) {
                              useStudioStore.getState().mutateProjectSilent((d) => {
                                d.sequencer.activeSequenceId = seq.id;
                              });
                            }
                            setSelectedPatternClipIds((prev) =>
                              e.shiftKey
                                ? prev.includes(pc.id)
                                  ? prev.filter((x) => x !== pc.id)
                                  : [...prev, pc.id].slice(-2)
                                : [pc.id],
                            );

                            const startX = e.clientX;
                            const origStart = pc.startBeat;
                            beginTransaction('Move pattern clip');
                            const onMove = (me: PointerEvent) => {
                              const dxBeats = (me.clientX - startX) / pxPerBeat;
                              movePatternClipAction(pc.id, snapDawBeat(origStart + dxBeats, snap));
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
                          }}
                          style={{
                            position: 'absolute',
                            left: pc.startBeat * pxPerBeat,
                            top: 4,
                            width: wPx,
                            height: rowHeight - 8,
                            background:
                              pc.kind === 'midi' ? 'rgba(34, 197, 94, 0.12)' : 'rgba(168, 85, 247, 0.12)',
                            border: `1.5px solid ${patSelected ? '#fff' : headerBg}`,
                            borderRadius: 6,
                            display: 'flex',
                            flexDirection: 'column',
                            justifyContent: 'space-between',
                            overflow: 'hidden',
                            cursor: 'grab',
                          }}
                        >
                          <div
                            style={{
                              height: 18,
                              background: headerBg,
                              color: '#07110b',
                              fontSize: 10.5,
                              fontWeight: 700,
                              padding: '0 8px',
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              gap: 6,
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                            }}
                          >
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                              {pc.kind === 'midi'
                                ? `${mc?.name ?? 'MIDI'} (${track.instrument ?? mc?.instrument ?? 'piano'})`
                                : `${seq?.name ?? 'Drums'} (${seq?.rows.length ?? 0}r)`}
                            </span>
                            <span>
                              {pc.loop ? 'LOOP · ' : ''}
                              {Math.round((pc.durationBeats / 4) * 10) / 10}b
                            </span>
                          </div>

                          <div style={{ flex: 1, position: 'relative', overflow: 'hidden' }}>
                            {pc.loop &&
                              Array.from({ length: Math.max(0, cycleCount - 1) }, (_, idx) => (
                                <div
                                  key={idx}
                                  style={{
                                    position: 'absolute',
                                    left: (idx + 1) * baseBeats * pxPerBeat,
                                    top: 0,
                                    bottom: 0,
                                    borderLeft: '1px dashed rgba(255,255,255,0.3)',
                                    pointerEvents: 'none',
                                  }}
                                />
                              ))}
                            {pc.kind === 'midi' &&
                              mc &&
                              Array.from({ length: cycleCount }, (_, cIdx) =>
                                mc.notes.slice(0, 48).map((n) => {
                                  const absB = cIdx * baseBeats + n.startBeat;
                                  if (absB >= pc.durationBeats) return null;
                                  const normPitch = Math.max(0, Math.min(1, (n.pitch - 36) / 48));
                                  return (
                                    <span
                                      key={`${cIdx}:${n.id}`}
                                      style={{
                                        position: 'absolute',
                                        left: absB * pxPerBeat,
                                        width: Math.max(4, n.durationBeats * pxPerBeat),
                                        bottom: `${12 + normPitch * 72}%`,
                                        height: 3,
                                        borderRadius: 2,
                                        background: '#86efac',
                                      }}
                                    />
                                  );
                                }),
                              )}
                          </div>

                          {/* Right resize handle */}
                          <div
                            data-testid={`daw-pattern-resize-${pc.id}`}
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              const startX = e.clientX;
                              const origDur = pc.durationBeats;
                              beginTransaction('Resize pattern clip');
                              const onMove = (me: PointerEvent) => {
                                const dxBeats = (me.clientX - startX) / pxPerBeat;
                                const nextDur = Math.max(
                                  0.25,
                                  snapDawBeat(origDur + dxBeats, snap),
                                );
                                resizePatternClipAction(pc.id, nextDur);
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
                            }}
                            style={{
                              position: 'absolute',
                              right: 0,
                              top: 0,
                              bottom: 0,
                              width: 8,
                              cursor: 'ew-resize',
                              background: 'rgba(255,255,255,0.14)',
                            }}
                          />
                        </div>
                      );
                    })}

                    {kind === 'instrument' && trackPatternClips.length === 0 && (
                      <div
                        data-testid={`instrument-lane-strip-${track.id}`}
                        style={{
                          position: 'absolute',
                          left: 0,
                          top: 4,
                          width: Math.max(120, (linkedMidi?.lengthBars ?? 2) * 4 * pxPerBeat),
                          height: rowHeight - 8,
                          background: 'rgba(34, 197, 94, 0.1)',
                          border: `1.5px solid ${selectedTrackId === track.id ? '#fff' : track.color}`,
                          borderRadius: 6,
                          display: 'flex',
                          flexDirection: 'column',
                          justifyContent: 'space-between',
                          overflow: 'hidden',
                          cursor: 'pointer',
                        }}
                      >
                        <div
                          style={{
                            height: 18,
                            background: track.color,
                            color: '#07140c',
                            fontSize: 10.5,
                            fontWeight: 700,
                            padding: '0 8px',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 6,
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                          }}
                        >
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {track.instrument === 'synth' ? 'Poly Synth' : 'Grand Piano'} ·{' '}
                            {linkedMidi?.notes.length ?? 0} notes
                          </span>
                          <span>{linkedMidi?.lengthBars ?? 2}b</span>
                        </div>
                        <div
                          style={{
                            flex: 1,
                            position: 'relative',
                            padding: '3px 6px',
                            fontSize: 10.5,
                            color: 'var(--text-secondary)',
                          }}
                        >
                          {linkedMidi && linkedMidi.notes.length > 0 ? (
                            linkedMidi.notes.slice(0, 64).map((n) => {
                              const totalB = Math.max(4, linkedMidi.lengthBars * 4);
                              const normPitch = Math.max(0, Math.min(1, (n.pitch - 36) / 48));
                              return (
                                <span
                                  key={n.id}
                                  style={{
                                    position: 'absolute',
                                    left: `${(n.startBeat / totalB) * 100}%`,
                                    width: `${Math.max(1.5, (n.durationBeats / totalB) * 100)}%`,
                                    bottom: `${12 + normPitch * 72}%`,
                                    height: 3,
                                    borderRadius: 2,
                                    background: '#86efac',
                                  }}
                                />
                              );
                            })
                          ) : (
                            <span>Click to compose notes in Piano Roll</span>
                          )}
                        </div>
                      </div>
                    )}

                    {kind === 'sequencer' && trackPatternClips.length === 0 && (
                      <div
                        data-testid={`sequencer-lane-strip-${track.id}`}
                        style={{
                          position: 'absolute',
                          left: 0,
                          top: 4,
                          width: Math.max(120, 4 * pxPerBeat),
                          height: rowHeight - 8,
                          background: 'rgba(168, 85, 247, 0.12)',
                          border: `1.5px solid ${selectedTrackId === track.id ? '#fff' : track.color}`,
                          borderRadius: 6,
                          display: 'flex',
                          flexDirection: 'column',
                          justifyContent: 'space-between',
                          overflow: 'hidden',
                          cursor: 'pointer',
                        }}
                      >
                        <div
                          style={{
                            height: 18,
                            background: track.color,
                            color: '#130522',
                            fontSize: 10.5,
                            fontWeight: 700,
                            padding: '0 8px',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 6,
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                          }}
                        >
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            Drums · {linkedSeq?.rows.length ?? 0}r
                          </span>
                          <span>
                            {linkedSeq
                              ? linkedSeq.rows.reduce(
                                  (sum, r) => sum + r.steps.filter((s) => s > 0).length,
                                  0,
                                )
                              : 0}
                            s
                          </span>
                        </div>
                        <div
                          style={{
                            flex: 1,
                            display: 'grid',
                            gridTemplateColumns: 'repeat(16, 1fr)',
                            gap: 2,
                            padding: '5px 8px',
                            alignItems: 'center',
                          }}
                        >
                          {Array.from({ length: 16 }, (_, stepIdx) => {
                            const hasHit = linkedSeq?.rows.some((r) => r.steps[stepIdx]! > 0);
                            return (
                              <span
                                key={stepIdx}
                                style={{
                                  height: hasHit ? '75%' : '30%',
                                  borderRadius: 2,
                                  background: hasHit ? '#ddb7ff' : 'rgba(255,255,255,0.08)',
                                }}
                              />
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {kind === 'sampler' && (
                      <div
                        data-testid={`sampler-lane-strip-${track.id}`}
                        style={{
                          position: 'absolute',
                          left: 0,
                          top: 4,
                          width: Math.max(160, 8 * pxPerBeat),
                          height: rowHeight - 8,
                          background: 'rgba(255, 86, 52, 0.12)',
                          border: `1.5px solid ${selectedTrackId === track.id ? '#fff' : track.color}`,
                          borderRadius: 6,
                          display: 'flex',
                          flexDirection: 'column',
                          justifyContent: 'space-between',
                          overflow: 'hidden',
                          cursor: 'pointer',
                        }}
                      >
                        <div
                          style={{
                            height: 18,
                            background: track.color,
                            color: '#210700',
                            fontSize: 10.5,
                            fontWeight: 700,
                            padding: '0 8px',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                          }}
                        >
                          <span>{samplerSource ? samplerSource.name : 'Sampler Track'}</span>
                          <span>{populatedPadsCount}/64 pads</span>
                        </div>
                        <div
                          style={{
                            flex: 1,
                            display: 'flex',
                            alignItems: 'center',
                            padding: '0 8px',
                            fontSize: 10.5,
                            color: 'var(--text-secondary)',
                          }}
                        >
                          {samplerSource
                            ? 'Click to slice & trigger pads in Sampler editor'
                            : 'Click to load a sample & assign chops to pads'}
                        </div>
                      </div>
                    )}

                    {trackClips.map((clip) => {
                      const asset = project.assets[clip.assetId];
                      const durSec = Math.max(0.05, clip.sourceEndSec - clip.sourceStartSec);
                      const durBeats =
                        clip.loop && clip.loopLengthBeats !== undefined
                          ? clip.loopLengthBeats
                          : secToBeats(durSec, project.bpm);
                      const wPx = Math.max(12, durBeats * pxPerBeat);
                      const selected = ui.selectedClipIds.includes(clip.id);

                      return (
                        <div
                          key={clip.id}
                          data-testid={`daw-clip-${clip.id}`}
                          onPointerDown={(e) => {
                            if (e.altKey) {
                              e.stopPropagation();
                              const rect = e.currentTarget.parentElement!.getBoundingClientRect();
                              const splitB = snapDawBeat((e.clientX - rect.left) / pxPerBeat, snap);
                              splitClipAtBeatAction(clip.id, splitB);
                              return;
                            }
                            if (e.shiftKey) {
                              const next = selected
                                ? ui.selectedClipIds.filter((x) => x !== clip.id)
                                : [...ui.selectedClipIds, clip.id];
                              setUi({
                                selectedClipIds: next,
                                selectedTrackId: track.id,
                                selectedAssetId: clip.assetId,
                                bottomEditorOpen: true,
                              });
                            } else {
                              setUi({
                                selectedClipIds: [clip.id],
                                selectedTrackId: track.id,
                                selectedAssetId: clip.assetId,
                                bottomEditorOpen: true,
                              });
                            }
                            handleClipDrag(clip, 'move', e);
                          }}
                          style={{
                            position: 'absolute',
                            left: clip.startBeat * pxPerBeat,
                            top: 4,
                            width: wPx,
                            height: rowHeight - 8,
                            background: 'var(--bg-2)',
                            border: `1.5px solid ${selected ? '#fff' : track.color}`,
                            borderRadius: 4,
                            overflow: 'hidden',
                            cursor: 'grab',
                            display: 'flex',
                            flexDirection: 'column',
                          }}
                        >
                          <div
                            style={{
                              height: 16,
                              background: track.color,
                              color: '#0b0d12',
                              fontSize: 10,
                              fontWeight: 700,
                              padding: '0 6px',
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                            }}
                          >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
                              <span
                                draggable
                                data-testid={`daw-drag-sampler-${clip.id}`}
                                title="Drag clip into Sampler"
                                onPointerDown={(e) => e.stopPropagation()}
                                onDragStart={(e) => {
                                  e.stopPropagation();
                                  e.dataTransfer.effectAllowed = 'copy';
                                  e.dataTransfer.setData(
                                    'application/x-synpler-clip',
                                    JSON.stringify({
                                      clipId: clip.id,
                                      assetId: clip.assetId,
                                      startSec: clip.sourceStartSec,
                                      endSec: clip.sourceEndSec,
                                      name: asset?.name ?? 'Clip',
                                    }),
                                  );
                                  e.dataTransfer.setData('application/x-synpler-asset', clip.assetId);
                                }}
                                style={{
                                  cursor: 'grab',
                                  padding: '0 3px',
                                  borderRadius: 2,
                                  background: 'rgba(0,0,0,0.22)',
                                  fontSize: 9,
                                  lineHeight: '12px',
                                }}
                              >
                                ⋮⋮
                              </span>
                              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                {asset?.name ?? 'Missing'}
                              </span>
                            </span>
                            {clip.loop && <span>⟳</span>}
                          </div>

                          <div style={{ flex: 1, position: 'relative' }}>
                            {asset && (
                              <ClipWaveformCanvas
                                projectId={project.id}
                                assetId={asset.id}
                                durationSec={asset.durationSec}
                                sourceStartSec={clip.sourceStartSec}
                                sourceEndSec={clip.sourceEndSec}
                                reverse={clip.reverse}
                                widthPx={wPx}
                                heightPx={rowHeight - 24}
                                color={track.color}
                              />
                            )}
                          </div>

                          {/* Trim handles */}
                          <div
                            data-testid={`daw-trim-left-${clip.id}`}
                            onPointerDown={(e) => handleClipDrag(clip, 'trim-left', e)}
                            style={{
                              position: 'absolute',
                              left: 0,
                              top: 0,
                              bottom: 0,
                              width: 6,
                              cursor: 'ew-resize',
                            }}
                          />
                          <div
                            data-testid={`daw-trim-right-${clip.id}`}
                            onPointerDown={(e) => handleClipDrag(clip, 'trim-right', e)}
                            style={{
                              position: 'absolute',
                              right: 0,
                              top: 0,
                              bottom: 0,
                              width: 6,
                              cursor: 'ew-resize',
                            }}
                          />
                        </div>
                      );
                    })}
                  </div>

                  {/* Optional Automation Lane */}
                  {activeAuto !== 'off' && (
                    <div
                      data-testid={`daw-auto-lane-${track.id}-${activeAuto}`}
                      onClick={(e) => {
                        const rect = e.currentTarget.getBoundingClientRect();
                        const beat = snapDawBeat((e.clientX - rect.left) / pxPerBeat, snap);
                        const normY = 1 - Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
                        let val = normY;
                        if (activeAuto === 'gain') val = -60 + normY * 72;
                        else if (activeAuto === 'pan') val = -1 + normY * 2;
                        else val = 20 * Math.pow(1000, normY);
                        upsertAutomationPointAction(
                          track.id,
                          activeAuto,
                          beat,
                          Math.round(val * 100) / 100,
                        );
                      }}
                      style={{
                        height: 46,
                        background: 'rgba(91, 141, 239, 0.08)',
                        borderTop: '1px dashed var(--border-subtle)',
                        position: 'relative',
                        cursor: 'crosshair',
                      }}
                    >
                      {(autoLane?.points ?? []).map((pt, pIdx) => {
                        let norm = 0.5;
                        if (activeAuto === 'gain') norm = (pt.value + 60) / 72;
                        else if (activeAuto === 'pan') norm = (pt.value + 1) / 2;
                        else norm = Math.log(Math.max(20, pt.value) / 20) / Math.log(1000);
                        const topPx = (1 - Math.max(0, Math.min(1, norm))) * 38;
                        return (
                          <button
                            key={`${pt.beat}-${pIdx}`}
                            type="button"
                            title={`${pt.value} @ beat ${pt.beat} (click to remove)`}
                            onClick={(e) => {
                              e.stopPropagation();
                              deleteAutomationPointAction(track.id, activeAuto, pIdx);
                            }}
                            style={{
                              position: 'absolute',
                              left: pt.beat * pxPerBeat - 4,
                              top: topPx,
                              width: 8,
                              height: 8,
                              padding: 0,
                              borderRadius: '50%',
                              background: TRACK_COLORS[0],
                              border: '1px solid #fff',
                            }}
                          />
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <ExportMixDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        hasLoopRegion={project.daw.loopRegion.endBeat > project.daw.loopRegion.startBeat}
      />

      {/* Delete non-empty track confirmation */}
      <Dialog.Root
        open={Boolean(confirmDeleteTrackId)}
        onOpenChange={(o) => !o && setConfirmDeleteTrackId(null)}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="dialog-content">
            <Dialog.Title style={{ margin: '0 0 10px' }}>Delete track?</Dialog.Title>
            <p style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
              This track contains {trackToDeleteCount} clip(s). Deleting it removes those clips too.
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <Dialog.Close asChild>
                <button type="button">Cancel</button>
              </Dialog.Close>
              <button
                type="button"
                style={{ borderColor: 'var(--status-err)', color: 'var(--status-err)' }}
                onClick={() => {
                  if (confirmDeleteTrackId) deleteTrackAction(confirmDeleteTrackId);
                  setConfirmDeleteTrackId(null);
                }}
              >
                Delete Track
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
