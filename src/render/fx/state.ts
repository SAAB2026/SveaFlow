import { create } from 'zustand';
import type { Id, Item } from '../../core/types';
import { bounds, footprint } from '../../core/geometry';
import { sceneRef } from '../sceneRef';

// Short-lived building effects shared by the interaction layer and the keyboard shortcuts.

/** Rotation of the placement ghost, turned with R before clicking. */
export const usePlaceFx = create<{ rot: number; rotate: (deg: number) => void; reset: () => void }>(set => ({
  rot: 0,
  rotate: deg => set(s => ({ rot: (((s.rot + deg) % 360) + 360) % 360 })),
  reset: () => set({ rot: 0 }),
}));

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

/** Spring the given items and ripple a ring on the floor around them. */
export function dropFx(items: Pick<Item, 'id' | 'position' | 'rotation' | 'size'>[], color = '#0b5fff') {
  if (!items.length || reducedMotion()) return;
  const now = performance.now();
  for (const i of items) fx.drops.set(i.id, now);
  const b = bounds(items.flatMap(i => footprint(i)));
  const r = Math.hypot(b.x1 - b.x0, b.y1 - b.y0) / 2 + 0.15;
  fx.ring = { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2, r, t0: now, color };
  sceneRef.invalidate();
}

export function shakeFx() {
  if (reducedMotion()) return;
  fx.shake = performance.now();
  sceneRef.invalidate();
}
