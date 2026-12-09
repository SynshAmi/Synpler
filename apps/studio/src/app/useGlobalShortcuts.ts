import { useEffect } from 'react';
import { transportEngine } from '../audio/engine/transport.js';
import { useStudioStore } from '../state/store.js';
import { isModalDialogOpen, shouldIgnoreStudioShortcut } from './shortcuts.js';

export function useGlobalShortcuts(): void {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Escape' && !isModalDialogOpen(e.target)) {
        transportEngine.stopPreview();
        transportEngine.stopActiveTab();
        return;
      }

      if (shouldIgnoreStudioShortcut(e.target)) return;

      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.altKey) {
        const key = e.key.toLowerCase();
        if (key === 'z' && !e.shiftKey) {
          e.preventDefault();
          useStudioStore.getState().undo();
          return;
        }
        if ((key === 'z' && e.shiftKey) || key === 'y') {
          e.preventDefault();
          useStudioStore.getState().redo();
          return;
        }
      }

      if (e.code === 'Space' && !mod && !e.altKey) {
        e.preventDefault();
        const playing = useStudioStore.getState().ui.transportPlaying;
        if (playing) {
          transportEngine.pauseActiveTab();
        } else {
          void transportEngine.playActiveTab();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
