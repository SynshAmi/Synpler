import * as Tooltip from '@radix-ui/react-tooltip';
import { useRef, useState } from 'react';
import { transportEngine } from '../audio/engine/transport.js';
import { formatBeatPosition, formatTimeMs } from '../audio/dsp/time.js';
import { renameProjectAction, setProjectBpmAction } from '../state/actions/project.js';
import { MAX_BPM, MIN_BPM } from '../state/schema.js';
import { useStudioStore } from '../state/store.js';
import { retryAutosave } from '../storage/autosave.js';
import { JobsTray } from './JobsTray.js';

interface TopBarProps {
  onOpenSettings: () => void;
}

export function TopBar({ onOpenSettings }: TopBarProps) {
  const projectName = useStudioStore((s) => s.project.name);
  const bpm = useStudioStore((s) => s.project.bpm);
  const undoStack = useStudioStore((s) => s.undoState.undoStack);
  const redoStack = useStudioStore((s) => s.undoState.redoStack);
  const undo = useStudioStore((s) => s.undo);
  const redo = useStudioStore((s) => s.redo);
  const ui = useStudioStore((s) => s.ui);
  const setUi = useStudioStore((s) => s.setUi);

  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(projectName);
  const [bpmDraft, setBpmDraft] = useState<string | null>(null);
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

  return (
    <Tooltip.Provider delayDuration={300}>
      <header className="topbar">
        <div className="topbar-group">
          <button
            type="button"
            onClick={() => setUi({ sidebarOpen: !ui.sidebarOpen })}
            title="Toggle Library Sidebar"
          >
            Library
          </button>
          <strong style={{ letterSpacing: 0.4, color: 'var(--accent-lab)' }}>SYNPLER</strong>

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
                style={{ width: 160 }}
              />
            </form>
          ) : (
            <button
              type="button"
              onClick={() => {
                setNameDraft(projectName);
                setEditingName(true);
              }}
              data-testid="project-name-btn"
              title="Click to rename project"
            >
              {projectName}
            </button>
          )}

          <button
            type="button"
            onClick={() => setUi({ activeScreen: ui.activeScreen === 'projects' ? 'studio' : 'projects' })}
            data-testid="projects-screen-btn"
          >
            Projects
          </button>
        </div>

        <div className="topbar-group">
          <button
            type="button"
            data-testid="transport-play-btn"
            onClick={() =>
              ui.transportPlaying
                ? transportEngine.pauseActiveTab()
                : void transportEngine.playActiveTab()
            }
            style={{
              borderColor: ui.transportPlaying ? 'var(--accent-lab)' : undefined,
              minWidth: 64,
            }}
          >
            {ui.transportPlaying ? 'Pause' : 'Play'}
          </button>
          <button
            type="button"
            data-testid="transport-stop-btn"
            onClick={() => transportEngine.stopActiveTab()}
          >
            Stop
          </button>
          <span
            className="mono"
            data-testid="transport-pos"
            style={{
              padding: '4px 8px',
              background: 'var(--bg-0)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-sm)',
              minWidth: 74,
              textAlign: 'center',
            }}
          >
            {ui.activeTab === 'lab'
              ? formatTimeMs(ui.labPositionSec)
              : formatBeatPosition(ui.transportBeat)}
          </span>

          <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <span style={{ color: 'var(--text-secondary)', fontSize: 11 }}>BPM</span>
            <input
              type="number"
              className="mono"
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
              style={{ width: 68 }}
            />
          </label>

          <button type="button" onClick={handleTapTempo}>
            Tap
          </button>
          <button
            type="button"
            onClick={() => setUi({ metronomeEnabled: !ui.metronomeEnabled })}
            style={{ borderColor: ui.metronomeEnabled ? 'var(--accent-lab)' : undefined }}
          >
            Metronome
          </button>
          <button
            type="button"
            onClick={() => {
              if (ui.activeTab === 'lab') {
                setUi({ labLoopSelection: !ui.labLoopSelection });
                transportEngine.syncLabLoop();
              } else {
                setUi({ loopEnabled: !ui.loopEnabled });
              }
            }}
            style={{
              borderColor:
                (ui.activeTab === 'lab' ? ui.labLoopSelection : ui.loopEnabled)
                  ? 'var(--accent-lab)'
                  : undefined,
            }}
          >
            Loop
          </button>
        </div>

        <div className="topbar-group">
          <Tooltip.Root>
            <Tooltip.Trigger asChild>
              <button type="button" disabled={!undoLabel} onClick={() => undo()} data-testid="undo-btn">
                Undo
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
              <button type="button" disabled={!redoLabel} onClick={() => redo()} data-testid="redo-btn">
                Redo
              </button>
            </Tooltip.Trigger>
            <Tooltip.Portal>
              <Tooltip.Content className="tooltip-content" sideOffset={5}>
                {redoLabel ? `Redo: ${redoLabel}` : 'Nothing to redo'}
              </Tooltip.Content>
            </Tooltip.Portal>
          </Tooltip.Root>

          <span
            data-testid="save-status"
            style={{
              fontSize: 12,
              color:
                ui.saveStatus === 'failed'
                  ? 'var(--status-err)'
                  : ui.saveStatus === 'saving'
                    ? 'var(--status-warn)'
                    : 'var(--text-secondary)',
            }}
          >
            {ui.saveStatus === 'saving'
              ? 'Saving…'
              : ui.saveStatus === 'failed'
                ? 'Save failed'
                : 'Saved'}
          </span>
          {ui.saveStatus === 'failed' && (
            <button type="button" onClick={() => void retryAutosave()}>
              Retry
            </button>
          )}

          <JobsTray />

          <span title={ui.extConnected ? 'Extension connected' : 'Extension not detected'} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--text-secondary)' }}>
            <span className="status-dot" style={{ background: ui.extConnected ? 'var(--status-ok)' : 'var(--text-muted)' }} />
            {ui.captureSessionState !== 'idle' ? ui.captureSessionState : 'Ext'}
          </span>
          <span title={ui.mlOnline ? 'ML service online' : 'ML service offline'} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--text-secondary)' }}>
            <span className="status-dot" style={{ background: ui.mlOnline ? 'var(--status-ok)' : 'var(--text-muted)' }} />
            ML
          </span>

          <button type="button" onClick={onOpenSettings} data-testid="settings-btn">
            Settings
          </button>
        </div>
      </header>
    </Tooltip.Provider>
  );
}
