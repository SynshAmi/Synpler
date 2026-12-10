import { useEffect, useState } from 'react';
import { CaptureBanners } from './app/CaptureBanners.js';
import { ProjectsScreen } from './app/ProjectsScreen.js';
import { SettingsDialog } from './app/SettingsDialog.js';
import { TopBar } from './app/TopBar.js';
import { useGlobalShortcuts } from './app/useGlobalShortcuts.js';
import { transportEngine } from './audio/engine/transport.js';
import { captureManager, registerOnCaptureSaved } from './capture/capture-manager.js';
import { fetchMlHealth } from './ml/client.js';
import { runAssetAnalysis } from './features/analysis/run-analysis.js';
import { DawView } from './features/daw/DawView.js';
import { importAudioFiles } from './features/import/import-files.js';
import { LabView } from './features/lab/LabView.js';
import { LibrarySidebar } from './features/library/LibrarySidebar.js';
import { MidiView } from './features/midi/MidiView.js';
import { SamplerView } from './features/sampler/SamplerView.js';
import { SequencerView } from './features/sequencer/SequencerView.js';
import { registerTabSwitchStopHandler, useStudioStore, type StudioTab } from './state/store.js';
import { bootstrapStudio } from './storage/bootstrap.js';
import { installTestHooks } from './test-hooks.js';

import { SynplerLogoMark } from './ui/Icons.js';

const TABS: Array<{ id: StudioTab; label: string; accent: string }> = [
  { id: 'lab', label: 'Lab', accent: 'var(--accent-lab)' },
  { id: 'sampler', label: 'Sampler', accent: 'var(--accent-sampler)' },
  { id: 'sequencer', label: 'Sequencer', accent: 'var(--accent-sequencer)' },
  { id: 'midi', label: 'MIDI', accent: 'var(--accent-midi)' },
  { id: 'daw', label: 'DAW', accent: 'var(--accent-daw)' },
];

export function App() {
  const [ready, setReady] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const project = useStudioStore((s) => s.project);
  const ui = useStudioStore((s) => s.ui);
  const setUi = useStudioStore((s) => s.setUi);

  useGlobalShortcuts();

  useEffect(() => {
    installTestHooks();
    registerTabSwitchStopHandler(() => transportEngine.stopOnTabSwitch());
    registerOnCaptureSaved((assetId) => {
      void runAssetAnalysis(assetId);
    });
    captureManager.init();
    void bootstrapStudio().then(() => {
      setReady(true);
      void captureManager.checkRecoveriesOnStartup();
    });
    const refreshMlHealth = () => {
      void fetchMlHealth(2500).then((h) => {
        useStudioStore.getState().setUi({ mlOnline: Boolean(h) });
      });
    };
    refreshMlHealth();
    const mlPollTimer = window.setInterval(refreshMlHealth, 10_000);
    return () => {
      registerTabSwitchStopHandler(null);
      window.clearInterval(mlPollTimer);
    };
  }, []);

  useEffect(() => {
    let depth = 0;
    const onDragEnter = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) {
        depth++;
        setDragOver(true);
      }
    };
    const onDragOver = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) {
        e.preventDefault();
      }
    };
    const onDragLeave = () => {
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragOver(false);
    };
    const onDrop = (e: DragEvent) => {
      depth = 0;
      setDragOver(false);
      if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
        e.preventDefault();
        useStudioStore.getState().setUi({ importError: undefined });
        void importAudioFiles(Array.from(e.dataTransfer.files)).then((res) => {
          if (res.errors.length > 0) {
            useStudioStore.getState().setUi({
              sidebarOpen: true,
              importError: res.errors.map((err) => err.userMessage).join('\n'),
            });
          }
        });
      }
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, []);

  const selectedAsset = ui.selectedAssetId ? project.assets[ui.selectedAssetId] : undefined;

  if (!ready) {
    return (
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 14,
          height: '100vh',
          background: 'var(--bg-1)',
          color: 'var(--text-secondary)',
        }}
      >
        <SynplerLogoMark size={44} />
        <span style={{ fontFamily: 'var(--font-display)', fontWeight: 600, fontSize: 15, color: 'var(--text-primary)' }}>
          Opening Synpler Studio…
        </span>
      </div>
    );
  }

  return (
    <div className="shell">
      <TopBar onOpenSettings={() => setSettingsOpen(true)} />
      <CaptureBanners />

      {ui.activeScreen === 'projects' ? (
        <div className="workspace" style={{ overflow: 'auto' }}>
          <ProjectsScreen />
        </div>
      ) : (
        <div className="workspace">
          <LibrarySidebar />

          <main className="main-area">
            <nav className="tab-bar">
              <div className="mode-pills" role="tablist">
                {TABS.map((t) => {
                  const active = ui.activeTab === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      className={`tab-btn ${active ? 'active' : ''}`}
                      style={
                        active
                          ? {
                              borderColor: `color-mix(in srgb, ${t.accent} 45%, transparent)`,
                              boxShadow: `0 2px 10px rgba(0,0,0,0.35), inset 0 -2px 0 ${t.accent}`,
                            }
                          : {
                              borderColor: 'transparent',
                              boxShadow: 'none',
                            }
                      }
                      onClick={() => {
                        if (!active) {
                          transportEngine.stopOnTabSwitch();
                          setUi({ activeTab: t.id });
                        }
                      }}
                    >
                      <span
                        className="status-dot"
                        style={{
                          width: 7,
                          height: 7,
                          background: active ? t.accent : 'var(--text-muted)',
                          boxShadow: active ? `0 0 8px ${t.accent}` : undefined,
                        }}
                      />
                      <span>{t.label}</span>
                    </button>
                  );
                })}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span className="badge-chip mono" style={{ padding: '4px 10px' }}>
                  {project.bpm.toFixed(1)} BPM · 4/4
                </span>
                <span className="badge-chip mono" style={{ padding: '4px 10px', color: 'var(--text-muted)' }}>
                  48 kHz / 24-bit
                </span>
              </div>
            </nav>

            <section className="tab-content">
              {ui.activeTab === 'lab' && <LabView asset={selectedAsset} />}

              {ui.activeTab === 'sampler' && <SamplerView />}

              {ui.activeTab === 'sequencer' && <SequencerView />}

              {ui.activeTab === 'midi' && <MidiView />}

              {ui.activeTab === 'daw' && <DawView />}
            </section>
          </main>
        </div>
      )}

      {dragOver && (
        <div className="drop-overlay">
          <SynplerLogoMark size={48} />
          <div>Drop audio files to import into Synpler</div>
        </div>
      )}

      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
    </div>
  );
}
