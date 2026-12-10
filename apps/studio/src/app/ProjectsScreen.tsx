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
  const hasActiveProject = useStudioStore((s) => s.ui.hasActiveProject);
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
    <div data-testid="projects-screen" style={{ padding: 28, maxWidth: 920, margin: '0 auto', width: '100%' }}>
      <div
        className="studio-card"
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: 18,
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <div>
          <h2 style={{ margin: 0, fontFamily: 'var(--font-display)', fontSize: 22 }}>Projects</h2>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
            Manage local studio projects, backups, and portable ZIP bundles
          </div>
        </div>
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
            className="btn-pill"
            disabled={zipBusy}
            data-testid="import-project-zip-btn"
            onClick={() => importInputRef.current?.click()}
          >
            {zipBusy ? 'Working...' : 'Import ZIP'}
          </button>
          {hasActiveProject && (
            <button type="button" className="btn-pill btn-cyan" onClick={() => setUi({ activeScreen: 'studio' })}>
              Back to Studio
            </button>
          )}
        </div>
      </div>

      {zipError && (
        <div
          data-testid="projects-zip-error"
          style={{
            marginBottom: 14,
            padding: '10px 14px',
            borderRadius: 'var(--radius-md)',
            background: 'rgba(239, 68, 68, 0.14)',
            border: '1px solid rgba(239, 68, 68, 0.45)',
            color: '#fca5a5',
            fontSize: 13,
          }}
        >
          {zipError}
        </div>
      )}

      <div className="studio-card" style={{ display: 'flex', gap: 10, marginBottom: 18, padding: 14 }}>
        <input
          type="text"
          placeholder="New project name..."
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          style={{ flex: 1, borderRadius: 'var(--radius-pill)', padding: '8px 14px' }}
        />
        <button
          type="button"
          className="btn-pill btn-primary"
          onClick={() => void handleCreate()}
          data-testid="new-project-btn"
        >
          New Project
        </button>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {projectList.length === 0 && (
          <div
            data-testid="projects-empty-state"
            className="studio-card"
            style={{
              padding: 28,
              textAlign: 'center',
              color: 'var(--text-secondary)',
              fontSize: 13.5,
            }}
          >
            No projects yet. Create a new project above or import a ZIP backup to get started.
          </div>
        )}
        {projectList.map((item) => {
          const isCurrent = hasActiveProject && item.id === currentProjectId;
          return (
            <div
              key={item.id}
              className="studio-card"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '14px 16px',
                borderColor: isCurrent ? 'rgba(45, 212, 255, 0.5)' : 'var(--border-subtle)',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ flex: 1, minWidth: 200 }}>
                {renamingId === item.id ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (isCurrent) renameProjectAction(renameText);
                      setRenamingId(null);
                    }}
                    style={{ display: 'flex', gap: 8 }}
                  >
                    <input
                      type="text"
                      value={renameText}
                      onChange={(e) => setRenameText(e.target.value)}
                      autoFocus
                    />
                    <button type="submit" className="btn-pill btn-primary btn-compact">Save</button>
                  </form>
                ) : (
                  <>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 15 }}>
                      <span>{item.name}</span>
                      {isCurrent && (
                        <span
                          className="badge-chip"
                          style={{
                            background: 'var(--accent-lab-soft)',
                            color: '#7ee7ff',
                            borderColor: 'rgba(45,212,255,0.4)',
                          }}
                        >
                          Open
                        </span>
                      )}
                    </div>
                    <div className="mono" style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 4 }}>
                      {item.assetCount} assets · Updated {new Date(item.updatedAt).toLocaleString()}
                    </div>
                  </>
                )}
              </div>

              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {!isCurrent && (
                  <button type="button" className="btn-pill btn-compact btn-cyan" onClick={() => void openProjectById(item.id)}>
                    Open
                  </button>
                )}
                {isCurrent && (
                  <button
                    type="button"
                    className="btn-pill btn-compact"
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
                  className="btn-pill btn-compact"
                  disabled={zipBusy}
                  data-testid={`export-project-zip-btn-${item.id}`}
                  onClick={() => void handleExportZip(item.id)}
                >
                  Export ZIP
                </button>
                <button type="button" data-testid={`project-delete-btn-${item.id}`} className="btn-pill btn-compact btn-danger" onClick={() => setConfirmDeleteId(item.id)}>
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
          <Dialog.Content className="dialog-content" style={{ width: 390 }}>
            <Dialog.Title style={{ margin: '0 0 10px', fontSize: 17, fontFamily: 'var(--font-display)' }}>
              Delete project?
            </Dialog.Title>
            <p style={{ color: 'var(--text-secondary)', margin: '0 0 18px' }}>
              This permanently removes the project and its audio assets from browser storage.
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn-pill" onClick={() => setConfirmDeleteId(null)}>
                Cancel
              </button>
              <button
                type="button"
                data-testid="confirm-delete-project-btn"
                className="btn-pill btn-danger"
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
