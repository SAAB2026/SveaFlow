import { useEffect } from 'react';
import { useStore } from '../core/store';
import type { Project } from '../core/types';
import { flushSave, unsavedWork } from '../services/autosave';

// The open project is saved in the browser as it changes; closing or reloading asks first only while recent edits are
// not stored yet (the browser refused the write, or it is still running) and the project was not saved to a file.

let saved: Project | null = null;

/** Call after the project was written to a file: leaving is free again until the next edit. */
export function markSaved() { saved = useStore.getState().project; }

/** The history holds an edit (moving between buildings is not one). */
export function hasEdits(): boolean { return useStore.getState().past.length > 0; }

export function useLeaveGuard() {
  useEffect(() => {
    const onLeave = (e: BeforeUnloadEvent) => {
      if (useStore.getState().project === saved || !hasEdits() || !unsavedWork()) return;
      void flushSave();
      e.preventDefault();
    };
    window.addEventListener('beforeunload', onLeave);
    return () => window.removeEventListener('beforeunload', onLeave);
  }, []);
}
