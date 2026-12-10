import { useState } from 'react';
import { BUILTIN_VOICE_LABELS, SEQ_STEP_COUNT } from '../../audio/dsp/sequencer-helpers.js';
import { sequencerTransport } from '../../audio/engine/sequencer-transport.js';
import { transportEngine } from '../../audio/engine/transport.js';
import { importAudioFiles } from '../import/import-files.js';
import { DRUM_KITS } from './sequencer-kits.js';
import {
  addSequenceRowAction,
  applyDrumKitAction,
  clearSequenceStepsAction,
  createSequenceAction,
  deleteSequenceAction,
  duplicateSequenceAction,
  extendSequenceBarsAction,
  moveSequenceRowAction,
  removeSequenceRowAction,
  renameSequenceAction,
  renameSequenceRowAction,
  selectSequenceAction,
  setSequenceRowSourceAction,
  setSequenceStepAction,
  setSequenceSwingAction,
  updateSequenceRowMixAction,
} from '../../state/actions/sequencer.js';
import {
  MAX_SEQ_ROWS,
  PAD_IDS,
  type BuiltinVoice,
  type DrumKitId,
  type PadId,
  type RowSource,
  type Track,
} from '../../state/schema.js';
import { useStudioStore } from '../../state/store.js';
import {
  auditionSeqRow,
  exportSequenceMidi,
  exportSequenceWav,
  sendSequenceToDaw,
  updateSequenceInDaw,
} from './sequencer-actions.js';

const BUILTIN_VOICES = Object.keys(BUILTIN_VOICE_LABELS) as BuiltinVoice[];

function isStepDown(stepIdx: number): boolean {
  return stepIdx % 4 === 0;
}

interface SequencerViewProps {
  scopedSequenceId?: string;
  trackContext?: Track;
}

export function SequencerView({ scopedSequenceId, trackContext }: SequencerViewProps = {}) {
  const project = useStudioStore((s) => s.project);
  const ui = useStudioStore((s) => s.ui);
  const beginTransaction = useStudioStore((s) => s.beginTransaction);
  const commitTransaction = useStudioStore((s) => s.commitTransaction);
  const seqState = project.sequencer;
  const activeSeq = scopedSequenceId
    ? seqState.sequences[scopedSequenceId]
    : seqState.activeSequenceId
      ? seqState.sequences[seqState.activeSequenceId]
      : Object.values(seqState.sequences)[0];

  const [editingSeqName, setEditingSeqName] = useState(false);
  const [seqNameDraft, setSeqNameDraft] = useState('');
  const [editingRowId, setEditingRowId] = useState<string | null>(null);
  const [rowNameDraft, setRowNameDraft] = useState('');
  const [addKindVoice, setAddKindVoice] = useState<BuiltinVoice>('kick');
  const [placement, setPlacement] = useState<'bar1' | 'playhead'>('bar1');
  const [dropActiveRowId, setDropActiveRowId] = useState<string | null>(null);
  const [addDropActive, setAddDropActive] = useState(false);
  const [pageBar, setPageBar] = useState(0);

  if (!activeSeq) return null;

  const isPlaying = sequencerTransport.isPlaying();
  const sequencesList = Object.values(seqState.sequences);
  const assetsList = Object.values(project.assets);

  const lengthBars = Math.max(1, activeSeq.lengthBars ?? 1);
  const activePageBar = Math.min(pageBar, lengthBars - 1);
  const stepOffset = activePageBar * SEQ_STEP_COUNT;

  const seqRenderAssetIds = new Set(
    assetsList
      .filter(
        (a) =>
          a.origin?.sourceRef?.kind === 'sequence' &&
          a.origin.sourceRef.id === activeSeq.id,
      )
      .map((a) => a.id),
  );
  const hasInDaw = Object.values(project.daw.clips).some((c) => seqRenderAssetIds.has(c.assetId));

  const handleTogglePlay = async () => {
    if (isPlaying) {
      sequencerTransport.stop();
    } else {
      const buses = await transportEngine.getModuleBuses();
      await sequencerTransport.play(buses.moduleBus, buses.metronomeBus);
    }
  };

  const handleDropDataOnRow = (e: React.DragEvent, targetRowId: string | null) => {
    e.preventDefault();
    setDropActiveRowId(null);
    setAddDropActive(false);

    const sliceJson = e.dataTransfer.getData('application/x-synpler-slice');
    let nextSource: RowSource | null = null;
    let suggestedName = '';

    if (sliceJson) {
      try {
        const parsed = JSON.parse(sliceJson) as {
          assetId?: string;
          startSec?: number;
          endSec?: number;
          name?: string;
        };
        if (parsed.assetId && parsed.startSec !== undefined && parsed.endSec !== undefined) {
          const a = project.assets[parsed.assetId];
          nextSource = {
            kind: 'asset',
            assetId: parsed.assetId,
            startSec: parsed.startSec,
            endSec: parsed.endSec,
          };
          suggestedName = parsed.name || a?.name || 'Slice';
        }
      } catch {
        // Ignore malformed drop JSON
      }
    }

    if (!nextSource) {
      const assetId = e.dataTransfer.getData('application/x-synpler-asset');
      if (assetId && project.assets[assetId]) {
        const asset = project.assets[assetId]!;
        nextSource = {
          kind: 'asset',
          assetId,
          startSec: 0,
          endSec: asset.durationSec,
        };
        suggestedName = asset.name;
      }
    }

    if (!nextSource) return;

    if (targetRowId) {
      setSequenceRowSourceAction(activeSeq.id, targetRowId, nextSource, suggestedName);
    } else {
      addSequenceRowAction(activeSeq.id, { name: suggestedName, source: nextSource });
    }
  };

  return (
    <div
      data-testid="sequencer-view"
      style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
    >
      {/* Top Toolbar */}
      <div
        className="studio-card"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          padding: '12px 14px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <strong style={{ color: 'var(--accent-sequencer)' }}>
            {trackContext ? `${trackContext.name} · Drum Sequencer` : 'Sequence:'}
          </strong>
          {!trackContext &&
            (editingSeqName ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  renameSequenceAction(activeSeq.id, seqNameDraft);
                  setEditingSeqName(false);
                }}
              >
                <input
                  type="text"
                  autoFocus
                  data-testid="seq-name-input"
                  value={seqNameDraft}
                  onChange={(e) => setSeqNameDraft(e.target.value)}
                  onBlur={() => {
                    renameSequenceAction(activeSeq.id, seqNameDraft);
                    setEditingSeqName(false);
                  }}
                  style={{ width: 140 }}
                />
              </form>
            ) : (
              <select
                aria-label="Active Sequence"
                data-testid="seq-select"
                value={activeSeq.id}
                onChange={(e) => {
                  if (isPlaying) sequencerTransport.stop();
                  selectSequenceAction(e.target.value);
                }}
              >
                {sequencesList.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            ))}
          {!trackContext && (
            <>
              <button
                type="button"
                data-testid="seq-new-btn"
                onClick={() => createSequenceAction()}
                style={{ fontSize: 12 }}
              >
                + New
              </button>
              <button
                type="button"
                data-testid="seq-rename-btn"
                onClick={() => {
                  setSeqNameDraft(activeSeq.name);
                  setEditingSeqName(true);
                }}
                style={{ fontSize: 12 }}
              >
                Rename
              </button>
              <button
                type="button"
                data-testid="seq-duplicate-btn"
                onClick={() => duplicateSequenceAction(activeSeq.id)}
                style={{ fontSize: 12 }}
              >
                Duplicate
              </button>
              <button
                type="button"
                data-testid="seq-delete-btn"
                onClick={() => {
                  if (isPlaying) sequencerTransport.stop();
                  deleteSequenceAction(activeSeq.id);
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
            data-testid="seq-play-btn"
            onClick={() => void handleTogglePlay()}
            style={{
              borderColor: isPlaying ? 'var(--accent-sequencer)' : undefined,
              color: isPlaying ? 'var(--accent-sequencer)' : undefined,
              minWidth: 68,
            }}
          >
            {isPlaying ? 'Stop' : 'Play'}
          </button>

          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
            <span>Swing {Math.round(activeSeq.swing)}%</span>
            <input
              type="range"
              aria-label="Sequence Swing"
              data-testid="seq-swing-slider"
              min={50}
              max={75}
              step={1}
              value={activeSeq.swing}
              onPointerDown={() => beginTransaction('Adjust sequence swing')}
              onPointerUp={() => commitTransaction()}
              onPointerCancel={() => commitTransaction()}
              onChange={(e) => setSequenceSwingAction(activeSeq.id, Number(e.target.value))}
              style={{ width: 90 }}
            />
          </label>

          <button
            type="button"
            data-testid="seq-clear-btn"
            onClick={() => clearSequenceStepsAction(activeSeq.id)}
            style={{ fontSize: 12 }}
          >
            Clear
          </button>

          <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
            <span>Kit</span>
            <select
              aria-label="Drum Kit"
              data-testid="seq-kit-select"
              value={activeSeq.kitId ?? 'acoustic'}
              onChange={(e) => applyDrumKitAction(activeSeq.id, e.target.value as DrumKitId)}
              style={{ fontSize: 12 }}
            >
              {DRUM_KITS.map((k) => (
                <option key={k.id} value={k.id} title={k.description}>
                  {k.label}
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            data-testid="seq-extend-bar-btn"
            title="Add 1 empty bar to this sequence without duplicating existing hits"
            onClick={() => {
              extendSequenceBarsAction(activeSeq.id, 1);
              setPageBar(lengthBars);
            }}
            style={{ fontSize: 12, borderColor: 'var(--accent-sequencer)' }}
          >
            + Extend 1 Bar ({lengthBars} {lengthBars === 1 ? 'bar' : 'bars'})
          </button>
        </div>
      </div>

      {/* DAW & Export Bar */}
      <div
        className="studio-card"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          padding: '10px 14px',
          fontSize: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span>
            {lengthBars} {lengthBars === 1 ? 'bar' : 'bars'} · {lengthBars * 16} steps · Click: step (0.75) · Shift+click: accent (1.0)
          </span>
          {lengthBars > 1 && (
            <div style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
              {Array.from({ length: lengthBars }, (_, bIdx) => (
                <button
                  key={bIdx}
                  type="button"
                  data-testid={`seq-bar-page-${bIdx}`}
                  onClick={() => setPageBar(bIdx)}
                  style={{
                    fontSize: 11,
                    padding: '2px 7px',
                    borderColor: activePageBar === bIdx ? 'var(--accent-sequencer)' : undefined,
                    color: activePageBar === bIdx ? 'var(--accent-sequencer)' : undefined,
                  }}
                >
                  Bar {bIdx + 1}
                </button>
              ))}
            </div>
          )}
          <span className="mono" style={{ color: 'var(--text-secondary)' }}>
            ({activeSeq.rows.length}/{MAX_SEQ_ROWS} rows)
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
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
                data-testid="seq-send-daw-btn"
                onClick={() => void sendSequenceToDaw(activeSeq.id, placement)}
                style={{ borderColor: 'var(--accent-daw)' }}
              >
                Send to DAW
              </button>
              {hasInDaw && (
                <button
                  type="button"
                  data-testid="seq-update-daw-btn"
                  onClick={() => void updateSequenceInDaw(activeSeq.id)}
                  style={{ borderColor: 'var(--accent-sequencer)' }}
                >
                  Update in DAW
                </button>
              )}
            </>
          )}
          <button
            type="button"
            data-testid="seq-export-wav-btn"
            onClick={() => void exportSequenceWav(activeSeq.id)}
          >
            Export WAV
          </button>
          <button
            type="button"
            data-testid="seq-export-midi-btn"
            onClick={() => exportSequenceMidi(activeSeq.id)}
          >
            Export MIDI
          </button>
        </div>
      </div>

      {/* Step Sequencer Grid */}
      <div
        className="studio-card"
        style={{
          padding: 14,
          overflowX: 'auto',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        {/* Step numbers header */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '360px repeat(16, minmax(26px, 1fr))',
            gap: 4,
            alignItems: 'center',
            paddingBottom: 4,
            borderBottom: '1px solid var(--border-subtle)',
          }}
        >
          <div style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 600 }}>
            ROW / SOURCE / MIXER
          </div>
          {Array.from({ length: SEQ_STEP_COUNT }, (_, sIdx) => {
            const activeCol = ui.sequencerCurrentStep === sIdx;
            return (
              <div
                key={sIdx}
                className="mono"
                data-testid={`seq-step-header-${sIdx}`}
                style={{
                  textAlign: 'center',
                  fontSize: 11,
                  fontWeight: isStepDown(sIdx) || activeCol ? 700 : 400,
                  color: activeCol
                    ? 'var(--accent-sequencer)'
                    : isStepDown(sIdx)
                      ? 'var(--text-primary)'
                      : 'var(--text-muted)',
                  borderBottom: activeCol ? '2px solid var(--accent-sequencer)' : '2px solid transparent',
                }}
              >
                {sIdx + 1}
              </div>
            );
          })}
        </div>

        {/* Rows */}
        {activeSeq.rows.map((row, rowIdx) => {
          const isDropTarget = dropActiveRowId === row.id;
          return (
            <div
              key={row.id}
              data-testid={`seq-row-${rowIdx}`}
              onDragOver={(e) => {
                if (
                  e.dataTransfer.types.includes('application/x-synpler-asset') ||
                  e.dataTransfer.types.includes('application/x-synpler-slice')
                ) {
                  e.preventDefault();
                  setDropActiveRowId(row.id);
                }
              }}
              onDragLeave={() => setDropActiveRowId((cur) => (cur === row.id ? null : cur))}
              onDrop={(e) => handleDropDataOnRow(e, row.id)}
              style={{
                display: 'grid',
                gridTemplateColumns: '360px repeat(16, minmax(26px, 1fr))',
                gap: 4,
                alignItems: 'center',
                padding: '4px 0',
                borderRadius: 'var(--radius-sm)',
                background: isDropTarget ? 'rgba(72, 201, 176, 0.14)' : undefined,
              }}
            >
              {/* Left Row Info + Controls */}
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                  background: 'var(--bg-2)',
                  padding: '6px 8px',
                  borderRadius: 'var(--radius-sm)',
                  border: `1px solid ${row.solo ? 'var(--accent-daw)' : 'var(--border-subtle)'}`,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  {editingRowId === row.id ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        renameSequenceRowAction(activeSeq.id, row.id, rowNameDraft);
                        setEditingRowId(null);
                      }}
                      style={{ flex: 1 }}
                    >
                      <input
                        type="text"
                        autoFocus
                        value={rowNameDraft}
                        onChange={(e) => setRowNameDraft(e.target.value)}
                        onBlur={() => {
                          renameSequenceRowAction(activeSeq.id, row.id, rowNameDraft);
                          setEditingRowId(null);
                        }}
                        style={{ width: '100%', fontSize: 12 }}
                      />
                    </form>
                  ) : (
                    <button
                      type="button"
                      data-testid={`seq-row-audition-${rowIdx}`}
                      onClick={() => void auditionSeqRow(row)}
                      onDoubleClick={() => {
                        setRowNameDraft(row.name);
                        setEditingRowId(row.id);
                      }}
                      title="Click to audition · Double-click to rename"
                      style={{
                        flex: 1,
                        textAlign: 'left',
                        fontWeight: 600,
                        fontSize: 12,
                        padding: '2px 6px',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {row.name}
                    </button>
                  )}

                  <button
                    type="button"
                    aria-label={`Mute ${row.name}`}
                    data-testid={`seq-row-mute-${rowIdx}`}
                    onClick={() =>
                      updateSequenceRowMixAction(activeSeq.id, row.id, { mute: !row.mute })
                    }
                    style={{
                      padding: '1px 6px',
                      fontSize: 10,
                      background: row.mute ? 'var(--status-warn)' : undefined,
                      color: row.mute ? '#000' : undefined,
                    }}
                  >
                    M
                  </button>
                  <button
                    type="button"
                    aria-label={`Solo ${row.name}`}
                    data-testid={`seq-row-solo-${rowIdx}`}
                    onClick={() =>
                      updateSequenceRowMixAction(activeSeq.id, row.id, { solo: !row.solo })
                    }
                    style={{
                      padding: '1px 6px',
                      fontSize: 10,
                      background: row.solo ? 'var(--accent-daw)' : undefined,
                      color: row.solo ? '#000' : undefined,
                    }}
                  >
                    S
                  </button>
                  <button
                    type="button"
                    title="Move row up"
                    disabled={rowIdx === 0}
                    onClick={() => moveSequenceRowAction(activeSeq.id, row.id, -1)}
                    style={{ padding: '1px 5px', fontSize: 10 }}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    title="Move row down"
                    disabled={rowIdx === activeSeq.rows.length - 1}
                    onClick={() => moveSequenceRowAction(activeSeq.id, row.id, 1)}
                    style={{ padding: '1px 5px', fontSize: 10 }}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    title="Remove row"
                    data-testid={`seq-row-remove-${rowIdx}`}
                    onClick={() => removeSequenceRowAction(activeSeq.id, row.id)}
                    style={{ padding: '1px 5px', fontSize: 10 }}
                  >
                    ×
                  </button>
                  <label
                    title="Import custom audio sample into this drum slot"
                    style={{
                      padding: '1px 5px',
                      fontSize: 10,
                      border: '1px solid var(--border-subtle)',
                      borderRadius: 4,
                      cursor: 'pointer',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    + File
                    <input
                      type="file"
                      accept="audio/*"
                      data-testid={`seq-row-import-${rowIdx}`}
                      style={{ display: 'none' }}
                      onChange={(e) => {
                        const files = e.target.files;
                        if (!files || files.length === 0) return;
                        void importAudioFiles(files).then(({ importedIds }) => {
                          const aid = importedIds[0];
                          if (!aid) return;
                          const a = useStudioStore.getState().project.assets[aid];
                          if (!a) return;
                          setSequenceRowSourceAction(
                            activeSeq.id,
                            row.id,
                            { kind: 'asset', assetId: a.id, startSec: 0, endSec: a.durationSec },
                            a.name,
                          );
                        });
                        e.target.value = '';
                      }}
                    />
                  </label>
                </div>

                {/* Source selector */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', fontSize: 11 }}>
                  <select
                    aria-label={`Row ${row.name} source kind`}
                    data-testid={`seq-row-kind-${rowIdx}`}
                    value={row.source.kind}
                    onChange={(e) => {
                      const nextKind = e.target.value;
                      if (nextKind === 'builtin') {
                        setSequenceRowSourceAction(
                          activeSeq.id,
                          row.id,
                          { kind: 'builtin', voice: 'kick', tune: 0, decay: 1 },
                          'Kick',
                        );
                      } else if (nextKind === 'pad') {
                        setSequenceRowSourceAction(
                          activeSeq.id,
                          row.id,
                          { kind: 'pad', padId: 'A1' },
                          'Pad A1',
                        );
                      } else if (nextKind === 'asset' && assetsList[0]) {
                        const first = assetsList[0];
                        setSequenceRowSourceAction(
                          activeSeq.id,
                          row.id,
                          { kind: 'asset', assetId: first.id, startSec: 0, endSec: first.durationSec },
                          first.name,
                        );
                      }
                    }}
                    style={{ fontSize: 11 }}
                  >
                    <option value="builtin">Synth Kit</option>
                    <option value="pad">Sampler Pad</option>
                    <option value="asset" disabled={assetsList.length === 0}>
                      Asset/Slice
                    </option>
                  </select>

                  {row.source.kind === 'builtin' && (
                    <select
                      aria-label={`Row ${row.name} voice`}
                      data-testid={`seq-row-builtin-${rowIdx}`}
                      value={row.source.voice}
                      onChange={(e) => {
                        const voice = e.target.value as BuiltinVoice;
                        setSequenceRowSourceAction(
                          activeSeq.id,
                          row.id,
                          {
                            kind: 'builtin',
                            voice,
                            tune: row.source.kind === 'builtin' ? row.source.tune : 0,
                            decay: row.source.kind === 'builtin' ? row.source.decay : 1,
                          },
                          BUILTIN_VOICE_LABELS[voice],
                        );
                      }}
                      style={{ fontSize: 11 }}
                    >
                      {BUILTIN_VOICES.map((v) => (
                        <option key={v} value={v}>
                          {BUILTIN_VOICE_LABELS[v]}
                        </option>
                      ))}
                    </select>
                  )}

                  {row.source.kind === 'pad' && (
                    <select
                      aria-label={`Row ${row.name} pad`}
                      data-testid={`seq-row-pad-${rowIdx}`}
                      value={row.source.padId}
                      onChange={(e) => {
                        const padId = e.target.value as PadId;
                        const pad = project.sampler.pads[padId];
                        setSequenceRowSourceAction(
                          activeSeq.id,
                          row.id,
                          { kind: 'pad', padId },
                          pad?.name || `Pad ${padId}`,
                        );
                      }}
                      style={{ fontSize: 11 }}
                    >
                      {PAD_IDS.map((pid) => {
                        const p = project.sampler.pads[pid];
                        const hasSrc = Boolean(p?.region || p?.random);
                        return (
                          <option key={pid} value={pid}>
                            {pid}{hasSrc ? ` · ${p?.name || 'loaded'}` : ' (empty)'}
                          </option>
                        );
                      })}
                    </select>
                  )}

                  {row.source.kind === 'asset' && (() => {
                    const srcAsset = project.assets[row.source.assetId];
                    const rowSource = row.source;
                    const slicesForAllAssets = Object.values(project.sampler.slicesByAsset).flat();
                    const matchedSlice = slicesForAllAssets.find(
                      (sl) =>
                        sl.assetId === rowSource.assetId &&
                        Math.abs(sl.startSec - rowSource.startSec) < 0.002 &&
                        Math.abs(sl.endSec - rowSource.endSec) < 0.002,
                    );
                    const selectVal = matchedSlice
                      ? `slice:${matchedSlice.id}`
                      : `asset:${rowSource.assetId}`;
                    const isSubRange =
                      srcAsset !== undefined &&
                      (rowSource.startSec > 0.002 || rowSource.endSec < srcAsset.durationSec - 0.002);

                    return (
                      <>
                        <select
                          aria-label={`Row ${row.name} asset`}
                          data-testid={`seq-row-asset-${rowIdx}`}
                          value={selectVal}
                          onChange={(e) => {
                            const v = e.target.value;
                            if (v.startsWith('slice:')) {
                              const sid = v.slice('slice:'.length);
                              const sl = slicesForAllAssets.find((item) => item.id === sid);
                              if (!sl) return;
                              const a = project.assets[sl.assetId];
                              setSequenceRowSourceAction(
                                activeSeq.id,
                                row.id,
                                {
                                  kind: 'asset',
                                  assetId: sl.assetId,
                                  startSec: sl.startSec,
                                  endSec: sl.endSec,
                                },
                                sl.name || a?.name || 'Slice',
                              );
                            } else {
                              const aid = v.slice('asset:'.length);
                              const asset = project.assets[aid];
                              if (!asset) return;
                              setSequenceRowSourceAction(
                                activeSeq.id,
                                row.id,
                                { kind: 'asset', assetId: asset.id, startSec: 0, endSec: asset.durationSec },
                                asset.name,
                              );
                            }
                          }}
                          style={{ fontSize: 11, maxWidth: 160 }}
                        >
                          <optgroup label="Assets">
                            {assetsList.map((a) => (
                              <option key={a.id} value={`asset:${a.id}`}>
                                {a.name}
                              </option>
                            ))}
                          </optgroup>
                          {slicesForAllAssets.length > 0 && (
                            <optgroup label="Sampler Slices">
                              {slicesForAllAssets.map((sl) => {
                                const aName = project.assets[sl.assetId]?.name ?? 'Asset';
                                return (
                                  <option key={sl.id} value={`slice:${sl.id}`}>
                                    {sl.name || `${aName}`} ({sl.startSec.toFixed(2)}–{sl.endSec.toFixed(2)}s)
                                  </option>
                                );
                              })}
                            </optgroup>
                          )}
                        </select>
                        {isSubRange && srcAsset && (
                          <button
                            type="button"
                            title={`Slice ${rowSource.startSec.toFixed(2)}–${rowSource.endSec.toFixed(2)}s (click for full asset)`}
                            onClick={() =>
                              setSequenceRowSourceAction(
                                activeSeq.id,
                                row.id,
                                {
                                  kind: 'asset',
                                  assetId: srcAsset.id,
                                  startSec: 0,
                                  endSec: srcAsset.durationSec,
                                },
                                srcAsset.name,
                              )
                            }
                            style={{ fontSize: 10, padding: '1px 5px' }}
                          >
                            {rowSource.startSec.toFixed(2)}–{rowSource.endSec.toFixed(2)}s · Full
                          </button>
                        )}
                      </>
                    );
                  })()}
                </div>

                {/* Gain, Pan, and Builtin Tune/Decay */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 10, color: 'var(--text-secondary)' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
                    <span>Lvl</span>
                    <input
                      type="range"
                      aria-label={`${row.name} Level`}
                      min={-36}
                      max={6}
                      step={0.5}
                      value={row.gainDb}
                      onPointerDown={() => beginTransaction('Adjust sequencer row level')}
                      onPointerUp={() => commitTransaction()}
                      onPointerCancel={() => commitTransaction()}
                      onChange={(e) =>
                        updateSequenceRowMixAction(activeSeq.id, row.id, {
                          gainDb: Number(e.target.value),
                        })
                      }
                      style={{ width: 52 }}
                    />
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
                    <span>Pan</span>
                    <input
                      type="range"
                      aria-label={`${row.name} Pan`}
                      min={-1}
                      max={1}
                      step={0.05}
                      value={row.pan}
                      onPointerDown={() => beginTransaction('Adjust sequencer row pan')}
                      onPointerUp={() => commitTransaction()}
                      onPointerCancel={() => commitTransaction()}
                      onChange={(e) =>
                        updateSequenceRowMixAction(activeSeq.id, row.id, {
                          pan: Number(e.target.value),
                        })
                      }
                      style={{ width: 46 }}
                    />
                  </label>

                  {row.source.kind === 'builtin' && (
                    <>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
                        <span>Tune {row.source.tune > 0 ? `+${row.source.tune}` : row.source.tune}</span>
                        <input
                          type="range"
                          aria-label={`${row.name} Tune`}
                          min={-12}
                          max={12}
                          step={1}
                          value={row.source.tune}
                          onPointerDown={() => beginTransaction('Adjust sequencer row tune')}
                          onPointerUp={() => commitTransaction()}
                          onPointerCancel={() => commitTransaction()}
                          onChange={(e) =>
                            updateSequenceRowMixAction(activeSeq.id, row.id, {
                              tune: Number(e.target.value),
                            })
                          }
                          style={{ width: 48 }}
                        />
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
                        <span>Dec {row.source.decay.toFixed(2)}x</span>
                        <input
                          type="range"
                          aria-label={`${row.name} Decay`}
                          min={0.25}
                          max={2}
                          step={0.05}
                          value={row.source.decay}
                          onPointerDown={() => beginTransaction('Adjust sequencer row decay')}
                          onPointerUp={() => commitTransaction()}
                          onPointerCancel={() => commitTransaction()}
                          onChange={(e) =>
                            updateSequenceRowMixAction(activeSeq.id, row.id, {
                              decay: Number(e.target.value),
                            })
                          }
                          style={{ width: 48 }}
                        />
                      </label>
                    </>
                  )}
                </div>
              </div>

              {/* 16 Step Buttons for active bar */}
              {Array.from({ length: SEQ_STEP_COUNT }, (_, localStepIdx) => {
                const stepIdx = stepOffset + localStepIdx;
                const val = row.steps[stepIdx] ?? 0;
                const beatGroupOdd = Math.floor(localStepIdx / 4) % 2 === 1;
                const isNow = ui.sequencerCurrentStep === stepIdx;
                return (
                  <button
                    key={stepIdx}
                    type="button"
                    data-testid={`seq-step-${rowIdx}-${localStepIdx}`}
                    aria-pressed={val > 0}
                    aria-label={`${row.name} bar ${activePageBar + 1} step ${localStepIdx + 1} (${val === 2 ? 'accent' : val === 1 ? 'on' : 'off'})`}
                    onClick={(e) => {
                      const nextVal: 0 | 1 | 2 = e.shiftKey
                        ? val === 2
                          ? 1
                          : 2
                        : val > 0
                          ? 0
                          : 1;
                      setSequenceStepAction(activeSeq.id, row.id, stepIdx, nextVal);
                    }}
                    style={{
                      height: 44,
                      borderRadius: 'var(--radius-sm)',
                      border: isNow
                        ? '2px solid #fff'
                        : val === 2
                          ? '2px solid var(--accent-sequencer)'
                          : `1px solid ${val === 1 ? 'var(--accent-sequencer)' : 'var(--border-subtle)'}`,
                      background:
                        val === 2
                          ? 'var(--accent-sequencer)'
                          : val === 1
                            ? 'rgba(245, 165, 36, 0.45)'
                            : beatGroupOdd
                              ? 'var(--bg-2)'
                              : 'var(--bg-0)',
                      color: val === 2 ? '#000' : 'var(--text-primary)',
                      fontSize: 10,
                      fontWeight: 700,
                      padding: 0,
                    }}
                  >
                    {val === 2 ? 'ACC' : val === 1 ? '●' : ''}
                  </button>
                );
              })}
            </div>
          );
        })}

        {/* Add row & Dropzone footer */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            marginTop: 8,
            flexWrap: 'wrap',
          }}
        >
          <select
            aria-label="New Row Builtin Voice"
            value={addKindVoice}
            onChange={(e) => setAddKindVoice(e.target.value as BuiltinVoice)}
          >
            {BUILTIN_VOICES.map((v) => (
              <option key={v} value={v}>
                {BUILTIN_VOICE_LABELS[v]}
              </option>
            ))}
          </select>
          <button
            type="button"
            data-testid="seq-add-row-btn"
            disabled={activeSeq.rows.length >= MAX_SEQ_ROWS}
            onClick={() =>
              addSequenceRowAction(activeSeq.id, {
                name: BUILTIN_VOICE_LABELS[addKindVoice],
                source: { kind: 'builtin', voice: addKindVoice, tune: 0, decay: 1 },
              })
            }
          >
            + Add Row
          </button>

          <div
            data-testid="seq-dropzone"
            onDragOver={(e) => {
              if (
                e.dataTransfer.types.includes('application/x-synpler-asset') ||
                e.dataTransfer.types.includes('application/x-synpler-slice')
              ) {
                e.preventDefault();
                setAddDropActive(true);
              }
            }}
            onDragLeave={() => setAddDropActive(false)}
            onDrop={(e) => handleDropDataOnRow(e, null)}
            style={{
              flex: 1,
              minWidth: 220,
              padding: '8px 12px',
              borderRadius: 'var(--radius-sm)',
              border: `1px dashed ${addDropActive ? 'var(--accent-sequencer)' : 'var(--border-strong)'}`,
              background: addDropActive ? 'rgba(245, 165, 36, 0.12)' : 'transparent',
              color: 'var(--text-secondary)',
              fontSize: 12,
              textAlign: 'center',
            }}
          >
            Drop a Library asset here to add a custom drum row
          </div>
        </div>
      </div>
    </div>
  );
}
