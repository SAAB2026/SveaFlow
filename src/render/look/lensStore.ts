import { create } from 'zustand';
import type { Project } from '../../core/types';

export type LensId = 'normal' | 'status' | 'flow' | 'safety' | 'blueprint';

export const LENSES: { id: LensId; name: string }[] = [
  { id: 'normal', name: 'Normal' },
  { id: 'status', name: 'Status' },
  { id: 'flow', name: 'Traffic' },
  { id: 'safety', name: 'Safety' },
  { id: 'blueprint', name: 'Blueprint' },
];

/** Lenses the current building has data for: Flow needs a route, Safety needs a door or exit. */
export function availableLenses(p: Pick<Project, 'flows' | 'items' | 'hall'>): LensId[] {
  const ids = new Set(p.items.map(i => i.id));
  const hasRoute = p.flows.some(f => f.steps.filter(s => ids.has(s.itemId)).length >= 2);
  const hasExit = p.hall.openings.some(o => o.kind === 'door' || o.kind === 'emergency');
  return LENSES.map(l => l.id).filter(id => (id === 'flow' ? hasRoute : id === 'safety' ? hasExit : true));
}

interface LensState {
  lens: LensId;
  setLens: (lens: LensId) => void;
}

export const useLens = create<LensState>(set => ({
  lens: 'normal',
  setLens: lens => set({ lens }),
}));

/** Next available lens after the current one. */
export function nextLens(current: LensId, available: LensId[]): LensId {
  if (!available.length) return 'normal';
  const i = available.indexOf(current);
  return available[(i + 1) % available.length];
}
