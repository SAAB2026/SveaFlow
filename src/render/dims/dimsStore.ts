import { useEffect } from 'react';
import { create } from 'zustand';
import { useStore } from '../../core/store';

// Dimensions layer: off by default, the user asks for numbers by tapping I in Plan or 3D.

interface DimsState { on: boolean; toggle: () => void }

export const useDims = create<DimsState>(set => ({ on: false, toggle: () => set(s => ({ on: !s.on })) }));

const TAP_MS = 280;      // a longer press is a held key, not a toggle

const typing = () => {
  const el = document.activeElement as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
};

/** Tap I to toggle. A held key or a chord does not, and typing in a field never toggles. */
export function useDimsKey() {
  useEffect(() => {
    let downAt = 0, chord = false;
    const down = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'i') { if (downAt) chord = true; return; }
      if (e.repeat) return;
      downAt = 0;
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || typing()) return;
      const s = useStore.getState();
      if (!s.started || s.modal !== 'none' || (s.view !== 'plan' && s.view !== 'orbit')) return;
      // Event times, not handler times: a heavy frame between press and release must not turn a tap into a hold.
      downAt = e.timeStamp || performance.now();
      chord = false;
    };
    const up = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'i' || !downAt) return;
      const tap = (e.timeStamp || performance.now()) - downAt < TAP_MS && !chord;
      downAt = 0;
      if (!tap) return;
      useDims.getState().toggle();
    };
    const reset = () => { downAt = 0; };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', reset);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', reset);
    };
  }, []);
}
