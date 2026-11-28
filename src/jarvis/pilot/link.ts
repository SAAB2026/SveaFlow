import { Vector3 } from 'three';
import { useJarvis, type JarvisState, type PlanPoint } from '../contract';
import { useStore } from '../../core/store';
import { footprint, pointInPoly } from '../../core/geometry';
import { activeBuilding, toSite } from '../../core/site';
import { makeInput, type PilotInput } from './pose';

// Glue between the assistant state, the app store and the two pilot views.

const nowS = () => performance.now() / 1000;

/** When the current gesture (or its target) started. Restarts one-shot motions and the beam. */
const clock = { t0: -1e3 };
let last = { g: useJarvis.getState().gesture, x: NaN, y: NaN };
const same = (a: number, b: number) => (Number.isNaN(a) && Number.isNaN(b)) || Math.abs(a - b) < 1e-6;

useJarvis.subscribe(s => {
  const x = s.target?.x ?? NaN, y = s.target?.y ?? NaN;
  if (s.gesture !== last.g || !same(x, last.x) || !same(y, last.y)) clock.t0 = nowS();
  last = { g: s.gesture, x, y };
});

export const sinceGesture = () => nowS() - clock.t0;

let reducedQ: MediaQueryList | null = null;
export const reducedMotion = () => {
  if (!reducedQ && typeof window !== 'undefined' && window.matchMedia) reducedQ = window.matchMedia('(prefers-reduced-motion: reduce)');
  return !!reducedQ?.matches;
};

/** Fill the gesture part of a pose input from the assistant state. */
export function readJarvis(inp: PilotInput, s: JarvisState = useJarvis.getState()): PilotInput {
  inp.gesture = s.gesture;
  inp.phase = s.phase;
  inp.since = sinceGesture();
  inp.t = nowS();
  inp.still = reducedMotion();
  return inp;
}

export const newInput = () => readJarvis(makeInput());

/** Height to aim at over a plan point: an item's body when one stands there, else the floor. */
export function targetHeight(p: PlanPoint, place: boolean): number {
  const items = useStore.getState().project.items;
  for (const it of items) {
    if (!pointInPoly(p, footprint(it, 0.15))) continue;
    const h = Math.min(it.size.h, 2.2);
    return it.elevation + (place ? Math.min(h, 1.4) : h * 0.6);
  }
  return place ? 0.02 : 0.05;
}

/** A plan point in the drawn 3D world: the building's own frame, or the compound when the site is drawn. */
export function planToWorld(p: PlanPoint, siteFrame: boolean, place: boolean, out: Vector3): Vector3 {
  const h = targetHeight(p, place);
  const b = activeBuilding(useStore.getState().project);
  const v = siteFrame && b ? toSite(b, p) : p;
  return out.set(v.x, h, v.y);
}

/**
 * Screen position (client pixels) of the assistant's target in the main 3D view, published by the scene so the
 * corner figure can point toward it. Null when no scene is mounted or the point is behind the camera.
 */
export const pilotLink: { project: ((p: PlanPoint) => { x: number; y: number } | null) | null } = { project: null };
