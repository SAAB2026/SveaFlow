import { Plane, Raycaster, Vector2, Vector3 } from 'three';
import type { Project } from '../../core/types';
import { sceneRef } from '../../render/sceneRef';
import type { PlanPoint } from '../contract';

// The floor point under the mouse, for "put a bench here". Tracks the pointer over the 3D canvas and
// casts a ray onto the floor plane (world y = 0; world x/z are plan x/y inside a building).

const FRESH_MS = 4000;   // after leaving the canvas, the last point stays valid this long
const STALE_MS = 30000;  // a pointer resting on the canvas this long no longer counts as pointing

let last: { x: number; y: number; at: number; canvas: HTMLCanvasElement } | null = null;
let leftAt = 0;
let stop: (() => void) | null = null;

export function trackPointer(): () => void {
  if (stop || typeof window === 'undefined') return stop ?? (() => {});
  const onMove = (e: PointerEvent) => {
    if (e.target instanceof HTMLCanvasElement) { last = { x: e.clientX, y: e.clientY, at: performance.now(), canvas: e.target }; leftAt = 0; }
    else if (last && !leftAt) leftAt = performance.now();
  };
  window.addEventListener('pointermove', onMove, { passive: true });
  stop = () => { window.removeEventListener('pointermove', onMove); stop = null; };
  return stop;
}

const ray = new Raycaster();
const floor = new Plane(new Vector3(0, 1, 0), 0);
const ndc = new Vector2();
const hit = new Vector3();

export function floorPoint(p: Project): PlanPoint | null {
  const cam = sceneRef.camera;
  if (!last || !cam) return null;
  const now = performance.now();
  if (now - last.at > STALE_MS || (leftAt && now - leftAt > FRESH_MS)) return null;
  const r = last.canvas.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  ndc.set(((last.x - r.left) / r.width) * 2 - 1, -((last.y - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, cam);
  if (!ray.ray.intersectPlane(floor, hit)) return null;
  const x = Math.round(hit.x * 100) / 100, y = Math.round(hit.z * 100) / 100;
  if (x < -0.5 || y < -0.5 || x > p.hall.width + 0.5 || y > p.hall.depth + 0.5) return null;
  return { x, y };
}
