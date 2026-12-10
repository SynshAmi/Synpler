import { useEffect, useState } from 'react';
import { BottomEditorDock } from './app/BottomEditorDock.js';
import { CaptureBanners } from './app/CaptureBanners.js';
import { ProjectsScreen } from './app/ProjectsScreen.js';
import { SettingsDialog } from './app/SettingsDialog.js';
import { TopBar } from './app/TopBar.js';
import { useGlobalShortcuts } from './app/useGlobalShortcuts.js';
import { transportEngine } from './audio/engine/transport.js';
import { captureManager, registerOnCaptureSaved } from './capture/capture-manager.js';
import { processInitialHandoff } from './capture/handoff.js';
import { runAssetAnalysis } from './features/analysis/run-analysis.js';
import { DawView } from './features/daw/DawView.js';
import { importAudioFiles } from './features/import/import-files.js';
import { LibrarySidebar } from './features/library/LibrarySidebar.js';
import { fetchMlHealth } from './ml/client.js';
import { placeAssetOnTrackAction } from './state/actions/daw.js';
import { addTrackAction } from './state/actions/project.js';
import { registerTabSwitchStopHandler, useStudioStore } from './state/store.js';
import { bootstrapStudio } from './storage/bootstrap.js';
import { installTestHooks } from './test-hooks.js';
import { SynplerLogoMark } from './ui/Icons.js';

export function App() {
  const [ready, setReady] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const ui = useStudioStore((s) => s.ui);

  useGlobalShortcuts();

  useEffect(() => {
    installTestHooks();
    registerTabSwitchStopHandler(() => transportEngine.stopOnTabSwitch());
    registerOnCaptureSaved((assetId) => {
      void runAssetAnalysis(assetId);
    });
    captureManager.init();
    void bootstrapStudio()
      .then(() => processInitialHandoff())
      .then(() => {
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
          if (res.importedIds.length > 0) {
            const st = useStudioStore.getState();
            const selTrack = st.ui.selectedTrackId
              ? st.project.daw.tracks[st.ui.selectedTrackId]
              : undefined;
            const audioTrack =
              selTrack && (selTrack.kind ?? 'audio') === 'audio'
                ? selTrack
                : Object.values(st.project.daw.tracks).find((t) => (t.kind ?? 'audio') === 'audio');
            const targetTrackId = audioTrack?.id ?? addTrackAction(undefined, 'audio');
            if (targetTrackId) {
              const cid = placeAssetOnTrackAction(
                res.importedIds[0]!,
                targetTrackId,
                st.ui.transportBeat,
              );
              if (cid) {
                useStudioStore.getState().setUi({
                  selectedTrackId: targetTrackId,
                  selectedClipIds: [cid],
                  selectedAssetId: res.importedIds[0]!,
                  bottomEditorOpen: true,
                  bottomEditorMode: 'editor',
                });
              }
            }
          }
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
        <span
          style={{
            fontFamily: 'var(--font-display)',
            fontWeight: 600,
            fontSize: 15,
            color: 'var(--text-primary)',
          }}
        >
          Opening Synpler Studio…
        </span>
      </div>
    );
  }

  const hideArrangementForExpanded = ui.bottomEditorOpen && ui.bottomEditorExpanded;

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

          <main className="main-area" data-testid="arrangement-workspace">
            {!hideArrangementForExpanded && (
              <section className="arrangement-stage">
                <DawView />
              </section>
            )}
            <BottomEditorDock />
          </main>
        </div>
      )}

      {dragOver && (
        <div className="drop-overlay">
          <SynplerLogoMark size={48} />
          <div>Drop audio files to add to Synpler arrangement</div>
        </div>
      )}

      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
    </div>
  );
}
