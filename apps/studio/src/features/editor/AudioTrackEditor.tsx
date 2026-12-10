import { useRef, useState } from 'react';
import { placeAssetOnTrackAction } from '../../state/actions/daw.js';
import type { Clip, Track } from '../../state/schema.js';
import { useStudioStore } from '../../state/store.js';
import { UploadIcon } from '../../ui/Icons.js';
import { importAudioFiles } from '../import/import-files.js';
import { LabView } from '../lab/LabView.js';

interface AudioTrackEditorProps {
  track: Track;
}

export function AudioTrackEditor({ track }: AudioTrackEditorProps) {
  const project = useStudioStore((s) => s.project);
  const ui = useStudioStore((s) => s.ui);
  const setUi = useStudioStore((s) => s.setUi);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  const trackClips: Clip[] = Object.values(project.daw.clips)
    .filter((c) => c.trackId === track.id)
    .sort((a, b) => a.startBeat - b.startBeat);

  const selectedClip =
    trackClips.find((c) => ui.selectedClipIds.includes(c.id)) ?? trackClips[0];
  const clipAsset = selectedClip ? project.assets[selectedClip.assetId] : undefined;

  const projectAudioAssets = Object.values(project.assets).filter((a) => !a.inbox);

  const handleImportToTrack = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setImportError(null);
    const res = await importAudioFiles(Array.from(files));
    if (res.errors.length > 0) {
      setImportError(res.errors.map((e) => e.userMessage).join('\n'));
    }
    if (res.importedIds.length > 0) {
      const startBeat = trackClips.length === 0 ? 0 : ui.transportBeat;
      const cid = placeAssetOnTrackAction(res.importedIds[0]!, track.id, startBeat);
      if (cid) {
        setUi({
          selectedTrackId: track.id,
          selectedClipIds: [cid],
          selectedAssetId: res.importedIds[0]!,
        });
      }
    }
  };

  const assignProjectAssetToTrack = (assetId: string) => {
    const startBeat = trackClips.length === 0 ? 0 : ui.transportBeat;
    const cid = placeAssetOnTrackAction(assetId, track.id, startBeat);
    if (cid) {
      setUi({
        selectedTrackId: track.id,
        selectedClipIds: [cid],
        selectedAssetId: assetId,
      });
    }
  };

  if (!clipAsset) {
    return (
      <div
        data-testid="audio-track-empty-editor"
        className="studio-card"
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          textAlign: 'center',
          gap: 12,
          padding: '24px 20px',
          minHeight: 190,
          background:
            'radial-gradient(circle at top, rgba(45, 212, 255, 0.08), transparent 65%), var(--bg-3)',
        }}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="audio/*,.wav,.mp3,.flac,.ogg,.opus,.m4a,.aac"
          style={{ display: 'none' }}
          data-testid="track-audio-import-input"
          onChange={(e) => {
            void handleImportToTrack(e.target.files);
            e.target.value = '';
          }}
        />
        <div style={{ fontFamily: 'var(--font-display)', fontSize: 16, fontWeight: 700 }}>
          {track.name} — Audio Track
        </div>
        <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', maxWidth: 440 }}>
          Import an audio file or pick a project sound below to place it onto this track and edit its waveform.
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'center' }}>
          <button
            type="button"
            className="btn-pill btn-primary"
            data-testid="track-audio-import-btn"
            onClick={() => fileInputRef.current?.click()}
          >
            <UploadIcon size={14} />
            <span>Import Audio to Track</span>
          </button>
        </div>

        {importError && (
          <div style={{ color: '#fca5a5', fontSize: 12 }}>{importError}</div>
        )}

        {projectAudioAssets.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
            <span style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
              Or load from project audio
            </span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, justifyContent: 'center' }}>
              {projectAudioAssets.slice(0, 8).map((a) => (
                <button
                  key={a.id}
                  type="button"
                  className="btn-pill btn-compact btn-cyan"
                  onClick={() => assignProjectAssetToTrack(a.id)}
                >
                  + {a.name}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div data-testid="audio-track-editor" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {trackClips.length > 1 && (
        <div
          className="studio-well"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '6px 10px',
            flexWrap: 'wrap',
            fontSize: 12,
          }}
        >
          <span style={{ color: 'var(--text-secondary)' }}>Track clips:</span>
          {trackClips.map((c) => {
            const a = project.assets[c.assetId];
            const isSel = selectedClip?.id === c.id;
            return (
              <button
                key={c.id}
                type="button"
                className={`btn-pill btn-compact ${isSel ? 'btn-cyan' : ''}`}
                onClick={() =>
                  setUi({
                    selectedTrackId: track.id,
                    selectedClipIds: [c.id],
                    selectedAssetId: c.assetId,
                  })
                }
              >
                {a?.name ?? 'Clip'} @ {c.startBeat.toFixed(1)}b
              </button>
            );
          })}
        </div>
      )}

      <LabView asset={clipAsset} />
    </div>
  );
}
