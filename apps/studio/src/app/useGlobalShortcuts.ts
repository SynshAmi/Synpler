import { useEffect } from 'react';
import { transportEngine } from '../audio/engine/transport.js';
import { useStudioStore } from '../state/store.js';

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
}

export function useGlobalShortcuts(): void {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;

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
        return;
      }

      if (e.code === 'Escape') {
        transportEngine.stopPreview();
        transportEngine.stopActiveTab();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
