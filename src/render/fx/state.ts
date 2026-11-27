import { create } from 'zustand';
import type { Id, Item, Vec2 } from '../../core/types';
import { useStore, type Op } from '../../core/store';
import { bounds, footprint } from '../../core/geometry';
import { easeOutBack } from '../scene/lift';
import { sceneRef } from '../sceneRef';

// Short-lived building effects shared by the interaction layers and the keyboard shortcuts.

const TAUGHT_KEY = 'sveaflow.rotateTaught';
const readTaught = () => { try { return localStorage.getItem(TAUGHT_KEY) === '1'; } catch { return false; } };

/** Rotation of the placement ghost (wheel, Q/E/R before clicking) and whether the rotate hint has been learned. */
export const usePlaceFx = create<{ rot: number; taught: boolean; rotate: (deg: number) => void; reset: () => void; learn: () => void }>(set => ({
  rot: 0,
  taught: readTaught(),
  rotate: deg => set(s => ({ rot: (((s.rot + deg) % 360) + 360) % 360 })),
  reset: () => set({ rot: 0 }),
  learn: () => set(s => {
    if (s.taught) return s;
    try { localStorage.setItem(TAUGHT_KEY, '1'); } catch { /* storage unavailable */ }
    return { taught: true };
  }),
}));

/**
 * What the pointer is carrying right now. The active interaction layer fills these while a drag is live,
 * so the wheel, right-click and keyboard shortcuts act on the carried thing instead of the camera.
 */
export const hand = {
  rotate: null as ((deg: number) => void) | null,
  /** Right-click while carrying. */
  secondary: null as (() => void) | null,
  /** Esc while carrying. */
  cancel: null as (() => void) | null,
};

export const clearHand = () => { hand.rotate = hand.secondary = hand.cancel = null; };

/** Turn whatever is held: the carried thing first, otherwise the placement ghost. */
export function turnHeld(deg: number): boolean {
  if (hand.rotate) hand.rotate(deg);
  else if (useStore.getState().placing) usePlaceFx.getState().rotate(deg);
  else return false;
  usePlaceFx.getState().learn();
  return true;
}

export interface Ring { x: number; y: number; r: number; t0: number; color: string }

export const fx = {
  /** Item id -> start time of its drop spring. */
  drops: new Map<Id, number>(),
  /** Item ids lifted while being dragged. */
  carried: [] as Id[],
  ring: null as Ring | null,
  /** Start time of the placement ghost's "not here" shake. */
  shake: 0,
};

let reduced: MediaQueryList | null = null;
export const reducedMotion = () => {
  if (!reduced && typeof window !== 'undefined' && window.matchMedia) reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  return !!reduced?.matches;
};

/** Ripple a ring on the floor. */
export function ringFx(c: Vec2, r: number, color = '#0b5fff') {
  if (reducedMotion()) return;
  fx.ring = { x: c.x, y: c.y, r, t0: performance.now(), color };
  sceneRef.invalidate();
}

/** Spring the given items and ripple a ring on the floor around them. */
export function dropFx(items: Pick<Item, 'id' | 'position' | 'rotation' | 'size'>[], color = '#0b5fff') {
  if (!items.length || reducedMotion()) return;
  const now = performance.now();
  for (const i of items) fx.drops.set(i.id, now);
  const b = bounds(items.flatMap(i => footprint(i)));
  ringFx({ x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 }, Math.hypot(b.x1 - b.x0, b.y1 - b.y0) / 2 + 0.15, color);
}

export function shakeFx() {
  if (reducedMotion()) return;
  fx.shake = performance.now();
  sceneRef.invalidate();
}

/** Throw away the live drag preview: the project returns to its state before the gesture, with no history entry. */
export function cancelGesture() {
  const s = useStore.getState();
  if (s.gestureBase) useStore.setState({ project: s.gestureBase, gestureBase: null });
}

let back: { end: () => void } | null = null;

/**
 * Glide a carried thing back to where it was picked up (frame(e) previews it at eased progress e, 0 -> 1
 * with a small overshoot), then drop the gesture so nothing is recorded.
 */
export function springBack(frame: (e: number) => Op | Op[], done?: () => void, ms = 300) {
  finishSpringBack();
  let raf = 0;
  const t0 = performance.now();
  const end = () => {
    cancelAnimationFrame(raf);
    back = null;
    cancelGesture();
    done?.();
  };
  if (reducedMotion() || typeof requestAnimationFrame === 'undefined') { end(); return; }
  const step = () => {
    const k = (performance.now() - t0) / ms;
    if (k >= 1) { end(); return; }
    useStore.getState().preview(frame(easeOutBack(k)));
    raf = requestAnimationFrame(step);
  };
  back = { end };
  raf = requestAnimationFrame(step);
}

/** Jump a running spring-back to its end (before starting another drag). */
export const finishSpringBack = () => { back?.end(); };

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function toast(message: string, ms = 2600) {
  useStore.getState().set({ toast: message });
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { if (useStore.getState().toast === message) useStore.getState().set({ toast: null }); }, ms);
}

/** Open a building: make it active and switch to its 3D view. */
export function enterBuildingView(id: Id) {
  const s = useStore.getState();
  if (!s.project.buildings.some(b => b.id === id)) return;
  if (id !== s.project.activeBuildingId) s.apply({ t: 'enterBuilding', id }, 'Open building');
  s.set({ view: 'orbit', hover: null, placing: null });
  s.select([]);
}

/** Building id from a selection or hover key ('b:<id>'). */
export const buildingKey = (key: string | null | undefined): Id | null => (key && key.startsWith('b:') ? key.slice(2) : null);
