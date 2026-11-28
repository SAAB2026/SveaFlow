import { useEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { Fog, Vector3, type PerspectiveCamera } from 'three';
import { useStore } from '../core/store';
import { footprint, pointInPoly, polygonArea, rad } from '../core/geometry';
import { buildingFootprint, fromSite, resolvedBuildings, toSite } from '../core/site';
import type { Building, Hall, Item, Project, Vec2, ViewMode } from '../core/types';
import { setVeil, useWorld, veil } from './scene/world';

const EYE = 1.65, R = 0.25, WALK = 1.4, RUN = 3.4, STRIDE = 1.6, BOB = 0.032;
const EDGE = 0.15;            // m past a wall line before the walker counts as inside or outside
const SITE_FAR = 1500, FOG_NEAR = 70, FOG_FAR = 620;

/**
 * Live pose, read by the walk HUD. x, y and yaw are in the drawn world: site coordinates on the compound,
 * the active building's plan inside it. yaw 0 faces east, positive turns toward south; heading is yaw on the site.
 */
export const walkState = { x: 0, y: 0, yaw: 0, heading: 0, site: false };
export const WALK_TO_EVENT = 'sveaflow:walk-to';
/** Building the walker is stepping into right now, so the camera rig can keep the walk instead of flying. */
export const walkLink = { crossing: '' };

interface Pose { x: number; y: number; yaw: number }
interface CamPose extends Pose { h: number; pitch: number }
interface Anim { t0: number; ms: number; from: CamPose; to: Pose }
interface Resume extends Pose { buildingId: string; site: boolean; pitch: number }

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const activeOf = (p: Project) => p.buildings.find(b => b.id === p.activeBuildingId);
const inside = (h: Hall, p: Vec2, m = 0) => p.x > m && p.y > m && p.x < h.width - m && p.y < h.depth - m;
const rotVec = (v: Vec2, deg: number): Vec2 => {
  const t = rad(deg), c = Math.cos(t), s = Math.sin(t);
  return { x: v.x * c + v.y * s, y: -v.x * s + v.y * c };
};

// Where the walk was opened from (Esc goes back there) and where to pick up after the camera rig remounts it.
let cameFrom: ViewMode = 'orbit';
let fresh = false;
let resume: Resume | null = null;
useStore.subscribe((s, prev) => {
  if (s.view === 'walk' && prev.view !== 'walk') { cameFrom = prev.view; fresh = true; }
});

function distToPoly(p: Vec2, poly: Vec2[]): number {
  if (pointInPoly(p, poly)) return 0;
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const dx = b.x - a.x, dy = b.y - a.y;
    const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1), 0, 1);
    best = Math.min(best, Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)));
  }
  return best;
}

export function distToItem(p: Vec2, it: Item): number {
  return distToPoly(p, footprint(it));
}

/** Pose that stands 0.9 m in front of an item, looking at it. */
export function operatorPose(it: Item) {
  const t = (it.rotation * Math.PI) / 180;
  const fx = Math.sin(t), fy = Math.cos(t);
  const k = it.size.d / 2 + 0.9;
  return { x: it.position.x + fx * k, y: it.position.y + fy * k, yaw: Math.atan2(-fy, -fx) };
}

/** Walls block the walker except across an opening on them. Hall-local coordinates. */
function wallBlocked(hall: Hall, x: number, y: number): boolean {
  for (const w of hall.walls) {
    const dx = w.b.x - w.a.x, dy = w.b.y - w.a.y, L2 = dx * dx + dy * dy || 1;
    const t = clamp(((x - w.a.x) * dx + (y - w.a.y) * dy) / L2, 0, 1);
    if (Math.hypot(x - (w.a.x + t * dx), y - (w.a.y + t * dy)) >= w.thickness / 2 + R) continue;
    const L = Math.sqrt(L2), tp = t * L;
    const off = (pt: Vec2) => Math.abs((pt.x - w.a.x) * dy - (pt.y - w.a.y) * dx) / L;
    let open = false;
    for (const o of hall.openings) {
      if (off(o.a) > 0.05 || off(o.b) > 0.05) continue;
      const ta = ((o.a.x - w.a.x) * dx + (o.a.y - w.a.y) * dy) / L;
      const tb = ((o.b.x - w.a.x) * dx + (o.b.y - w.a.y) * dy) / L;
      if (tp > Math.min(ta, tb) + R && tp < Math.max(ta, tb) - R) { open = true; break; }
    }
    if (!open) return true;
  }
  return false;
}

function blockedInside(p: Project, x: number, y: number): boolean {
  for (const it of p.items) {
    if (it.elevation >= EYE + 0.1) continue;
    if (pointInPoly({ x, y }, footprint(it, R))) return true;
  }
  return wallBlocked(p.hall, x, y);
}

function blockedOnSite(p: Project, x: number, y: number): boolean {
  for (const b of p.buildings) {
    const hall = b.id === p.activeBuildingId ? p.hall : b.doc.hall;
    const l = fromSite(b, { x, y });
    if (l.x < -2 || l.y < -2 || l.x > hall.width + 2 || l.y > hall.depth + 2) continue;
    if (wallBlocked(hall, l.x, l.y)) return true;
  }
  const m = 30;
  return x < -m || y < -m || x > p.site.width + m || y > p.site.depth + m;
}

/** On the compound: just inside the main gate (else the parking), looking toward the buildings. */
export function siteStartPose(p: Project): Pose {
  const bs = resolvedBuildings(p);
  const centres = bs.map(b => toSite(b, { x: b.doc.hall.width / 2, y: b.doc.hall.depth / 2 }));
  const c = centres.length
    ? { x: centres.reduce((s, v) => s + v.x, 0) / centres.length, y: centres.reduce((s, v) => s + v.y, 0) / centres.length }
    : { x: p.site.width / 2, y: p.site.depth / 2 };
  const els = p.site.elements;
  const gate = els.find(e => e.kind === 'gate' && e.position && /main/i.test(e.name ?? '')) ?? els.find(e => e.kind === 'gate' && e.position);
  const park = els.find(e => e.kind === 'parking' && (e.polygon?.length ?? 0) > 2);
  let at: Vec2 = gate?.position
    ?? (park ? { x: park.polygon!.reduce((s, v) => s + v.x, 0) / park.polygon!.length, y: park.polygon!.reduce((s, v) => s + v.y, 0) / park.polygon!.length } : { x: c.x, y: p.site.depth - 4 });
  const dx = c.x - at.x, dy = c.y - at.y, L = Math.hypot(dx, dy) || 1;
  const k = Math.min(4, L * 0.3);
  at = { x: at.x + (dx / L) * k, y: at.y + (dy / L) * k };
  return { x: at.x, y: at.y, yaw: Math.atan2(dy, dx) };
}

/** Inside a hall: just in from its main door, looking into the room. */
function hallStartPose(hall: Hall): Pose {
  const o = hall.openings.find(x => x.kind === 'door') ?? hall.openings.find(x => x.kind === 'gate');
  const c = { x: hall.width / 2, y: hall.depth / 2 };
  if (o) {
    const m = { x: (o.a.x + o.b.x) / 2, y: (o.a.y + o.b.y) / 2 };
    const dx = c.x - m.x, dy = c.y - m.y, L = Math.hypot(dx, dy) || 1;
    return { x: m.x + (dx / L) * 1.6, y: m.y + (dy / L) * 1.6, yaw: Math.atan2(dy, dx) };
  }
  return { x: Math.min(1.5, c.x), y: c.y, yaw: 0 };
}

/** Standing 2.6 m outside a building's nearest door, facing it. Site coordinates. */
export function doorPose(b: Building, from: Vec2): Pose {
  const h = b.doc.hall, me = fromSite(b, from), c = { x: h.width / 2, y: h.depth / 2 };
  let best = null as Hall['openings'][number] | null, bd = Infinity;
  for (const o of h.openings) {
    const d = Math.hypot((o.a.x + o.b.x) / 2 - me.x, (o.a.y + o.b.y) / 2 - me.y) + (o.kind === 'emergency' ? 40 : 0);
    if (d < bd) { bd = d; best = o; }
  }
  let m: Vec2, n: Vec2;
  if (best) {
    m = { x: (best.a.x + best.b.x) / 2, y: (best.a.y + best.b.y) / 2 };
    const dx = best.b.x - best.a.x, dy = best.b.y - best.a.y, L = Math.hypot(dx, dy) || 1;
    n = { x: -dy / L, y: dx / L };
    if ((m.x - c.x) * n.x + (m.y - c.y) * n.y < 0) n = { x: -n.x, y: -n.y };
  } else {
    m = { x: clamp(me.x, 0, h.width), y: clamp(me.y, 0, h.depth) };
    const dx = me.x - m.x, dy = me.y - m.y, L = Math.hypot(dx, dy);
    n = L > 1e-3 ? { x: dx / L, y: dy / L } : { x: 0, y: 1 };
  }
  const s = toSite(b, { x: m.x + n.x * 2.6, y: m.y + n.y * 2.6 });
  return { x: s.x, y: s.y, yaw: wrap(Math.atan2(-n.y, -n.x) - rad(b.rotation)) };
}

export interface WalkTarget { id: string; name: string; tag?: string; d: number }

/** Nearest buildings (on the compound) or equipment (inside), closest first. */
export function walkTargets(p: Project, limit = 5): WalkTarget[] {
  const pt = { x: walkState.x, y: walkState.y };
  const list: WalkTarget[] = walkState.site
    ? resolvedBuildings(p).map(b => ({ id: b.id, name: b.name, d: distToPoly(pt, buildingFootprint(b)) }))
    : p.items.map(it => ({ id: it.id, name: it.name, tag: it.label, d: distToItem(pt, it) }));
  return list.sort((a, b) => a.d - b.d).slice(0, limit);
}

/** The room or building the walker is in, else the nearest building. */
export function walkPlace(p: Project): { name: string; inside: boolean } {
  const pt = { x: walkState.x, y: walkState.y };
  if (walkState.site) {
    const t = walkTargets(p, 1)[0];
    if (t && t.d < 40) return { name: t.name, inside: false };
    const el = p.site.elements.find(e => e.name && (e.polygon?.length ?? 0) > 2 && pointInPoly(pt, e.polygon!));
    return { name: el?.name ?? t?.name ?? p.name, inside: !!el };
  }
  const b = activeOf(p);
  const hallArea = p.hall.width * p.hall.depth;
  let room: { name: string; area: number } | null = null;
  for (const z of p.zones) {
    if (z.polygon.length < 3 || !pointInPoly(pt, z.polygon)) continue;
    const area = polygonArea(z.polygon);
    if (area < hallArea * 0.5 && (!room || area < room.area)) room = { name: z.name, area };
  }
  const name = b?.name ?? p.name;
  return { name: room ? room.name : name, inside: true }; // the breadcrumb already names the building
}

export default function WalkMode() {
  const camera = useThree(s => s.camera);
  const gl = useThree(s => s.gl);
  const scene = useThree(s => s.scene);
  const invalidate = useThree(s => s.invalidate);
  const keys = useRef(new Set<string>());
  const pitch = useRef(0);
  const anim = useRef<Anim | null>(null);
  const vel = useRef({ x: 0, y: 0 });
  const bob = useRef({ phase: 0, amp: 0 });
  const fade = useRef(0);
  const far = useRef(0);
  const leaving = useRef(false);
  const home = useRef(''); // building whose plan walkState is in while inside
  const ran = useRef(false); // a frame has run (a development double mount has not)
  const cam = camera as PerspectiveCamera;

  const camPose = (): CamPose => {
    const d = cam.getWorldDirection(new Vector3());
    return { x: cam.position.x, y: cam.position.z, h: cam.position.y, yaw: Math.atan2(d.z, d.x), pitch: Math.asin(clamp(d.y, -1, 1)) };
  };

  const place = (x: number, h: number, z: number, yaw: number, p: number) => {
    cam.position.set(x, h, z);
    cam.lookAt(x + Math.cos(yaw) * Math.cos(p), h + Math.sin(p), z + Math.sin(yaw) * Math.cos(p));
  };

  const startAnim = (from: CamPose, to: Pose) => {
    const d = Math.hypot(to.x - from.x, to.y - from.y, EYE - from.h);
    anim.current = { t0: performance.now(), ms: reduced() ? 1 : clamp(420 + d * 22, 500, 1900), from, to };
    vel.current = { x: 0, y: 0 };
    invalidate();
  };

  const setWorld = (site: boolean) => {
    walkState.site = site;
    const w = site ? 'site' : 'building';
    if (useWorld.getState().world !== w) useWorld.setState({ world: w });
    cam.far = site ? Math.max(far.current, SITE_FAR) : far.current;
    cam.updateProjectionMatrix();
  };

  /** Carry the walker between the compound and the active building's plan; the camera follows at once. */
  const swapWorld = (site: boolean) => {
    const b = activeOf(useStore.getState().project);
    if (!b || site === walkState.site) return;
    const v = site ? toSite(b, walkState) : fromSite(b, walkState);
    const vv = rotVec(vel.current, site ? b.rotation : -b.rotation);
    walkState.x = v.x; walkState.y = v.y;
    walkState.yaw = wrap(walkState.yaw + (site ? -1 : 1) * rad(b.rotation));
    vel.current = vv;
    anim.current = null;
    setWorld(site);
    place(walkState.x, EYE, walkState.y, walkState.yaw, pitch.current);
    fade.current = 0.55;
    invalidate();
  };

  /** Step through another building's door: it becomes the active one and the walk carries on inside. */
  const enterOther = (b: Building) => {
    const l = fromSite(b, walkState);
    const yaw = wrap(walkState.yaw + rad(b.rotation));
    swapWorld(false); // the camera rig expects the camera in the current building's plan while it switches
    walkState.x = l.x; walkState.y = l.y; walkState.yaw = yaw;
    home.current = b.id;
    resume = { buildingId: b.id, site: false, x: l.x, y: l.y, yaw, pitch: pitch.current };
    walkLink.crossing = b.id;
    leaving.current = true;
    useStore.getState().apply({ t: 'enterBuilding', id: b.id }, 'Open building');
    requestAnimationFrame(() => { walkLink.crossing = ''; leaving.current = false; invalidate(); });
  };

  useEffect(() => {
    const prev = { fov: cam.fov, near: cam.near, far: cam.far };
    ran.current = false;
    far.current = cam.far;
    cam.fov = 70; cam.near = 0.05; cam.updateProjectionMatrix();
    walkState.site = false;

    const s = useStore.getState(), p = s.project, b = activeOf(p);
    home.current = p.activeBuildingId;
    const from = camPose();
    const entry = fresh;
    fresh = false;
    const back = !entry && resume && resume.buildingId === p.activeBuildingId ? resume : null;
    resume = null;
    let to: Pose;
    pitch.current = 0;
    const onSite = (back?.site || (entry && (cameFrom === 'site' || cameFrom === 'world'))) && !!b;
    if (onSite && b) {
      // The rig arrives in the building's plan; carry the camera onto the compound before walking out.
      const v = toSite(b, from);
      from.x = v.x; from.y = v.y; from.yaw = wrap(from.yaw - rad(b.rotation));
      setWorld(true);
      fade.current = 0.6;
      to = back ?? siteStartPose(p);
    } else {
      const sel = p.items.find(i => i.id === s.selection[0]);
      to = back ?? (sel ? operatorPose(sel) : hallStartPose(p.hall));
      if (!back && !sel && blockedInside(p, to.x, to.y)) to = { x: 1, y: Math.min(6.2, p.hall.depth / 2), yaw: 0 };
      setWorld(false);
    }
    walkState.x = from.x; walkState.y = from.y; walkState.yaw = from.yaw;
    startAnim(from, to);

    const leave = () => {
      const v = cameFrom === 'walk' ? 'orbit' : cameFrom;
      useStore.getState().set({ view: v });
    };
    // Leaving the walk by any route: hand the camera back in the building's plan, where the rig expects it.
    const unsub = useStore.subscribe((st, pv) => { if (pv.view === 'walk' && st.view !== 'walk') swapWorld(false); });

    const onKey = (e: KeyboardEvent, isDown: boolean) => {
      const tg = e.target as HTMLElement | null;
      if (tg && (tg.tagName === 'INPUT' || tg.tagName === 'TEXTAREA' || tg.isContentEditable)) return;
      if (isDown && e.key === 'Escape') { leave(); return; }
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
      if (anim.current) { drag.x = e.clientX; drag.y = e.clientY; return; }
      walkState.yaw = wrap(walkState.yaw + (e.clientX - drag.x) * 0.004);
      pitch.current = clamp(pitch.current - (e.clientY - drag.y) * 0.004, -1.2, 1.2);
      drag.x = e.clientX; drag.y = e.clientY;
      invalidate();
    };
    const up = (e: PointerEvent) => { if (drag && e.pointerId === drag.id) drag = null; };
    el.addEventListener('pointerdown', down);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);

    const warp = (e: Event) => {
      const id = (e as CustomEvent<{ id: string }>).detail?.id;
      const pr = useStore.getState().project;
      if (walkState.site) {
        const bd = resolvedBuildings(pr).find(x => x.id === id);
        if (bd) startAnim(camPose(), doorPose(bd, walkState));
        return;
      }
      const it = pr.items.find(i => i.id === id);
      if (it) startAnim(camPose(), operatorPose(it));
    };
    window.addEventListener(WALK_TO_EVENT, warp);

    return () => {
      unsub();
      const pr = useStore.getState().project;
      if (ran.current) resume = { buildingId: walkState.site ? pr.activeBuildingId : home.current, site: walkState.site, x: walkState.x, y: walkState.y, yaw: walkState.yaw, pitch: pitch.current };
      else { fresh = entry; resume = back; } // unmounted before any frame: the next mount starts the same way
      walkState.site = false;
      window.removeEventListener('keydown', kd);
      window.removeEventListener('keyup', ku);
      window.removeEventListener('blur', blur);
      el.removeEventListener('pointerdown', down);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      window.removeEventListener(WALK_TO_EVENT, warp);
      el.style.touchAction = prevTouch;
      cam.fov = prev.fov; cam.near = prev.near; cam.far = prev.far; cam.updateProjectionMatrix();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The building came over while the walk stayed mounted: pick up at the doorway inside.
  useEffect(() => useStore.subscribe((st, pv) => {
    if (st.project.activeBuildingId === pv.project.activeBuildingId || !resume || resume.buildingId !== st.project.activeBuildingId) return;
    walkState.x = resume.x; walkState.y = resume.y; walkState.yaw = resume.yaw;
    home.current = resume.buildingId;
    resume = null;
    setWorld(false);
    fade.current = 0.6;
  }), []); // eslint-disable-line react-hooks/exhaustive-deps

  useFrame((_, delta) => {
    if (leaving.current) return;
    ran.current = true;
    const dt = Math.min(delta, 0.1);
    const a = anim.current;
    let ey = EYE, sway = 0;
    if (a) {
      const k = Math.min(1, (performance.now() - a.t0) / a.ms);
      const e = k * k * (3 - 2 * k);
      walkState.x = a.from.x + (a.to.x - a.from.x) * e;
      walkState.y = a.from.y + (a.to.y - a.from.y) * e;
      ey = a.from.h + (EYE - a.from.h) * e;
      walkState.yaw = wrap(a.from.yaw + wrap(a.to.yaw - a.from.yaw) * e);
      pitch.current = a.from.pitch * (1 - e);
      if (k >= 1) { anim.current = null; walkState.yaw = a.to.yaw; pitch.current = 0; }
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
      const sp = f || r ? (ks.has('shift') ? RUN : WALK) / Math.hypot(f, r) : 0;
      const c = Math.cos(walkState.yaw), s = Math.sin(walkState.yaw);
      const v = vel.current, ease = 1 - Math.exp(-dt * (sp ? 9 : 12));
      v.x += ((c * f - s * r) * sp - v.x) * ease;
      v.y += ((s * f + c * r) * sp - v.y) * ease;
      let speed = Math.hypot(v.x, v.y);
      if (!sp && speed < 0.02) { v.x = 0; v.y = 0; speed = 0; }
      if (speed) {
        const p = useStore.getState().project;
        const hit = walkState.site ? (x: number, y: number) => blockedOnSite(p, x, y) : (x: number, y: number) => blockedInside(p, x, y);
        const { x, y } = walkState, mx = v.x * dt, my = v.y * dt;
        if (!hit(x + mx, y + my)) { walkState.x = x + mx; walkState.y = y + my; }
        else if (!hit(x + mx, y)) { walkState.x = x + mx; v.y = 0; }
        else if (!hit(x, y + my)) { walkState.y = y + my; v.x = 0; }
        else { v.x = 0; v.y = 0; }
        // Through a doorway: the walk moves between the compound and the building's interior.
        if (walkState.site) {
          for (const b of resolvedBuildings(p)) {
            if (!inside(b.doc.hall, fromSite(b, walkState), EDGE)) continue;
            if (b.id === p.activeBuildingId) swapWorld(false); else { enterOther(b); return; }
            break;
          }
        } else if (!inside(p.hall, walkState, -EDGE)) swapWorld(true);
      }
      const moving = speed > 0.05 && !reduced();
      if (moving) bob.current.phase += (speed * dt / STRIDE) * Math.PI * 2;
      const want = moving ? BOB * Math.min(1.5, speed / WALK) : 0;
      bob.current.amp += (want - bob.current.amp) * (1 - Math.exp(-dt * 8));
      ey += Math.sin(bob.current.phase * 2) * bob.current.amp;
      sway = Math.sin(bob.current.phase) * bob.current.amp * 0.6;
      if (f || r || turn || speed || bob.current.amp > 0.001) invalidate();
    }
    const yaw = walkState.yaw;
    const b = activeOf(useStore.getState().project);
    walkState.heading = walkState.site ? yaw : wrap(yaw - rad(b?.rotation ?? 0));
    place(walkState.x - Math.sin(yaw) * sway, ey, walkState.y + Math.cos(yaw) * sway, yaw, pitch.current);
    // A walker's horizon: haze in close on the compound (the rig sizes it for the aerial view).
    if (walkState.site && scene.fog instanceof Fog) { scene.fog.near = FOG_NEAR; scene.fog.far = FOG_FAR; }
    if (fade.current > 0) {
      fade.current = Math.max(0, fade.current - dt / 0.35);
      setVeil(Math.max(veil.shown, fade.current));
      invalidate();
    }
  });

  return null;
}
