import * as Dialog from '@radix-ui/react-dialog';
import { useRef, useState } from 'react';
import { toAppError } from '../errors.js';
import { renameProjectAction } from '../state/actions/project.js';
import { useStudioStore } from '../state/store.js';
import { createNewProject, deleteProjectById, openProjectById } from '../storage/bootstrap.js';
import { exportProjectAsZip, importProjectFromZip } from '../storage/zip-project.js';

export function ProjectsScreen() {
  const projectList = useStudioStore((s) => s.projectList);
  const currentProjectId = useStudioStore((s) => s.project.id);
  const setUi = useStudioStore((s) => s.setUi);

  const [newName, setNewName] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');
  const [zipBusy, setZipBusy] = useState(false);
  const [zipError, setZipError] = useState<string | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const handleCreate = async () => {
    await createNewProject(newName.trim() || 'Untitled Project');
    setNewName('');
  };

  const handleExportZip = async (projectId: string) => {
    setZipError(null);
    setZipBusy(true);
    try {
      const { bytes, fileName } = await exportProjectAsZip(projectId);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const blob = new Blob([copy.buffer], { type: 'application/zip' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err) {
      setZipError(toAppError(err, 'INVALID_ZIP', 'Failed to export project ZIP.').userMessage);
    } finally {
      setZipBusy(false);
    }
  };

  const handleImportZip = async (file: File | undefined) => {
    if (!file) return;
    setZipError(null);
    setZipBusy(true);
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      await importProjectFromZip(buf);
    } catch (err) {
      setZipError(toAppError(err, 'INVALID_ZIP', 'Failed to import project ZIP.').userMessage);
    } finally {
      setZipBusy(false);
    }
  };

  return (
    <div style={{ padding: 24, maxWidth: 820, margin: '0 auto', width: '100%' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18 }}>
        <h2 style={{ margin: 0 }}>Projects</h2>
        <div style={{ display: 'flex', gap: 8 }}>
          <input
            ref={importInputRef}
            type="file"
            accept=".zip,application/zip"
            style={{ display: 'none' }}
            data-testid="import-project-zip-input"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              void handleImportZip(file);
            }}
          />
          <button
            type="button"
            disabled={zipBusy}
            data-testid="import-project-zip-btn"
            onClick={() => importInputRef.current?.click()}
          >
            {zipBusy ? 'Working...' : 'Import ZIP'}
          </button>
          <button type="button" onClick={() => setUi({ activeScreen: 'studio' })}>
            Back to Studio
          </button>
        </div>
      </div>

      {zipError && (
        <div
          data-testid="projects-zip-error"
          style={{
            marginBottom: 14,
            padding: 10,
            borderRadius: 'var(--radius-sm)',
            background: 'rgba(239, 68, 68, 0.14)',
            border: '1px solid var(--status-err)',
            color: 'var(--status-err)',
            fontSize: 13,
          }}
        >
          {zipError}
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, marginBottom: 18 }}>
        <input
          type="text"
          placeholder="New project name..."
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          style={{ flex: 1 }}
        />
        <button type="button" onClick={() => void handleCreate()} data-testid="new-project-btn">
          New Project
        </button>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {projectList.map((item) => {
          const isCurrent = item.id === currentProjectId;
          return (
            <div
              key={item.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '10px 14px',
                background: 'var(--bg-1)',
                border: `1px solid ${isCurrent ? 'var(--accent-lab)' : 'var(--border-subtle)'}`,
                borderRadius: 'var(--radius-md)',
                gap: 12,
              }}
            >
              <div style={{ flex: 1, minWidth: 0 }}>
                {renamingId === item.id ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (isCurrent) renameProjectAction(renameText);
                      setRenamingId(null);
                    }}
                    style={{ display: 'flex', gap: 6 }}
                  >
                    <input
                      type="text"
                      value={renameText}
                      onChange={(e) => setRenameText(e.target.value)}
                      autoFocus
                    />
                    <button type="submit">Save</button>
                  </form>
                ) : (
                  <>
                    <div style={{ fontWeight: 600 }}>
                      {item.name} {isCurrent && <span style={{ color: 'var(--accent-lab)', fontSize: 11 }}>(Open)</span>}
                    </div>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                      {item.assetCount} assets · Updated {new Date(item.updatedAt).toLocaleString()}
                    </div>
                  </>
                )}
              </div>

              <div style={{ display: 'flex', gap: 6 }}>
                {!isCurrent && (
                  <button type="button" onClick={() => void openProjectById(item.id)}>
                    Open
                  </button>
                )}
                {isCurrent && (
                  <button
                    type="button"
                    onClick={() => {
                      setRenamingId(item.id);
                      setRenameText(item.name);
                    }}
                  >
                    Rename
                  </button>
                )}
                <button
                  type="button"
                  disabled={zipBusy}
                  data-testid={`export-project-zip-btn-${item.id}`}
                  onClick={() => void handleExportZip(item.id)}
                >
                  Export ZIP
                </button>
                <button type="button" onClick={() => setConfirmDeleteId(item.id)}>
                  Delete
                </button>
              </div>
            </div>
          );
        })}
      </div>

      <Dialog.Root open={confirmDeleteId !== null} onOpenChange={(o) => !o && setConfirmDeleteId(null)}>
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="dialog-content" style={{ width: 380 }}>
            <Dialog.Title style={{ margin: '0 0 10px', fontSize: 16 }}>Delete project?</Dialog.Title>
            <p style={{ color: 'var(--text-secondary)', margin: '0 0 16px' }}>
              This permanently removes the project and its audio assets from browser storage.
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" onClick={() => setConfirmDeleteId(null)}>
                Cancel
              </button>
              <button
                type="button"
                style={{ borderColor: 'var(--status-err)', color: 'var(--status-err)' }}
                onClick={async () => {
                  const id = confirmDeleteId;
                  setConfirmDeleteId(null);
                  if (id) await deleteProjectById(id);
                }}
              >
                Delete
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
