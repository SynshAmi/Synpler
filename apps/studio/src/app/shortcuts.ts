import { useStudioStore } from '../state/store.js';

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

export function isModalDialogOpen(target: EventTarget | null): boolean {
  if (target instanceof HTMLElement && target.closest('[role="dialog"]')) {
    return true;
  }
  return Boolean(document.querySelector('[role="dialog"]'));
}

export function shouldIgnoreStudioShortcut(target: EventTarget | null): boolean {
  if (isEditableTarget(target)) return true;
  if (useStudioStore.getState().ui.activeScreen !== 'studio') return true;
  return isModalDialogOpen(target);
}
