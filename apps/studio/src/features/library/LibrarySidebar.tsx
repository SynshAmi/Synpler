import * as Dialog from '@radix-ui/react-dialog';
import { useRef, useState } from 'react';
import { formatDuration } from '../../audio/dsp/time.js';
import { transportEngine } from '../../audio/engine/transport.js';
import { downloadAssetOriginal, importAudioFiles } from '../import/import-files.js';
import {
  sendAssetToNewTrackAction,
} from '../../state/actions/daw.js';
import {
  setSamplerSourceAction,
} from '../../state/actions/lab.js';
import {
  deleteAssetAction,
  findAssetReferences,
  keepAssetFromInboxAction,
  renameAssetAction,
} from '../../state/actions/project.js';
import type { Asset } from '../../state/schema.js';
import { useStudioStore } from '../../state/store.js';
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
    return (
      <div
        key={asset.id}
        data-testid={`asset-item-${asset.id}`}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData('application/x-synpler-asset', asset.id);
        }}
        style={{
          padding: '8px 10px',
          background: selected ? 'var(--bg-3)' : 'var(--bg-2)',
          border: `1px solid ${selected ? 'var(--accent-lab)' : 'var(--border-subtle)'}`,
          borderRadius: 'var(--radius-sm)',
          display: 'flex',
          flexDirection: 'column',
          gap: 4,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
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
                style={{ width: '100%' }}
              />
            </form>
          ) : (
            <button
              type="button"
              onClick={() => setUi({ selectedAssetId: asset.id, activeTab: 'lab' })}
              style={{
                background: 'transparent',
                border: 'none',
                padding: 0,
                textAlign: 'left',
                fontWeight: 600,
                flex: 1,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={asset.name}
            >
              {asset.name}
            </button>
          )}
          <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
            {formatDuration(asset.durationSec)}
          </span>
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, color: 'var(--text-secondary)' }}>
          <span>
            {asset.kind}
            {asset.inbox ? ' · New' : ''}
            {asset.origin?.capture?.silent ? ' · Silent' : ''}
          </span>
          {asset.analysis?.bpm && (
            <span className="mono">{Math.round(asset.analysis.bpm)} BPM</span>
          )}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 2 }}>
          <button
            type="button"
            style={{ fontSize: 11, padding: '2px 6px' }}
            onClick={() =>
              playing
                ? transportEngine.stopPreview()
                : void transportEngine.previewAsset(project.id, asset)
            }
          >
            {playing ? 'Stop' : 'Play'}
          </button>
          {asset.inbox ? (
            <>
              <button
                type="button"
                style={{ fontSize: 11, padding: '2px 6px' }}
                onClick={() => {
                  keepAssetFromInboxAction(asset.id);
                  setUi({ selectedAssetId: asset.id, activeTab: 'lab' });
                }}
              >
                Open now
              </button>
              <button
                type="button"
                style={{ fontSize: 11, padding: '2px 6px' }}
                onClick={() => keepAssetFromInboxAction(asset.id)}
              >
                Keep
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                style={{ fontSize: 11, padding: '2px 6px' }}
                onClick={() => {
                  setRenamingId(asset.id);
                  setRenameDraft(asset.name);
                }}
              >
                Rename
              </button>
              <button
                type="button"
                style={{ fontSize: 11, padding: '2px 6px' }}
                onClick={() => void downloadAssetOriginal(project.id, asset)}
              >
                Download
              </button>
              <button
                type="button"
                style={{ fontSize: 11, padding: '2px 6px' }}
                title="Load as Sampler source"
                onClick={() => setSamplerSourceAction(asset.id)}
              >
                To Sampler
              </button>
              <button
                type="button"
                style={{ fontSize: 11, padding: '2px 6px' }}
                title="Add to new DAW track at playhead"
                onClick={() => sendAssetToNewTrackAction(asset.id, ui.transportBeat)}
              >
                To DAW
              </button>
              <button
                type="button"
                style={{ fontSize: 11, padding: '2px 6px' }}
                title="Extract MIDI notes via Basic Pitch"
                onClick={() => setMidiExtractAsset(asset)}
              >
                MIDI
              </button>
            </>
          )}
          <button
            type="button"
            style={{ fontSize: 11, padding: '2px 6px' }}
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
      <div style={{ padding: 10, borderBottom: '1px solid var(--border-subtle)', display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', gap: 6 }}>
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
            onClick={() => fileInputRef.current?.click()}
            style={{ flex: 1, borderColor: 'var(--accent-lab)' }}
            data-testid="import-btn"
          >
            + Import Audio
          </button>
        </div>
        <input
          type="search"
          placeholder="Search library..."
          value={ui.librarySearch}
          onChange={(e) => setUi({ librarySearch: e.target.value })}
        />
        {ui.importError && (
          <div
            data-testid="import-error"
            style={{
              color: 'var(--status-err)',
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
              style={{ fontSize: 10, padding: '1px 5px', flexShrink: 0 }}
            >
              ×
            </button>
          </div>
        )}
      </div>

      <div style={{ flex: 1, overflow: 'auto', padding: 10, display: 'flex', flexDirection: 'column', gap: 14 }}>
        {inboxAssets.length > 0 && (
          <section>
            <div style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--text-secondary)', marginBottom: 6 }}>
              Captures inbox ({inboxAssets.length})
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {inboxAssets.map(renderAssetRow)}
            </div>
          </section>
        )}

        <section>
          <div style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--text-secondary)', marginBottom: 6 }}>
            Audio ({audioAssets.length})
          </div>
          {audioAssets.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              Drop WAV/MP3/FLAC/OGG/M4A files here or click Import Audio.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {audioAssets.map(renderAssetRow)}
            </div>
          )}
        </section>

        {stemAssets.length > 0 && (
          <section data-testid="library-stems-section">
            <div style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--text-secondary)', marginBottom: 6 }}>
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
                        gap: 4,
                        paddingLeft: 6,
                        borderLeft: '2px solid var(--accent-lab)',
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
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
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
            <div style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--text-secondary)', marginBottom: 6 }}>
              Renders ({renderAssets.length})
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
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
            <Dialog.Title style={{ margin: '0 0 8px', fontSize: 16 }}>Asset is in use</Dialog.Title>
            <p style={{ color: 'var(--text-secondary)', margin: '0 0 12px' }}>
              This asset is referenced by {deleteRefs?.clipCount ?? 0} DAW clips,{' '}
              {deleteRefs?.padCount ?? 0} sampler pads, {deleteRefs?.sliceCount ?? 0} slices,{' '}
              {deleteRefs?.sequencerRowCount ?? 0} sequencer rows, and{' '}
              {deleteRefs?.midiClipCount ?? 0} MIDI clips. Deleting it is undoable.
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" onClick={() => setDeleteConfirmId(null)}>
                Cancel
              </button>
              <button
                type="button"
                style={{ borderColor: 'var(--status-err)', color: 'var(--status-err)' }}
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
