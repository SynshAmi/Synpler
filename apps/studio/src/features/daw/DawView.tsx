import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useRef, useState } from 'react';
import { shouldIgnoreStudioShortcut } from '../../app/shortcuts.js';
import { snapDawBeat, type DawSnapGrid } from '../../audio/dsp/daw-helpers.js';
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
  addTrackAction,
  deleteTrackAction,
  renameTrackAction,
  setTrackGainAction,
  setTrackPanAction,
  toggleTrackMuteAction,
  toggleTrackSoloAction,
} from '../../state/actions/project.js';
import { MAX_TRACKS, TRACK_COLORS, type AutomationLane, type Clip } from '../../state/schema.js';
import { useStudioStore } from '../../state/store.js';
import { ClipWaveformCanvas } from './ClipWaveformCanvas.js';
import { DawInspector } from './DawInspector.js';
import { ExportMixDialog } from './ExportMixDialog.js';
import { resampleLoopToAsset } from './export-mix.js';

const TRACK_HEIGHTS = { S: 56, M: 82, L: 114 } as const;

export function DawView() {
  const project = useStudioStore((s) => s.project);
  const ui = useStudioStore((s) => s.ui);
  const setUi = useStudioStore((s) => s.setUi);
  const beginTransaction = useStudioStore((s) => s.beginTransaction);
  const commitTransaction = useStudioStore((s) => s.commitTransaction);

  const [pxPerBeat, setPxPerBeat] = useState(24);
  const [snap, setSnap] = useState<DawSnapGrid>('beat');
  const [trackSize, setTrackSize] = useState<'S' | 'M' | 'L'>('M');
  const [renamingTrackId, setRenamingTrackId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteTrackId, setConfirmDeleteTrackId] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [autoParamByTrack, setAutoParamByTrack] = useState<
    Record<string, AutomationLane['param'] | 'off'>
  >({});
  const [resampleNotice, setResampleNotice] = useState<string | null>(null);
  const clipboardRef = useRef<Clip[]>([]);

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
  const totalBars = Math.min(512, Math.max(16, Math.ceil(maxClipBeat / 4)));
  const totalBeats = totalBars * 4;
  const timelineWidthPx = Math.max(800, totalBeats * pxPerBeat);

  // DAW keyboard shortcuts (S split, Ctrl+D duplicate, Ctrl+C/V copy/paste, Delete)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (shouldIgnoreStudioShortcut(e.target)) return;
      const store = useStudioStore.getState();
      if (store.ui.activeTab !== 'daw') return;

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
    const rect = e.currentTarget.getBoundingClientRect();
    const beatAt = (cx: number) => snapDawBeat((cx - rect.left) / pxPerBeat, snap);
    const startB = beatAt(e.clientX);
    let dragged = false;

    const onMove = (me: PointerEvent) => {
      if (Math.abs(me.clientX - e.clientX) > 6) {
        dragged = true;
        const curB = beatAt(me.clientX);
        setDawLoopRegionAction({
          enabled: true,
          startBeat: Math.min(startB, curB),
          endBeat: Math.max(startB, curB) + 0.25,
        });
      }
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (!dragged) {
        transportEngine.seek(startB);
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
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

    beginTransaction(mode === 'move' ? 'Move clip' : 'Trim clip');

    const onMove = (me: PointerEvent) => {
      const dxBeats = (me.clientX - startX) / pxPerBeat;
      if (mode === 'move') {
        const nextBeat = snapDawBeat(origStartBeat + dxBeats, snap);
        moveClipAction(clip.id, nextBeat);
      } else if (mode === 'trim-left') {
        const nextStartBeat = Math.max(0, snapDawBeat(origStartBeat + dxBeats, snap));
        const deltaSec = ((nextStartBeat - origStartBeat) * 60) / project.bpm;
        trimClipAction(clip.id, {
          startBeat: nextStartBeat,
          sourceStartSec: Math.max(0, Math.min(origSourceEnd - 0.02, origSourceStart + deltaSec)),
        });
      } else {
        if (clip.loop) {
          trimClipAction(clip.id, {
            loopLengthBeats: Math.max(0.25, snapDawBeat(origLoopBeats + dxBeats, snap)),
          });
        } else {
          const deltaSec = (dxBeats * 60) / project.bpm;
          trimClipAction(clip.id, {
            sourceEndSec: Math.max(origSourceStart + 0.02, origSourceEnd + deltaSec),
          });
        }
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
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 8,
          background: 'var(--bg-1)',
          border: '1px solid var(--border-subtle)',
          borderRadius: 'var(--radius-md)',
          padding: '8px 12px',
          fontSize: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            data-testid="daw-add-track-btn"
            disabled={tracks.length >= MAX_TRACKS}
            onClick={() => addTrackAction()}
          >
            + Track ({tracks.length}/{MAX_TRACKS})
          </button>

          <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <span>Snap</span>
            <select
              aria-label="Timeline Snap"
              value={snap}
              onChange={(e) => setSnap(e.target.value as DawSnapGrid)}
            >
              <option value="bar">Bar</option>
              <option value="beat">Beat</option>
              <option value="1/8">1/8</option>
              <option value="1/16">1/16</option>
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
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            data-testid="daw-resample-all-btn"
            onClick={() => {
              setResampleNotice(null);
              void resampleLoopToAsset({}).then((res) => {
                if (!res) setResampleNotice('Nothing to resample in the loop region.');
              });
            }}
          >
            Resample Loop
          </button>
          <button
            type="button"
            disabled={!selectedTrackId}
            data-testid="daw-resample-track-btn"
            onClick={() => {
              if (!selectedTrackId) return;
              setResampleNotice(null);
              void resampleLoopToAsset({ onlySelectedTrackId: selectedTrackId }).then((res) => {
                if (!res) setResampleNotice('Selected track has no clips to resample.');
              });
            }}
          >
            Resample Track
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
            background: 'var(--bg-1)',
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
            return (
              <div
                key={track.id}
                data-testid={`daw-track-header-${track.id}`}
                onClick={() => setUi({ selectedTrackId: track.id })}
                style={{
                  height: activeAuto !== 'off' ? rowHeight + 46 : rowHeight,
                  borderBottom: '1px solid var(--border-subtle)',
                  padding: '6px 8px',
                  background: selected ? 'var(--bg-2)' : 'transparent',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  gap: 4,
                  fontSize: 11,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <input
                    type="color"
                    aria-label="Track Color"
                    value={track.color}
                    onChange={(e) => recolorTrackAction(track.id, e.target.value)}
                    style={{ width: 16, height: 16, padding: 0, border: 'none', background: 'none' }}
                  />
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
                    onClick={() => reorderTrackAction(track.id, idx - 1)}
                    style={{ padding: '1px 4px', fontSize: 10 }}
                    title="Move track up"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    disabled={idx === tracks.length - 1}
                    onClick={() => reorderTrackAction(track.id, idx + 1)}
                    style={{ padding: '1px 4px', fontSize: 10 }}
                    title="Move track down"
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    disabled={tracks.length <= 1}
                    onClick={() => {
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
                    onClick={() => toggleTrackMuteAction(track.id)}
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
                    onClick={() => toggleTrackSoloAction(track.id)}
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
                background: 'var(--bg-1)',
                position: 'relative',
                cursor: 'pointer',
              }}
            >
              {project.daw.loopRegion.enabled && (
                <div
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
                />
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
              const activeAuto = autoParamByTrack[track.id] ?? 'off';
              const trackClips = Object.values(project.daw.clips).filter(
                (c) => c.trackId === track.id,
              );
              const autoLane =
                activeAuto !== 'off'
                  ? track.automation.find((l) => l.param === activeAuto)
                  : undefined;

              return (
                <div
                  key={track.id}
                  data-testid={`daw-track-lane-${track.id}`}
                  onDragOver={(e) => {
                    if (e.dataTransfer.types.includes('application/x-synpler-asset')) {
                      e.preventDefault();
                    }
                  }}
                  onDrop={(e) => {
                    const aid = e.dataTransfer.getData('application/x-synpler-asset');
                    if (aid) {
                      e.preventDefault();
                      const rect = e.currentTarget.getBoundingClientRect();
                      const dropBeat = snapDawBeat((e.clientX - rect.left) / pxPerBeat, snap);
                      const cid = placeAssetOnTrackAction(aid, track.id, dropBeat);
                      if (cid) setUi({ selectedClipIds: [cid], selectedTrackId: track.id });
                    }
                  }}
                  style={{
                    height: activeAuto !== 'off' ? rowHeight + 46 : rowHeight,
                    borderBottom: '1px solid var(--border-subtle)',
                    position: 'relative',
                  }}
                >
                  {/* Main Clip Strip */}
                  <div style={{ height: rowHeight, position: 'relative' }}>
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
                              setUi({ selectedClipIds: next, selectedTrackId: track.id });
                            } else {
                              setUi({ selectedClipIds: [clip.id], selectedTrackId: track.id });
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
                            <span>{asset?.name ?? 'Missing'}</span>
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

      {/* Inspector (Clip + FX + Master) */}
      <DawInspector />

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
