import { useJarvis, type PilotGesture, type PlanPoint } from '../contract';
import { useStore } from '../../core/store';
import { activeBuilding, fromSite } from '../../core/site';
import { walkState } from '../../render/WalkMode';

export { default as PilotCam, type PilotCamProps, type PilotCamFacing } from './PilotCam';
export { default as PilotCorner } from './PilotCorner';
export { default as PilotCompanion } from './PilotCompanion';

/** A plan point worth pointing at when none is given: ahead of the walker, else the selection or first item. */
function defaultTarget(): PlanPoint {
  const s = useStore.getState(), p = s.project;
  if (s.view === 'walk') {
    const c = Math.cos(walkState.yaw), n = Math.sin(walkState.yaw);
    const at = { x: walkState.x + c * 3 - n * 1.2, y: walkState.y + n * 3 + c * 1.2 };
    const b = activeBuilding(p);
    return walkState.site && b ? fromSite(b, at) : at;
  }
  const it = p.items.find(i => i.id === s.selection[0]) ?? p.items[0];
  return it ? { x: it.position.x, y: it.position.y } : { x: p.hall.width / 2, y: p.hall.depth / 2 };
}

/** Play a gesture now (restarts it when it is already showing). */
export function playGesture(g: PilotGesture, target?: PlanPoint | null) {
  const j = useJarvis.getState();
  const t = target !== undefined ? target : g === 'point' || g === 'place' ? j.target ?? defaultTarget() : j.target;
  j.set({ gesture: 'idle' });
  j.set({ gesture: g, target: t });
}

if (import.meta.env.DEV && typeof window !== 'undefined') {
  (window as unknown as { __pilot: { gesture: typeof playGesture } }).__pilot = { gesture: playGesture };
}
