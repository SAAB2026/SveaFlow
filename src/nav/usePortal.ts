import { useEffect, useRef } from 'react';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { useStore } from '../core/store';
import { buildingFootprint, resolvedBuildings } from '../core/site';
import { pointInPoly, rad } from '../core/geometry';
import { useNav } from './navStore';
import { atLimit, COOLDOWN_MS, crossing, drain, EMPTY, isFull, notchAmount, push, type Dir, type Pressure } from './scale';

const caster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
const xf = new THREE.Matrix4();
const inv = new THREE.Matrix4();
const box = new THREE.Box3();
const hit = new THREE.Vector3();
const local = new THREE.Ray();
const quat = new THREE.Quaternion();
const pos = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);
const ONE = new THREE.Vector3(1, 1, 1);

/** The building under the pointer on the site (nearest hit on its box), else the one holding the orbit target. */
function buildingAt(e: WheelEvent, canvas: HTMLElement, cam: THREE.Camera, target: THREE.Vector3): { id: string; point: [number, number, number] } | null {
  const r = canvas.getBoundingClientRect();
  ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  caster.setFromCamera(ndc, cam);
  const buildings = resolvedBuildings(useStore.getState().project);
  let best: { id: string; point: [number, number, number] } | null = null, bestD = Infinity;
  for (const b of buildings) {
    const { width: W, depth: D, height: H } = b.doc.hall;
    xf.compose(pos.set(b.origin.x, 0, b.origin.y), quat.setFromAxisAngle(UP, rad(b.rotation)), ONE);
    inv.copy(xf).invert();
    local.copy(caster.ray).applyMatrix4(inv);
    box.min.set(0, 0, 0);
    box.max.set(W, Math.max(H, 1), D);
    if (!local.intersectBox(box, hit)) continue;
    hit.applyMatrix4(xf);
    const d = hit.distanceTo(caster.ray.origin);
    if (d < bestD) { bestD = d; best = { id: b.id, point: [hit.x, hit.y, hit.z] }; }
  }
  if (best) return best;
  const b = buildings.find(x => pointInPoly({ x: target.x, y: target.z }, buildingFootprint(x)));
  return b ? { id: b.id, point: [target.x, 0, target.z] } : null;
}

/**
 * Powers-of-ten crossings. Normal zoom is left to the orbit controls; only wheel input that arrives while they
 * already sit at their zoom limit builds pressure, and a full push moves one level up or down.
 */
export function usePortal() {
  const controls = useThree(s => s.controls) as unknown as OrbitControlsImpl | null;
  const gl = useThree(s => s.gl);
  const connected = useThree(s => s.events.connected) as HTMLElement | undefined;
  const invalidate = useThree(s => s.invalidate);
  const ctrlRef = useRef(controls);
  ctrlRef.current = controls;
  const pressure = useRef<Pressure>(EMPTY);
  const cooldown = useRef(0);
  const blocked = useRef(0);
  const raf = useRef(0);

  useEffect(() => {
    const el = connected ?? gl.domElement;
    const nav = useNav.getState;

    const clear = () => {
      pressure.current = EMPTY;
      const n = nav();
      if (n.pressure !== 0 || n.dir || n.target) n.set({ pressure: 0, dir: null, target: null, anchor: null });
    };

    const loop = () => {
      raf.current = 0;
      const p = drain(pressure.current, performance.now());
      pressure.current = p;
      if (p.value <= 0) { clear(); invalidate(); return; }
      nav().set({ pressure: p.value });
      invalidate();
      raf.current = requestAnimationFrame(loop);
    };
    const kick = () => { if (!raf.current) raf.current = requestAnimationFrame(loop); };

    const cross = (view: string, dir: Dir, target: string | null) => {
      clear();
      cooldown.current = performance.now() + COOLDOWN_MS;
      const s = useStore.getState();
      if (view === 'site' && dir === 'in' && target) {
        if (target !== s.project.activeBuildingId) s.apply({ t: 'enterBuilding', id: target });
        s.set({ view: 'orbit' });
      } else if (view === 'site' && dir === 'out') s.set({ view: 'world' });
      else if (dir === 'out') s.set({ view: 'site', focus: { kind: 'building', id: s.project.activeBuildingId, t: Date.now() } });
    };

    const onWheel = (e: WheelEvent) => {
      const now = performance.now();
      nav().set({ zoomAt: now });
      const c = ctrlRef.current;
      const s = useStore.getState();
      if (!c || !c.enabled || c.enableZoom === false || e.deltaY === 0 || !s.started || s.modal !== 'none') return;
      if (now < blocked.current) { blocked.current = now + 450; return; } // Esc holds until the wheel rests
      if (now < cooldown.current) return;
      const dir: Dir = e.deltaY < 0 ? 'in' : 'out';
      if (!crossing(s.view, dir)) { clear(); return; }
      // Read the limit before the controls apply this notch: only input past an already reached limit counts.
      const cam = c.object as THREE.PerspectiveCamera | THREE.OrthographicCamera;
      const limit = (cam as THREE.OrthographicCamera).isOrthographicCamera
        ? atLimit(dir === 'out' ? 'in' : 'out', cam.zoom, c.minZoom, c.maxZoom)
        : atLimit(dir, c.getDistance(), c.minDistance, c.maxDistance);
      if (!limit) { clear(); return; }
      let target: string | null = null, anchor: [number, number, number] | null = null;
      if (s.view === 'site' && dir === 'in') {
        const b = buildingAt(e, gl.domElement, cam, c.target);
        if (!b) { clear(); return; }
        target = b.id;
        anchor = b.point;
      }
      const n = nav();
      const base = n.dir === dir && n.target === target ? pressure.current : EMPTY;
      const p = push(base, notchAmount(e.deltaY, e.deltaMode, e.ctrlKey), now);
      pressure.current = p;
      n.set({ pressure: p.value, dir, target, anchor });
      invalidate();
      if (isFull(p)) cross(s.view, dir, target);
      else kick();
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || (pressure.current.value <= 0 && !nav().dir)) return;
      blocked.current = performance.now() + 450;
      clear();
      invalidate();
    };

    el.addEventListener('wheel', onWheel, { capture: true, passive: true });
    window.addEventListener('keydown', onKey);
    return () => {
      el.removeEventListener('wheel', onWheel, { capture: true });
      window.removeEventListener('keydown', onKey);
      if (raf.current) cancelAnimationFrame(raf.current);
      raf.current = 0;
      clear();
    };
  }, [connected, gl, invalidate]);

  // A new set of controls (view change or camera flight) starts from rest.
  useEffect(() => {
    pressure.current = EMPTY;
    const n = useNav.getState();
    if (n.pressure !== 0 || n.dir) n.set({ pressure: 0, dir: null, target: null, anchor: null });
  }, [controls]);
}
