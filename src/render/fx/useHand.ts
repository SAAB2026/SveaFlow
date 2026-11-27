import { useEffect, useRef } from 'react';
import { useThree } from '@react-three/fiber';
import { useStore } from '../../core/store';
import * as sfx from '../../ui/sfx';
import { hand, turnHeld } from './state';

/** Pixel-mode wheels (most mice in Chromium, every trackpad) report many events per gesture: one turn per 120 ms. */
const STEP_MS = 120;
const LINE_STEP_MS = 40;

/**
 * Building-game controls over the canvas while something is held or carried:
 * the wheel turns it (90° a notch, Shift 15°) instead of zooming, right-click cancels a new item
 * or hands the press to the carrier (delete or cancel), and the browser menu never opens on the canvas.
 * `active` says whether this layer owns the current view.
 */
export function useHand(active: () => boolean) {
  const get = useThree(s => s.get);
  const activeRef = useRef(active);
  activeRef.current = active;

  useEffect(() => {
    const el = get().gl.domElement;
    let acc = 0, lastStep = 0, lastRight = 0;

    const onWheel = (e: WheelEvent) => {
      if (e.target !== el || !activeRef.current()) return;
      if (!hand.rotate && !useStore.getState().placing) return;
      e.preventDefault();
      e.stopPropagation();
      // Shift+wheel arrives as horizontal scroll in some browsers.
      const raw = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      acc += raw;
      const unit = e.deltaMode === 1 ? 1 : e.deltaMode === 2 ? 0.01 : 40;
      const now = performance.now();
      if (Math.abs(acc) < unit || now - lastStep < (e.deltaMode === 0 ? STEP_MS : LINE_STEP_MS)) { if (now - lastStep < STEP_MS) acc = 0; return; }
      const dir = acc > 0 ? -1 : 1;
      acc = 0;
      lastStep = now;
      if (turnHeld(dir * (e.shiftKey ? 15 : 90))) sfx.snap();
    };

    /** One right press, however many events report it. */
    const secondary = (): boolean => {
      const now = performance.now();
      if (now - lastRight < 300) return true;
      if (hand.secondary) { lastRight = now; hand.secondary(); return true; }
      const s = useStore.getState();
      if (s.placing) { lastRight = now; s.set({ placing: null }); sfx.undo(); return true; }
      return false;
    };

    const onDown = (e: PointerEvent | MouseEvent) => {
      if (e.button !== 2 || e.target !== el || !activeRef.current()) return;
      if (secondary()) { e.preventDefault(); e.stopPropagation(); }
    };
    // A right press while the left button is already down (carrying) arrives as a chorded pointermove.
    const onChord = (e: PointerEvent) => {
      if (e.button !== 2 || !(e.buttons & 2) || !hand.secondary || !activeRef.current()) return;
      if (secondary()) e.stopPropagation();
    };
    const onMenu = (e: MouseEvent) => { if (e.target === el) e.preventDefault(); };

    const cap = { capture: true } as const;
    window.addEventListener('wheel', onWheel, { capture: true, passive: false });
    window.addEventListener('pointerdown', onDown, cap);
    window.addEventListener('mousedown', onDown, cap);
    window.addEventListener('pointermove', onChord, cap);
    window.addEventListener('contextmenu', onMenu, cap);
    return () => {
      window.removeEventListener('wheel', onWheel, cap);
      window.removeEventListener('pointerdown', onDown, cap);
      window.removeEventListener('mousedown', onDown, cap);
      window.removeEventListener('pointermove', onChord, cap);
      window.removeEventListener('contextmenu', onMenu, cap);
    };
  }, [get]);
}
