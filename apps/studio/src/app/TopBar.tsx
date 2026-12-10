import * as Dialog from '@radix-ui/react-dialog';
import * as Tooltip from '@radix-ui/react-tooltip';
import { useRef, useState } from 'react';
import { formatBeatPosition } from '../audio/dsp/time.js';
import { transportEngine } from '../audio/engine/transport.js';
import {
  renameProjectAction,
  setProjectBpmAction,
  setProjectKeyAction,
  setProjectTimeSigAction,
} from '../state/actions/project.js';
import {
  MAX_BPM,
  MIN_BPM,
  PROJECT_KEY_ROOTS,
  PROJECT_TIME_SIGS,
} from '../state/schema.js';
import { useStudioStore } from '../state/store.js';
import { retryAutosave } from '../storage/autosave.js';
import { saveCurrentProjectNow, saveProjectAs } from '../storage/bootstrap.js';
import {
  FolderIcon,
  LoopIcon,
  PauseIcon,
  PlayIcon,
  RedoIcon,
  SettingsIcon,
  SidebarIcon,
  StopIcon,
  SynplerLogoMark,
  UndoIcon,
} from '../ui/Icons.js';
import { JobsTray } from './JobsTray.js';

interface TopBarProps {
  onOpenSettings: () => void;
}

const DEFAULT_TIME_SIG: [number, number] = [4, 4];

export function TopBar({ onOpenSettings }: TopBarProps) {
  const projectName = useStudioStore((s) => s.project.name);
  const bpm = useStudioStore((s) => s.project.bpm);
  const projectKey = useStudioStore((s) => s.project.key) ?? 'C';
  const projectScale = useStudioStore((s) => s.project.scale) ?? 'major';
  const projectTimeSig = useStudioStore((s) => s.project.timeSig) ?? DEFAULT_TIME_SIG;
  const undoStack = useStudioStore((s) => s.undoState.undoStack);
  const redoStack = useStudioStore((s) => s.undoState.redoStack);
  const undo = useStudioStore((s) => s.undo);
  const redo = useStudioStore((s) => s.redo);
  const ui = useStudioStore((s) => s.ui);
  const setUi = useStudioStore((s) => s.setUi);

  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(projectName);
  const [bpmDraft, setBpmDraft] = useState<string | null>(null);
  const [saveAsOpen, setSaveAsOpen] = useState(false);
  const [saveAsDraft, setSaveAsDraft] = useState('');
  const [saveAsBusy, setSaveAsBusy] = useState(false);
  const [saveAsError, setSaveAsError] = useState<string | null>(null);
  const tapTimesRef = useRef<number[]>([]);

  const handleTapTempo = () => {
    const now = performance.now();
    const prev = tapTimesRef.current.filter((t) => now - t < 2500);
    prev.push(now);
    tapTimesRef.current = prev.slice(-6);
    if (prev.length >= 2) {
      let sum = 0;
      for (let i = 1; i < prev.length; i++) sum += prev[i]! - prev[i - 1]!;
      const avgMs = sum / (prev.length - 1);
      const nextBpm = Math.round((60000 / avgMs) * 10) / 10;
      setProjectBpmAction(Math.max(MIN_BPM, Math.min(MAX_BPM, nextBpm)));
    }
  };

  const undoLabel = undoStack[undoStack.length - 1]?.label;
  const redoLabel = redoStack[redoStack.length - 1]?.label;
  const timeSigValue = `${projectTimeSig[0]}/${projectTimeSig[1]}`;

  return (
    <Tooltip.Provider delayDuration={300}>
      <header className="topbar">
        <div className="topbar-row">
          {/* Left: Brand & Project Actions */}
          <div className="topbar-group">
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, paddingRight: 4 }}>
              <SynplerLogoMark size={26} />
              <strong
                style={{
                  fontFamily: 'var(--font-display)',
                  fontSize: 14,
                  fontWeight: 600,
                  letterSpacing: 0.2,
                  color: 'var(--text-primary)',
                }}
              >
                Synpler
              </strong>
            </div>

            {editingName ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  renameProjectAction(nameDraft);
                  setEditingName(false);
                }}
              >
                <input
                  type="text"
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  onBlur={() => {
                    renameProjectAction(nameDraft);
                    setEditingName(false);
                  }}
                  autoFocus
                  data-testid="project-name-input"
                  style={{ width: 170, borderRadius: 'var(--radius-md)', padding: '4px 10px' }}
                />
              </form>
            ) : (
              <button
                type="button"
                className="btn-pill btn-compact"
                onClick={() => {
                  setNameDraft(projectName);
                  setEditingName(true);
                }}
                data-testid="project-name-btn"
                title="Click to rename project"
                style={{
                  background: 'var(--bg-0)',
                  borderColor: 'var(--border-subtle)',
                  fontWeight: 600,
                }}
              >
                <span className="status-dot" style={{ width: 6, height: 6, background: 'var(--accent-primary)' }} />
                <span>{projectName}</span>
              </button>
            )}

            <button
              type="button"
              className="btn-pill btn-compact"
              onClick={() =>
                setUi({ activeScreen: ui.activeScreen === 'projects' ? 'studio' : 'projects' })
              }
              data-testid="projects-screen-btn"
              style={{
                background: ui.activeScreen === 'projects' ? 'var(--accent-primary-soft)' : undefined,
                borderColor: ui.activeScreen === 'projects' ? 'rgba(255,86,52,0.5)' : undefined,
              }}
            >
              <FolderIcon size={13} />
              <span>Projects</span>
            </button>

            <button
              type="button"
              className="btn-pill btn-compact"
              data-testid="save-project-btn"
              onClick={() => void saveCurrentProjectNow()}
              title="Save changes to the current project"
            >
              <span>Save Project</span>
            </button>

            <button
              type="button"
              className="btn-pill btn-compact"
              data-testid="save-as-project-btn"
              onClick={() => {
                setSaveAsDraft(`${projectName} (Copy)`);
                setSaveAsError(null);
                setSaveAsOpen(true);
              }}
              title="Save a separate project copy in Projects"
            >
              <span>Save As…</span>
            </button>

            <span
              data-testid="save-status"
              className="badge-chip"
              title="Current project auto-save and manual save status"
              style={{
                padding: '3px 9px',
                color:
                  ui.saveStatus === 'failed'
                    ? '#fca5a5'
                    : ui.saveStatus === 'saving'
                      ? '#fbbf24'
                      : 'var(--text-secondary)',
                borderColor:
                  ui.saveStatus === 'failed'
                    ? 'rgba(239,68,68,0.4)'
                    : ui.saveStatus === 'saving'
                      ? 'rgba(245,158,11,0.4)'
                      : undefined,
              }}
            >
              {ui.saveStatus === 'saving'
                ? 'Saving…'
                : ui.saveStatus === 'failed'
                  ? 'Save failed'
                  : 'Saved'}
            </span>
            {ui.saveStatus === 'failed' && (
              <button
                type="button"
                className="btn-pill btn-compact btn-danger"
                onClick={() => void retryAutosave()}
              >
                Retry
              </button>
            )}
          </div>

          {/* Right: History, Jobs, Status & Settings */}
          <div className="topbar-group">
            <div style={{ display: 'inline-flex', gap: 4 }}>
              <Tooltip.Root>
                <Tooltip.Trigger asChild>
                  <button
                    type="button"
                    className="btn-pill btn-compact"
                    disabled={!undoLabel}
                    onClick={() => undo()}
                    data-testid="undo-btn"
                    aria-label="Undo"
                    style={{ padding: '4px 8px' }}
                  >
                    <UndoIcon size={13} />
                  </button>
                </Tooltip.Trigger>
                <Tooltip.Portal>
                  <Tooltip.Content className="tooltip-content" sideOffset={5}>
                    {undoLabel ? `Undo: ${undoLabel}` : 'Nothing to undo'}
                  </Tooltip.Content>
                </Tooltip.Portal>
              </Tooltip.Root>

              <Tooltip.Root>
                <Tooltip.Trigger asChild>
                  <button
                    type="button"
                    className="btn-pill btn-compact"
                    disabled={!redoLabel}
                    onClick={() => redo()}
                    data-testid="redo-btn"
                    aria-label="Redo"
                    style={{ padding: '4px 8px' }}
                  >
                    <RedoIcon size={13} />
                  </button>
                </Tooltip.Trigger>
                <Tooltip.Portal>
                  <Tooltip.Content className="tooltip-content" sideOffset={5}>
                    {redoLabel ? `Redo: ${redoLabel}` : 'Nothing to redo'}
                  </Tooltip.Content>
                </Tooltip.Portal>
              </Tooltip.Root>
            </div>

            <JobsTray />

            <span
              title={ui.extConnected ? 'Extension connected' : 'Extension not detected'}
              className="badge-chip"
              style={{
                padding: '3px 8px',
                color: ui.extConnected ? 'var(--text-primary)' : 'var(--text-muted)',
              }}
            >
              <span
                className="status-dot"
                style={{
                  width: 6,
                  height: 6,
                  background: ui.extConnected ? 'var(--status-ok)' : 'var(--text-muted)',
                }}
              />
              {ui.captureSessionState !== 'idle' ? ui.captureSessionState : 'Ext'}
            </span>

            <span
              title={ui.mlOnline ? 'ML service online' : 'ML service offline'}
              className="badge-chip"
              style={{
                padding: '3px 8px',
                color: ui.mlOnline ? 'var(--text-primary)' : 'var(--text-muted)',
              }}
            >
              <span
                className="status-dot"
                style={{
                  width: 6,
                  height: 6,
                  background: ui.mlOnline ? 'var(--status-ok)' : 'var(--text-muted)',
                }}
              />
              ML
            </span>

            <button
              type="button"
              className="btn-pill btn-compact"
              onClick={onOpenSettings}
              data-testid="settings-btn"
              aria-label="Settings"
              title="Settings"
              style={{ padding: '4px 8px' }}
            >
              <SettingsIcon size={13} />
            </button>
          </div>
        </div>

        {/* Transport & Musical Grid Bar */}
        <div className="topbar-row topbar-transport-row">
          <button
            type="button"
            className={`btn-pill btn-compact ${ui.sidebarOpen ? 'btn-cyan' : ''}`}
            data-testid="library-toggle-btn"
            onClick={() => setUi({ sidebarOpen: !ui.sidebarOpen })}
            title="Toggle Library Drawer"
          >
            <SidebarIcon size={13} />
            <span>Library</span>
          </button>

          <div className="transport-cluster">
            <button
              type="button"
              className={ui.transportPlaying ? 'btn-pill btn-emerald' : 'btn-pill btn-primary'}
              data-testid="transport-play-btn"
              aria-pressed={ui.transportPlaying}
              aria-label={ui.transportPlaying ? 'Pause' : 'Play'}
              title={ui.transportPlaying ? 'Pause playback (Space)' : 'Play arrangement (Space)'}
              onClick={() =>
                ui.transportPlaying ? transportEngine.pauseAny() : void transportEngine.play()
              }
              style={{
                minWidth: 80,
                padding: '4px 14px',
                borderRadius: 'var(--radius-pill)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
              }}
            >
              {ui.transportPlaying ? <PauseIcon size={13} /> : <PlayIcon size={13} />}
              <span>{ui.transportPlaying ? 'Pause' : 'Play'}</span>
            </button>

            <button
              type="button"
              className="btn-pill btn-compact"
              data-testid="transport-stop-btn"
              onClick={() => transportEngine.stop()}
            >
              <StopIcon size={11} />
              <span>Stop</span>
            </button>

            <span
              className="lcd-readout"
              data-testid="transport-pos"
              style={{ minWidth: 74, fontSize: 12.5, padding: '4px 10px', color: 'var(--text-primary)' }}
            >
              {formatBeatPosition(ui.transportBeat)}
            </span>

            {/* BPM + Tap */}
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                background: 'var(--bg-0)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-md)',
                padding: '2px 4px 2px 8px',
              }}
            >
              <input
                type="number"
                className="mono"
                aria-label="BPM"
                step={0.1}
                min={MIN_BPM}
                max={MAX_BPM}
                data-testid="bpm-input"
                value={bpmDraft ?? bpm.toFixed(1)}
                onFocus={() => setBpmDraft(bpm.toFixed(1))}
                onChange={(e) => setBpmDraft(e.target.value)}
                onBlur={() => {
                  if (bpmDraft !== null) {
                    const parsed = Number(bpmDraft);
                    if (Number.isFinite(parsed)) setProjectBpmAction(parsed);
                    setBpmDraft(null);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && bpmDraft !== null) {
                    const parsed = Number(bpmDraft);
                    if (Number.isFinite(parsed)) setProjectBpmAction(parsed);
                    setBpmDraft(null);
                    (e.target as HTMLInputElement).blur();
                  }
                }}
                style={{
                  width: 68,
                  padding: '2px 4px',
                  border: 'none',
                  background: 'transparent',
                  boxShadow: 'none',
                  fontWeight: 600,
                  textAlign: 'right',
                }}
              />
              <span style={{ color: 'var(--text-muted)', fontSize: 11, fontWeight: 500 }}>BPM</span>
              <button
                type="button"
                className="btn-pill btn-compact"
                onClick={handleTapTempo}
                style={{ padding: '2px 8px', fontSize: 11 }}
              >
                Tap
              </button>
            </div>

            {/* Project Key */}
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 2,
                background: 'var(--bg-0)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-md)',
                padding: '2px 6px',
              }}
              title="Project musical key"
            >
              <select
                aria-label="Project Key"
                data-testid="project-key-select"
                value={projectKey}
                onChange={(e) => setProjectKeyAction(e.target.value, projectScale)}
                style={{
                  border: 'none',
                  background: 'transparent',
                  boxShadow: 'none',
                  padding: '2px 4px',
                  fontSize: 12,
                  fontWeight: 600,
                }}
              >
                {PROJECT_KEY_ROOTS.map((r) => (
                  <option key={r} value={r} style={{ background: '#10131a' }}>
                    {r}
                  </option>
                ))}
              </select>
              <select
                aria-label="Project Scale"
                data-testid="project-scale-select"
                value={projectScale}
                onChange={(e) => setProjectKeyAction(projectKey, e.target.value as 'major' | 'minor')}
                style={{
                  border: 'none',
                  background: 'transparent',
                  boxShadow: 'none',
                  padding: '2px 4px',
                  fontSize: 11.5,
                  color: 'var(--text-secondary)',
                }}
              >
                <option value="major" style={{ background: '#10131a' }}>
                  Maj
                </option>
                <option value="minor" style={{ background: '#10131a' }}>
                  Min
                </option>
              </select>
            </div>

            {/* Project Time Signature */}
            <select
              aria-label="Time Signature"
              data-testid="project-timesig-select"
              value={timeSigValue}
              onChange={(e) => {
                const [num, den] = e.target.value.split('/').map(Number);
                if (num && den) setProjectTimeSigAction([num, den]);
              }}
              className="mono"
              style={{
                borderRadius: 'var(--radius-md)',
                padding: '4px 8px',
                fontSize: 12,
                fontWeight: 600,
              }}
              title="Project time signature"
            >
              {PROJECT_TIME_SIGS.map(([n, d]) => {
                const val = `${n}/${d}`;
                return (
                  <option key={val} value={val}>
                    {val}
                  </option>
                );
              })}
            </select>

            <button
              type="button"
              className={ui.metronomeEnabled ? 'btn-pill btn-compact btn-cyan' : 'btn-pill btn-compact'}
              onClick={() => setUi({ metronomeEnabled: !ui.metronomeEnabled })}
            >
              Click
            </button>

            <button
              type="button"
              className={ui.loopEnabled ? 'btn-pill btn-compact btn-cyan' : 'btn-pill btn-compact'}
              onClick={() => setUi({ loopEnabled: !ui.loopEnabled })}
            >
              <LoopIcon size={12} />
              <span>Loop</span>
            </button>
          </div>

          <div style={{ width: 64 }} aria-hidden="true" />
        </div>
      </header>

      <Dialog.Root open={saveAsOpen} onOpenChange={setSaveAsOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="dialog-content" data-testid="save-as-dialog">
            <Dialog.Title style={{ margin: '0 0 8px', fontSize: 16 }}>
              Save Project As
            </Dialog.Title>
            <Dialog.Description style={{ margin: '0 0 12px', fontSize: 12.5, color: 'var(--text-secondary)' }}>
              Creates a separate project copy inside local <strong>Projects</strong> storage without modifying your current project.
            </Dialog.Description>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setSaveAsBusy(true);
                setSaveAsError(null);
                void saveProjectAs(saveAsDraft)
                  .then(() => {
                    setSaveAsOpen(false);
                  })
                  .catch((err) => {
                    setSaveAsError(err instanceof Error ? err.message : 'Save As failed');
                  })
                  .finally(() => setSaveAsBusy(false));
              }}
              style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
            >
              <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
                <span>New project name</span>
                <input
                  type="text"
                  autoFocus
                  data-testid="save-as-name-input"
                  value={saveAsDraft}
                  onChange={(e) => setSaveAsDraft(e.target.value)}
                  placeholder="Enter new project name"
                />
              </label>
              {saveAsError && (
                <div style={{ fontSize: 12, color: '#fca5a5' }}>{saveAsError}</div>
              )}
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <Dialog.Close asChild>
                  <button type="button" className="btn-pill btn-compact">
                    Cancel
                  </button>
                </Dialog.Close>
                <button
                  type="submit"
                  className="btn-pill btn-compact btn-primary"
                  disabled={saveAsBusy}
                  data-testid="save-as-confirm-btn"
                >
                  {saveAsBusy ? 'Saving Copy…' : 'Save Separate Copy'}
                </button>
              </div>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </Tooltip.Provider>
  );
}
