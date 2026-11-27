import { create } from 'zustand';
import { useStore } from '../../core/store';

// Which world the stage is drawing: the whole compound or the active building's hall.
// The camera rig owns it, so a dive keeps showing the site until the camera has actually arrived.
export type World = 'site' | 'building';

export const useWorld = create<{ world: World }>(() => ({
  world: ['site', 'world'].includes(useStore.getState().view) ? 'site' : 'building',
}));

/** Frosted overlay that hides the cut between the two worlds. The rig drives its opacity per frame. */
export const veil: { el: HTMLDivElement | null; shown: number } = { el: null, shown: 0 };

export function setVeil(o: number) {
  const v = Math.round(o * 1000) / 1000;
  if (v === veil.shown) return;
  veil.shown = v;
  const el = veil.el;
  if (!el) return;
  el.style.opacity = String(v);
  el.style.visibility = v > 0 ? 'visible' : 'hidden';
}
