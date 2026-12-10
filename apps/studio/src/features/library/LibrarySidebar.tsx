import * as Dialog from '@radix-ui/react-dialog';
import { useRef, useState } from 'react';
import { formatDuration } from '../../audio/dsp/time.js';
import { transportEngine } from '../../audio/engine/transport.js';
import { sendAssetToNewTrackAction } from '../../state/actions/daw.js';
import {
  deleteAssetAction,
  findAssetReferences,
  keepAssetFromInboxAction,
  openAssetInAudioTrackAction,
  openAssetInSamplerTrackAction,
  renameAssetAction,
} from '../../state/actions/project.js';
import type { Asset } from '../../state/schema.js';
import { useStudioStore } from '../../state/store.js';
import { PauseIcon, PlayIcon, SearchIcon, UploadIcon } from '../../ui/Icons.js';
import { downloadAssetOriginal, importAudioFiles } from '../import/import-files.js';
import { ExtractMidiDialog } from '../midi/ExtractMidiDialog.js';

export function LibrarySidebar() {
  const project = useStudioStore((s) => s.project);
  const ui = useStudioStore((s) => s.ui);
  const setUi = useStudioStore((s) => s.setUi);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [midiExtractAsset, setMidiExtractAsset] = useState<Asset | null>(null);

  if (!ui.sidebarOpen) return null;

  const query = ui.librarySearch.trim().toLowerCase();
  const allAssets = Object.values(project.assets)
    .filter((a) => !query || a.name.toLowerCase().includes(query))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  const inboxAssets = allAssets.filter((a) => a.inbox);
  const audioAssets = allAssets.filter(
    (a) => !a.inbox && (a.kind === 'capture' || a.kind === 'import' || a.kind === 'crop'),
  );
  const stemAssets = allAssets.filter((a) => a.kind === 'stem');
  const renderAssets = allAssets.filter(
    (a) => a.kind === 'render' || a.kind === 'resample' || a.kind === 'tempo-match',
  );

  const handleImport = async (files: File[] | FileList | null) => {
    if (!files || files.length === 0) return;
    setUi({ importError: undefined });
    const res = await importAudioFiles(files);
    if (res.errors.length > 0) {
      setUi({ importError: res.errors.map((e) => e.userMessage).join('\n') });
    }
  };

  const requestDelete = (assetId: string) => {
    const refs = findAssetReferences(project, assetId);
    if (refs.totalReferences > 0) {
      setDeleteConfirmId(assetId);
    } else {
      deleteAssetAction(assetId);
    }
  };

  const renderAssetRow = (asset: Asset) => {
    const selected = ui.selectedAssetId === asset.id;
    const playing = ui.previewAssetId === asset.id;
    const isStem = asset.kind === 'stem';
    return (
      <div
        key={asset.id}
        data-testid={`asset-item-${asset.id}`}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData('application/x-synpler-asset', asset.id);
        }}
        style={{
          padding: '9px 10px',
          background: selected ? 'var(--bg-4)' : 'var(--bg-3)',
          border: `1px solid ${selected ? 'var(--accent-lab)' : 'var(--border-subtle)'}`,
          borderRadius: 'var(--radius-md)',
          display: 'flex',
          flexDirection: 'column',
          gap: 7,
          boxShadow: selected
            ? '0 0 0 1px rgba(45,212,255,0.22), 0 4px 12px rgba(0,0,0,0.28)'
            : 'inset 0 1px 0 rgba(255,255,255,0.04)',
          transition: 'border-color 0.14s ease, background 0.14s ease',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            aria-label={playing ? 'Stop' : 'Play'}
            onClick={() =>
              playing
                ? transportEngine.stopPreview()
                : void transportEngine.previewAsset(project.id, asset)
            }
            className={playing ? 'btn-cyan' : undefined}
            style={{
              width: 26,
              height: 26,
              padding: 0,
              borderRadius: 'var(--radius-pill)',
              flexShrink: 0,
              background: playing ? 'rgba(45,212,255,0.2)' : 'var(--bg-0)',
              borderColor: playing ? 'var(--accent-lab)' : 'var(--border-subtle)',
              color: playing ? 'var(--accent-lab)' : 'var(--text-primary)',
            }}
          >
            {playing ? <PauseIcon size={10} /> : <PlayIcon size={10} />}
          </button>

          {renamingId === asset.id ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                renameAssetAction(asset.id, renameDraft);
                setRenamingId(null);
              }}
              style={{ flex: 1 }}
            >
              <input
                type="text"
                value={renameDraft}
                onChange={(e) => setRenameDraft(e.target.value)}
                onBlur={() => {
                  renameAssetAction(asset.id, renameDraft);
                  setRenamingId(null);
                }}
                autoFocus
                style={{ width: '100%', padding: '3px 7px' }}
              />
            </form>
          ) : (
            <button
              type="button"
              onClick={() => openAssetInAudioTrackAction(asset.id)}
              style={{
                background: 'transparent',
                border: 'none',
                boxShadow: 'none',
                padding: 0,
                justifyContent: 'flex-start',
                textAlign: 'left',
                fontWeight: 600,
                fontSize: 12.5,
                flex: 1,
                minWidth: 0,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                display: 'block',
              }}
              title={asset.name}
            >
              {asset.name}
            </button>
          )}
        </div>

        {/* Metadata chips */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
            <span
              className="badge-chip"
              style={{
                fontSize: 10,
                padding: '1px 7px',
                background: isStem ? 'var(--accent-sequencer-soft)' : 'rgba(255,255,255,0.05)',
                color: isStem ? '#ddb7ff' : 'var(--text-secondary)',
              }}
            >
              {asset.kind}
              {asset.inbox ? ' · New' : ''}
              {asset.origin?.capture?.silent ? ' · Silent' : ''}
            </span>
            {asset.analysis?.bpm && (
              <span
                className="badge-chip mono"
                style={{
                  fontSize: 10,
                  padding: '1px 7px',
                  background: 'var(--accent-lab-soft)',
                  color: '#7ee7ff',
                  borderColor: 'rgba(45,212,255,0.28)',
                }}
              >
                {Math.round(asset.analysis.bpm)} BPM
              </span>
            )}
            {asset.analysis?.key && (
              <span
                className="badge-chip"
                style={{
                  fontSize: 10,
                  padding: '1px 7px',
                  background: 'var(--accent-sequencer-soft)',
                  color: '#ddb7ff',
                  borderColor: 'rgba(183,109,255,0.28)',
                }}
              >
                {asset.analysis.key}
              </span>
            )}
          </div>
          <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            {formatDuration(asset.durationSec)}
          </span>
        </div>

        {/* Quick actions */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {asset.inbox ? (
            <>
              <button
                type="button"
                className="btn-compact btn-cyan"
                style={{ fontSize: 11, padding: '3px 8px' }}
                onClick={() => {
                  keepAssetFromInboxAction(asset.id);
                  openAssetInAudioTrackAction(asset.id);
                }}
              >
                Open now
              </button>
              <button
                type="button"
                className="btn-compact"
                style={{ fontSize: 11, padding: '3px 8px' }}
                onClick={() => keepAssetFromInboxAction(asset.id)}
              >
                Keep
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                style={{ fontSize: 11, padding: '3px 7px' }}
                onClick={() => {
                  setRenamingId(asset.id);
                  setRenameDraft(asset.name);
                }}
              >
                Rename
              </button>
              <button
                type="button"
                style={{ fontSize: 11, padding: '3px 7px' }}
                onClick={() => void downloadAssetOriginal(project.id, asset)}
              >
                Download
              </button>
              <button
                type="button"
                style={{
                  fontSize: 11,
                  padding: '3px 7px',
                  borderColor: 'rgba(255,86,52,0.35)',
                  color: '#ffb4a4',
                }}
                title="Load into Sampler track"
                onClick={() => openAssetInSamplerTrackAction(asset.id)}
              >
                To Sampler
              </button>
              <button
                type="button"
                style={{
                  fontSize: 11,
                  padding: '3px 7px',
                  borderColor: 'rgba(245,158,11,0.35)',
                  color: '#fcd34d',
                }}
                title="Add to new Audio track at playhead"
                onClick={() => {
                  const cid = sendAssetToNewTrackAction(asset.id, ui.transportBeat);
                  if (cid) {
                    const clip = useStudioStore.getState().project.daw.clips[cid];
                    setUi({
                      selectedTrackId: clip?.trackId,
                      selectedClipIds: [cid],
                      selectedAssetId: asset.id,
                      bottomEditorOpen: true,
                      bottomEditorMode: 'editor',
                    });
                  }
                }}
              >
                To DAW
              </button>
              <button
                type="button"
                style={{
                  fontSize: 11,
                  padding: '3px 7px',
                  borderColor: 'rgba(34,197,94,0.35)',
                  color: '#86efac',
                }}
                title="Extract MIDI notes via Basic Pitch"
                onClick={() => setMidiExtractAsset(asset)}
              >
                MIDI
              </button>
            </>
          )}
          <button
            type="button"
            style={{ fontSize: 11, padding: '3px 7px', color: 'var(--text-secondary)' }}
            onClick={() => requestDelete(asset.id)}
          >
            {asset.inbox ? 'Discard' : 'Delete'}
          </button>
        </div>
      </div>
    );
  };

  const deleteRefs = deleteConfirmId ? findAssetReferences(project, deleteConfirmId) : null;

  return (
    <aside className="sidebar" data-testid="library-sidebar">
      <div
        style={{
          padding: 12,
          borderBottom: '1px solid var(--border-subtle)',
          display: 'flex',
          flexDirection: 'column',
          gap: 9,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div style={{ fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 14 }}>
              Sound Library
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              Samples, captures & stems
            </div>
          </div>
          <span className="badge-chip mono">{allAssets.length}</span>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="audio/*,.wav,.mp3,.flac,.ogg,.opus,.m4a,.aac"
          style={{ display: 'none' }}
          data-testid="import-file-input"
          onChange={(e) => {
            const selected = e.target.files ? Array.from(e.target.files) : [];
            e.target.value = '';
            void handleImport(selected);
          }}
        />
        <button
          type="button"
          className="btn-pill btn-primary"
          onClick={() => fileInputRef.current?.click()}
          style={{ width: '100%', padding: '8px 14px' }}
          data-testid="import-btn"
        >
          <UploadIcon size={14} />
          <span>+ Import Audio</span>
        </button>

        <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
          <SearchIcon
            size={13}
            style={{ position: 'absolute', left: 10, color: 'var(--text-muted)', pointerEvents: 'none' }}
          />
          <input
            type="search"
            placeholder="Search library..."
            value={ui.librarySearch}
            onChange={(e) => setUi({ librarySearch: e.target.value })}
            style={{ width: '100%', paddingLeft: 30, borderRadius: 'var(--radius-pill)' }}
          />
        </div>

        {ui.importError && (
          <div
            data-testid="import-error"
            style={{
              color: '#fca5a5',
              background: 'rgba(239,68,68,0.12)',
              border: '1px solid rgba(239,68,68,0.35)',
              borderRadius: 'var(--radius-md)',
              padding: '8px 10px',
              fontSize: 12,
              whiteSpace: 'pre-wrap',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'flex-start',
              gap: 6,
            }}
          >
            <span>{ui.importError}</span>
            <button
              type="button"
              aria-label="Dismiss import error"
              onClick={() => setUi({ importError: undefined })}
              style={{ fontSize: 10, padding: '1px 6px', flexShrink: 0 }}
            >
              ×
            </button>
          </div>
        )}
      </div>

      <div style={{ flex: 1, overflow: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 16 }}>
        {inboxAssets.length > 0 && (
          <section>
            <div
              style={{
                fontSize: 11,
                fontWeight: 700,
                letterSpacing: 0.6,
                textTransform: 'uppercase',
                color: 'var(--accent-primary)',
                marginBottom: 8,
              }}
            >
              Captures inbox ({inboxAssets.length})
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              {inboxAssets.map(renderAssetRow)}
            </div>
          </section>
        )}

        <section>
          <div
            style={{
              fontSize: 11,
              fontWeight: 700,
              letterSpacing: 0.6,
              textTransform: 'uppercase',
              color: 'var(--text-secondary)',
              marginBottom: 8,
            }}
          >
            Audio ({audioAssets.length})
          </div>
          {audioAssets.length === 0 ? (
            <div
              className="studio-well"
              style={{ fontSize: 12, color: 'var(--text-muted)', padding: 12, lineHeight: 1.5 }}
            >
              Drop WAV/MP3/FLAC/OGG/M4A files anywhere in Synpler or click Import Audio.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              {audioAssets.map(renderAssetRow)}
            </div>
          )}
        </section>

        {stemAssets.length > 0 && (
          <section data-testid="library-stems-section">
            <div
              style={{
                fontSize: 11,
                fontWeight: 700,
                letterSpacing: 0.6,
                textTransform: 'uppercase',
                color: '#ddb7ff',
                marginBottom: 8,
              }}
            >
              Stems ({stemAssets.length})
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {(() => {
                const groups = new Map<string, Asset[]>();
                for (const stem of stemAssets) {
                  const key = stem.origin?.parentAssetId ?? '__ungrouped__';
                  const list = groups.get(key) ?? [];
                  list.push(stem);
                  groups.set(key, list);
                }
                return Array.from(groups.entries()).map(([parentId, items]) => {
                  const parentAsset = project.assets[parentId];
                  return (
                    <div
                      key={parentId}
                      data-testid={`stem-group-${parentId}`}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                        paddingLeft: 8,
                        borderLeft: '2px solid var(--accent-sequencer)',
                      }}
                    >
                      <div
                        style={{
                          fontSize: 11,
                          fontWeight: 600,
                          color: 'var(--text-secondary)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                        title={parentAsset?.name ?? 'Source Stems'}
                      >
                        From: {parentAsset?.name ?? 'Unknown source'}
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                        {items.map(renderAssetRow)}
                      </div>
                    </div>
                  );
                });
              })()}
            </div>
          </section>
        )}

        {renderAssets.length > 0 && (
          <section>
            <div
              style={{
                fontSize: 11,
                fontWeight: 700,
                letterSpacing: 0.6,
                textTransform: 'uppercase',
                color: 'var(--text-secondary)',
                marginBottom: 8,
              }}
            >
              Renders ({renderAssets.length})
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              {renderAssets.map(renderAssetRow)}
            </div>
          </section>
        )}
      </div>

      {midiExtractAsset && (
        <ExtractMidiDialog
          open={true}
          onOpenChange={(o) => {
            if (!o) setMidiExtractAsset(null);
          }}
          asset={midiExtractAsset}
        />
      )}

      <Dialog.Root open={deleteConfirmId !== null} onOpenChange={(o) => !o && setDeleteConfirmId(null)}>
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="dialog-content" style={{ width: 420 }}>
            <Dialog.Title style={{ margin: '0 0 8px', fontSize: 17, fontFamily: 'var(--font-display)' }}>
              Asset is in use
            </Dialog.Title>
            <p style={{ color: 'var(--text-secondary)', margin: '0 0 16px' }}>
              This asset is referenced by {deleteRefs?.clipCount ?? 0} DAW clips,{' '}
              {deleteRefs?.padCount ?? 0} sampler pads, {deleteRefs?.sliceCount ?? 0} slices,{' '}
              {deleteRefs?.sequencerRowCount ?? 0} sequencer rows, and{' '}
              {deleteRefs?.midiClipCount ?? 0} MIDI clips. Deleting it is undoable.
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn-pill" onClick={() => setDeleteConfirmId(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn-pill btn-danger"
                onClick={() => {
                  if (deleteConfirmId) deleteAssetAction(deleteConfirmId);
                  setDeleteConfirmId(null);
                }}
              >
                Delete and remove references
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </aside>
  );
}
