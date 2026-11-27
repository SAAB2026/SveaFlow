import { useEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import type { PerspectiveCamera } from 'three';
import { useStore } from '../core/store';
import { footprint, pointInPoly } from '../core/geometry';
import type { Item, Vec2 } from '../core/types';

const EYE = 1.65, R = 0.25, WALK = 1.4, RUN = 3, ANIM_MS = 500;

/** Live pose, read by the walk HUD. Plan coordinates; yaw 0 faces east, positive turns toward south. */
export const walkState = { x: 0, y: 0, yaw: 0 };
export const WALK_TO_EVENT = 'sveaflow:walk-to';

export function distToItem(p: Vec2, it: Item): number {
  const poly = footprint(it);
  if (pointInPoly(p, poly)) return 0;
  let best = Infinity;
  for (let i = 0; i < 4; i++) {
    const a = poly[i], b = poly[(i + 1) % 4];
    const dx = b.x - a.x, dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)));
  }
  return best;
}

/** Pose that stands 0.9 m in front of an item, looking at it. */
export function operatorPose(it: Item) {
  const t = (it.rotation * Math.PI) / 180;
  const fx = Math.sin(t), fy = Math.cos(t);
  const k = it.size.d / 2 + 0.9;
  return { x: it.position.x + fx * k, y: it.position.y + fy * k, yaw: Math.atan2(-fy, -fx) };
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

interface Anim {
  t0: number;
  from: { x: number; y: number; h: number; yaw: number; pitch: number };
  to: { x: number; y: number; yaw: number };
}

export default function WalkMode() {
  const camera = useThree(s => s.camera);
  const gl = useThree(s => s.gl);
  const invalidate = useThree(s => s.invalidate);
  const keys = useRef(new Set<string>());
  const pitchRef = useRef(0);
  const anim = useRef<Anim | null>(null);

  const startAnim = (to: { x: number; y: number; yaw: number }) => {
    const cam = camera as PerspectiveCamera;
    const d = cam.getWorldDirection(cam.position.clone());
    anim.current = {
      t0: performance.now(),
      from: { x: cam.position.x, y: cam.position.z, h: cam.position.y, yaw: Math.atan2(d.z, d.x), pitch: Math.asin(Math.max(-1, Math.min(1, d.y))) },
      to,
    };
    invalidate();
  };

  useEffect(() => {
    const cam = camera as PerspectiveCamera;
    const prevFov = cam.fov, prevNear = cam.near;
    cam.fov = 70; cam.near = 0.05; cam.updateProjectionMatrix();

    const s = useStore.getState();
    const sel = s.project.items.find(i => i.id === s.selection[0]);
    const start = sel ? operatorPose(sel) : { x: 1, y: 6.2, yaw: 0 };
    walkState.x = start.x; walkState.y = start.y; walkState.yaw = start.yaw;
    pitchRef.current = 0;
    startAnim(start);

    const onKey = (e: KeyboardEvent, isDown: boolean) => {
      const tg = e.target as HTMLElement | null;
      if (tg && (tg.tagName === 'INPUT' || tg.tagName === 'TEXTAREA' || tg.isContentEditable)) return;
      if (isDown && e.key === 'Escape') { useStore.getState().set({ view: 'orbit' }); return; }
      const k = e.key.toLowerCase();
      if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'shift'].includes(k)) {
        if (k.startsWith('arrow')) e.preventDefault();
        if (isDown) keys.current.add(k); else keys.current.delete(k);
        invalidate();
      }
    };
    const kd = (e: KeyboardEvent) => onKey(e, true);
    const ku = (e: KeyboardEvent) => onKey(e, false);
    const blur = () => keys.current.clear();
    window.addEventListener('keydown', kd);
    window.addEventListener('keyup', ku);
    window.addEventListener('blur', blur);

    const el = gl.domElement;
    const prevTouch = el.style.touchAction;
    el.style.touchAction = 'none';
    let drag: { id: number; x: number; y: number } | null = null;
    const down = (e: PointerEvent) => { drag = { id: e.pointerId, x: e.clientX, y: e.clientY }; };
    const move = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.id) return;
      walkState.yaw = wrap(walkState.yaw + (e.clientX - drag.x) * 0.004);
      pitchRef.current = Math.max(-1.2, Math.min(1.2, pitchRef.current - (e.clientY - drag.y) * 0.004));
      drag.x = e.clientX; drag.y = e.clientY;
      anim.current = null;
      invalidate();
    };
    const up = (e: PointerEvent) => { if (drag && e.pointerId === drag.id) drag = null; };
    el.addEventListener('pointerdown', down);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);

    const warp = (e: Event) => {
      const id = (e as CustomEvent<{ id: string }>).detail?.id;
      const it = useStore.getState().project.items.find(i => i.id === id);
      if (it) startAnim(operatorPose(it));
    };
    window.addEventListener(WALK_TO_EVENT, warp);

    return () => {
      window.removeEventListener('keydown', kd);
      window.removeEventListener('keyup', ku);
      window.removeEventListener('blur', blur);
      el.removeEventListener('pointerdown', down);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      window.removeEventListener(WALK_TO_EVENT, warp);
      el.style.touchAction = prevTouch;
      cam.fov = prevFov; cam.near = prevNear; cam.updateProjectionMatrix();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const blocked = (x: number, y: number) => {
    const { project } = useStore.getState();
    const p = { x, y };
    for (const it of project.items) {
      if (it.elevation >= EYE + 0.1) continue;
      if (pointInPoly(p, footprint(it, R))) return true;
    }
    const { hall } = project;
    for (const w of hall.walls) {
      const dx = w.b.x - w.a.x, dy = w.b.y - w.a.y, L2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((x - w.a.x) * dx + (y - w.a.y) * dy) / L2));
      const d = Math.hypot(x - (w.a.x + t * dx), y - (w.a.y + t * dy));
      if (d >= w.thickness / 2 + R) continue;
      const L = Math.sqrt(L2);
      let open = false;
      for (const o of hall.openings) {
        const off = (pt: Vec2) => Math.abs((pt.x - w.a.x) * dy - (pt.y - w.a.y) * dx) / L;
        if (off(o.a) > 0.05 || off(o.b) > 0.05) continue;
        const ta = ((o.a.x - w.a.x) * dx + (o.a.y - w.a.y) * dy) / L;
        const tb = ((o.b.x - w.a.x) * dx + (o.b.y - w.a.y) * dy) / L;
        const tp = t * L;
        if (tp > Math.min(ta, tb) + R && tp < Math.max(ta, tb) - R) { open = true; break; }
      }
      if (!open) return true;
    }
    return x < -3 || y < -3 || x > hall.width + 3 || y > hall.depth + 3;
  };

  useFrame((_, delta) => {
    const cam = camera as PerspectiveCamera;
    const dt = Math.min(delta, 0.1);
    const a = anim.current;
    let ex: number, ez: number, ey = EYE;
    if (a) {
      const k = Math.min(1, (performance.now() - a.t0) / ANIM_MS);
      const e = k * k * (3 - 2 * k);
      ex = a.from.x + (a.to.x - a.from.x) * e;
      ez = a.from.y + (a.to.y - a.from.y) * e;
      ey = a.from.h + (EYE - a.from.h) * e;
      walkState.x = ex; walkState.y = ez;
      walkState.yaw = wrap(a.from.yaw + wrap(a.to.yaw - a.from.yaw) * e);
      pitchRef.current = a.from.pitch * (1 - e);
      if (k >= 1) { anim.current = null; walkState.yaw = a.to.yaw; pitchRef.current = 0; }
      invalidate();
    } else {
      const ks = keys.current;
      let f = 0, r = 0, turn = 0;
      if (ks.has('w') || ks.has('arrowup')) f += 1;
      if (ks.has('s') || ks.has('arrowdown')) f -= 1;
      if (ks.has('d')) r += 1;
      if (ks.has('a')) r -= 1;
      if (ks.has('arrowright')) turn += 1;
      if (ks.has('arrowleft')) turn -= 1;
      if (turn) walkState.yaw = wrap(walkState.yaw + turn * 1.8 * dt);
      if (f || r) {
        const sp = (ks.has('shift') ? RUN : WALK) * dt / Math.hypot(f, r);
        const c = Math.cos(walkState.yaw), s = Math.sin(walkState.yaw);
        const mx = (c * f - s * r) * sp, my = (s * f + c * r) * sp;
        const { x, y } = walkState;
        if (!blocked(x + mx, y + my)) { walkState.x = x + mx; walkState.y = y + my; }
        else if (!blocked(x + mx, y)) walkState.x = x + mx;
        else if (!blocked(x, y + my)) walkState.y = y + my;
      }
      if (f || r || turn) invalidate();
      ex = walkState.x; ez = walkState.y;
    }
    const p = pitchRef.current, yaw = walkState.yaw;
    cam.position.set(ex, ey, ez);
    cam.lookAt(ex + Math.cos(yaw) * Math.cos(p), ey + Math.sin(p), ez + Math.sin(yaw) * Math.cos(p));
  });

  return null;
}
