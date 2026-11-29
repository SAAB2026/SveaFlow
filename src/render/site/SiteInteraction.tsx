import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { Html, Line } from '@react-three/drei';
import { useStore, uid } from '../../core/store';
import type { Building, Id, SiteElement, SiteElementKind, Size3, Vec2 } from '../../core/types';
import { bounds, footprint, rad, toPlan } from '../../core/geometry';
import { resolvedBuildings } from '../../core/site';
import {
  KERB_TOL, buildingCentre, outsideSite, overlapsBuilding, quarterTurn, snapBuilding, snapBuildingAt, snapSiteBox,
  type BuildingSnap, type Guide,
} from '../../core/snap';
import { isSiteAsset, siteElementKindOf, templateIdOf } from '../../catalog/siteCatalog';
import { buildingFromTemplate } from '../../data/templates';
import DropRing from '../fx/DropRing';
import { useHand } from '../fx/useHand';
import { ACCENT, CarryShadow, FootPlate, RotateHint, WARN, noRaycast, tag, type Plate } from '../fx/Hints';
import {
  buildingKey, clearHand, enterBuildingView, finishSpringBack, fx, hand, reducedMotion, ringFx, shakeFx, springBack, usePlaceFx,
} from '../fx/state';
import { cloneBuilding, dropHeld, useClip } from '../../core/actions';
import * as sfx from '../../ui/sfx';
import { LogIn } from 'lucide-react';
import css from './EnterPill.module.css';

// Site view handling: hover, select, open and move buildings, and place buildings and outdoor things
// from the library. Pointer events are read from the canvas directly, so it works next to any site renderer
// that tags each building's root group with userData.buildingId.

const DRAG_PX = 4;
const PILL_OUT_MS = 150;
const LIFT = 0.8;          // a carried building rises this far, metres
const SHAKE_MS = 320;
const ELEMENT_GRID = 0.5;
const ndc = new THREE.Vector2();
const caster = new THREE.Raycaster();
const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const tmp = new THREE.Vector3();

type Held =
  /** A new building from a template, or (no template) a copy of one already on the site. */
  | { kind: 'building'; templateId?: string; proto: Building }
  | { kind: 'element'; el: SiteElementKind; size: Size3; name: string };

type Drag = { cx: number; cy: number; active: boolean; pointerId: number; alt: boolean } & (
  | { kind: 'building'; id: Id; p0: Vec2; c0: Vec2; rot: number; last: Vec2 }
  | { kind: 'place'; shift: boolean }
  | { kind: 'empty' }
);
type BuildingDrag = Extract<Drag, { kind: 'building' }>;

interface Carry { plate: Plate; guides: Guide[]; issue: string | null }
interface Ghost { plate: Plate; centre: Vec2; rot: number; h: number; guides: Guide[]; issue: string | null; origin?: Vec2 }

const issueOf = (r: Pick<BuildingSnap, 'outside' | 'overlap'>) => (r.outside ? 'Outside site' : r.overlap ? 'Overlaps' : null);
const plateOf = (poly: Vec2[]): Plate => {
  const b = bounds(poly);
  return { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2, rot: 0, w: b.x1 - b.x0, d: b.y1 - b.y0 };
};
const guideKey = (gs: Guide[]) => gs.map(g => `${g.a.x.toFixed(2)},${g.a.y.toFixed(2)}`).sort().join('|');
const r4 = (p: Vec2): Vec2 => ({ x: +p.x.toFixed(4), y: +p.y.toFixed(4) });

function buildingIdOf(o: THREE.Object3D | null): Id | null {
  for (let x = o; x; x = x.parent) if (typeof x.userData?.buildingId === 'string') return x.userData.buildingId as Id;
  return null;
}

/** Top-most groups tagged with a building id (optionally one building only). */
function buildingRoots(scene: THREE.Object3D, only?: Id): THREE.Object3D[] {
  const out: THREE.Object3D[] = [];
  const walk = (o: THREE.Object3D) => {
    for (const c of o.children) {
      if (!c.visible) continue;
      const id = c.userData?.buildingId;
      if (typeof id === 'string') { if (!only || id === only) out.push(c); }
      else walk(c);
    }
  };
  walk(scene);
  return out;
}

/** A new outdoor element centred at `c`, turned `rot` degrees. */
function makeElement(kind: SiteElementKind, size: Size3, c: Vec2, rot: number, name: string): SiteElement {
  const id = uid('e');
  const at = { position: c, rotation: rot };
  if (kind === 'parking' || kind === 'lawn' || kind === 'yard') return { id, kind, name, polygon: footprint({ ...at, size }).map(r4) };
  if (kind === 'road' || kind === 'walkway' || kind === 'fence') {
    return { id, kind, name, path: [r4(toPlan(at, -size.w / 2, 0)), r4(toPlan(at, size.w / 2, 0))], width: size.d };
  }
  return { id, kind, ...(kind === 'tree' ? {} : { name }), position: r4(c), rotation: rot, size: { ...size } };
}

export default function SiteInteraction({ children }: { children?: ReactNode }) {
  const get = useThree(s => s.get);
  const placing = useStore(s => s.placing);
  const clipHeld = useClip(s => s.held);
  const view = useStore(s => s.view);
  const [ghost, setGhostState] = useState<Ghost | null>(null);
  const [carry, setCarry] = useState<Carry | null>(null);
  /**
   * A clicked building's "Enter" pill, at the spot that was clicked. Any press outside it, or the selection moving on,
   * fades it out (`out`) before it goes.
   */
  const [enterAt, setEnterAt] = useState<{ id: Id; at: [number, number, number]; screen: [number, number]; out?: boolean } | null>(null);
  const live = enterAt && !enterAt.out ? enterAt : null;
  useEffect(() => {
    if (!live) return;
    const close = () => {
      setEnterAt(p => (p === live ? { ...p, out: true } : p));
      window.setTimeout(() => setEnterAt(p => (p?.out && p.id === live.id && p.at === live.at ? null : p)), PILL_OUT_MS);
    };
    const onPress = (e: PointerEvent) => { if (!(e.target as HTMLElement | null)?.closest?.(`.${css.pill}`)) close(); };
    window.addEventListener('pointerdown', onPress, true);
    const unsub = useStore.subscribe(s => {
      if (s.view !== 'site' || s.selection.length !== 1 || s.selection[0] !== `b:${live.id}`) close();
    });
    return () => { window.removeEventListener('pointerdown', onPress, true); unsub(); };
  }, [live]);
  const ghostRef = useRef<Ghost | null>(null);
  const drag = useRef<Drag | null>(null);
  const lastPt = useRef<{ p: Vec2; alt: boolean } | null>(null);
  const lastClient = useRef<{ x: number; y: number } | null>(null);
  const lastGuides = useRef('');
  const lastBad = useRef(false);
  const shakeRef = useRef<THREE.Group>(null);
  const lift = useRef<{ id: Id | null; objs: THREE.Object3D[]; base: number[]; off: number }>({ id: null, objs: [], base: [], off: 0 });

  useHand(() => { const s = useStore.getState(); return s.view === 'site' && s.tool === 'select'; });

  const held = useMemo<Held | null>(() => {
    if (!placing && clipHeld?.kind === 'building') return { kind: 'building', proto: clipHeld.building };
    if (!placing || !isSiteAsset(placing)) return null;
    const tid = templateIdOf(placing.id);
    if (tid) {
      try { return { kind: 'building', templateId: tid, proto: buildingFromTemplate(tid, { x: 0, y: 0 }) }; } catch { return null; }
    }
    const el = siteElementKindOf(placing.id);
    return el ? { kind: 'element', el, size: { ...placing.size }, name: placing.name } : null;
  }, [placing, clipHeld]);
  const heldRef = useRef(held);
  heldRef.current = held;

  const setGhost = (g: Ghost | null) => { ghostRef.current = g; setGhostState(g); };
  const el = () => get().gl.domElement;
  const cursor = (c: string) => { el().style.cursor = c; };
  const setControls = (enabled: boolean) => {
    const c = get().controls as unknown as { enabled?: boolean } | null;
    if (c && 'enabled' in c) c.enabled = enabled;
  };

  const aim = (cx: number, cy: number) => {
    const { camera } = get();
    const r = el().getBoundingClientRect();
    ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    caster.setFromCamera(ndc, camera);
  };
  const groundAt = (cx: number, cy: number): Vec2 | null => {
    aim(cx, cy);
    return caster.ray.intersectPlane(ground, tmp) ? { x: tmp.x, y: tmp.z } : null;
  };
  /** The building under the pointer and the spot on it that was hit. */
  const buildingHit = (cx: number, cy: number): { id: Id; point: THREE.Vector3 } | null => {
    aim(cx, cy);
    for (const h of caster.intersectObjects(buildingRoots(get().scene), true)) {
      const id = buildingIdOf(h.object);
      if (id) return { id, point: h.point.clone() };
    }
    return null;
  };
  const buildingAt = (cx: number, cy: number): Id | null => buildingHit(cx, cy)?.id ?? null;

  const tick = (guides: Guide[]) => {
    const key = guideKey(guides);
    if (key && key !== lastGuides.current) sfx.snap();
    lastGuides.current = key;
  };

  // ---- placing buildings and outdoor things ----

  const updateGhost = (p: Vec2, alt: boolean) => {
    const h = heldRef.current;
    if (!h) return;
    lastPt.current = { p, alt };
    const s = useStore.getState();
    const rot = usePlaceFx.getState().rot;
    let g: Ghost;
    if (h.kind === 'building') {
      const r = snapBuildingAt(s.project, h.proto, p, rot, alt ? { grid: 0, tol: 0 } : {});
      const plate = plateOf(r.footprint);
      g = { plate, centre: { x: plate.x, y: plate.y }, rot: r.rotation, h: h.proto.doc.hall.height, guides: r.guides, issue: issueOf(r), origin: r.origin };
    } else {
      const local = bounds(footprint({ position: { x: 0, y: 0 }, rotation: rot, size: h.size }));
      const r = snapSiteBox(s.project.site, local, p, alt ? { grid: 0, tol: 0 } : { grid: ELEMENT_GRID, tol: h.el === 'tree' ? 0 : KERB_TOL });
      const centre = r4(r.delta);
      const poly = footprint({ position: centre, rotation: rot, size: h.size });
      const issue = outsideSite(s.project.site, poly) ? 'Outside site' : overlapsBuilding(s.project, poly) ? 'Overlaps' : null;
      g = { plate: { x: centre.x, y: centre.y, rot, w: h.size.w, d: h.size.d }, centre, rot, h: Math.max(0.05, h.size.h), guides: r.guides, issue };
    }
    tick(g.guides);
    cursor(g.issue ? 'not-allowed' : 'copy');
    setGhost(g);
  };

  const placeHeld = (keep: boolean) => {
    const h = heldRef.current, g = ghostRef.current, s = useStore.getState();
    const copy = h?.kind === 'building' && !h.templateId;
    if (!h || !g || (!s.placing && !copy)) return;
    if (g.issue) { sfx.invalid(); shakeFx(); return; }
    if (h.kind === 'building' && g.origin) {
      let b: Building;
      if (h.templateId) {
        try { b = buildingFromTemplate(h.templateId, g.origin); } catch { return; }
      } else b = h.proto;
      b = { ...b, origin: g.origin, rotation: g.rot };
      if (s.project.buildings.some(x => x.id === b.id)) b = { ...b, id: uid('b') };
      s.apply({ t: 'addBuilding', building: b }, `Add ${b.name}`);
      s.select([`b:${b.id}`]);
    } else if (h.kind === 'element') {
      const e = makeElement(h.el, h.size, g.centre, g.rot, h.name);
      s.apply({ t: 'setSite', site: { ...s.project.site, elements: [...s.project.site.elements, e] } }, `Add ${h.name}`);
    }
    ringFx(g.centre, Math.hypot(g.plate.w, g.plate.d) / 2 + (h.kind === 'building' ? 1.5 : 0.4));
    sfx.drop();
    // Shift keeps the thing in hand for placing several in a row; a copy is renewed so each drop is its own building.
    if (copy && h.kind === 'building') {
      if (keep) useClip.setState({ held: { kind: 'building', building: cloneBuilding(useStore.getState().project, { ...h.proto, rotation: g.rot }) } });
      else dropHeld();
    } else if (keep && lastPt.current) updateGhost(lastPt.current.p, lastPt.current.alt);
    else s.set({ placing: null });
  };

  /** A copy in hand answers the wheel, Q/E, right-click and Esc like anything else held. */
  const armHeld = () => {
    const h = heldRef.current;
    if (drag.current || h?.kind !== 'building' || h.templateId) return;
    hand.rotate = deg => usePlaceFx.getState().rotate(deg);
    hand.secondary = hand.cancel = () => { dropHeld(); sfx.undo(); };
  };

  // ---- moving buildings ----

  const moveBuilding = (d: BuildingDrag, p: Vec2) => {
    d.last = p;
    const s = useStore.getState();
    const centre = { x: d.c0.x + p.x - d.p0.x, y: d.c0.y + p.y - d.p0.y };
    const r = snapBuilding(s.project, d.id, centre, d.rot, d.alt ? { grid: 0, tol: 0 } : {});
    if (!r) return;
    s.preview({ t: 'updateBuilding', id: d.id, patch: { origin: r.origin, rotation: r.rotation } });
    const issue = issueOf(r);
    lastBad.current = !!issue;
    tick(r.guides);
    cursor(issue ? 'not-allowed' : 'grabbing');
    setCarry({ plate: plateOf(r.footprint), guides: r.guides, issue });
  };

  const rotateBuilding = (deg: number) => {
    const d = drag.current;
    if (!d || d.kind !== 'building' || !d.active) return;
    d.rot = quarterTurn(d.rot + (deg >= 0 ? 90 : -90));
    moveBuilding(d, d.last);
  };

  /** Glide a building back to where it was picked up; nothing is recorded. */
  const returnBuilding = (id: Id) => {
    const s = useStore.getState();
    const from = s.project.buildings.find(b => b.id === id);
    const to = s.gestureBase?.buildings.find(b => b.id === id);
    if (!from || !to) { finishSpringBack(); return; }
    const a = from.origin;
    springBack(e => ({ t: 'updateBuilding', id, patch: { rotation: to.rotation, origin: { x: a.x + (to.origin.x - a.x) * e, y: a.y + (to.origin.y - a.y) * e } } }), () => {
      const b = resolvedBuildings(useStore.getState().project).find(x => x.id === id);
      if (b) ringFx(buildingCentre(b), Math.hypot(b.doc.hall.width, b.doc.hall.depth) / 2 + 1.5);
    });
  };

  // ---- pointer plumbing ----

  const release = (): Drag | null => {
    const d = drag.current;
    drag.current = null;
    clearHand();
    lift.current.id = null;
    if (d) { try { el().releasePointerCapture(d.pointerId); } catch { /* not captured */ } }
    setControls(true);
    setCarry(null);
    lastGuides.current = '';
    cursor('auto');
    armHeld();
    return d;
  };

  /** Right-click or Esc while carrying a building: it goes back (buildings are removed from their menu only). */
  const cancelCarry = () => {
    const d = release();
    if (d?.kind === 'building' && d.active) { returnBuilding(d.id); sfx.undo(); }
  };

  const latest = useRef({ updateGhost, placeHeld, moveBuilding, rotateBuilding, release, cancelCarry, returnBuilding, groundAt, buildingAt, buildingHit });
  latest.current = { updateGhost, placeHeld, moveBuilding, rotateBuilding, release, cancelCarry, returnBuilding, groundAt, buildingAt, buildingHit };

  useEffect(() => {
    lastGuides.current = '';
    usePlaceFx.getState().reset();
    if (!held) { setGhost(null); lastPt.current = null; if (!drag.current) clearHand(); return; }
    sfx.pick();
    if (held.kind === 'building' && !held.templateId) {
      // A copy keeps the original's turn and shows up under the pointer straight away.
      usePlaceFx.setState({ rot: held.proto.rotation });
      armHeld();
      const c = lastClient.current;
      const p = c && groundAt(c.x, c.y);
      if (p) updateGhost(p, false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [held]);

  // A building copy in hand stays on the site, and gives way to anything taken from the library.
  useEffect(() => { if (view !== 'site' && useClip.getState().held?.kind === 'building') dropHeld(); }, [view]);
  useEffect(() => { if (placing) dropHeld(); }, [placing]);
  useEffect(() => () => { if (useClip.getState().held?.kind === 'building') dropHeld(); }, []);

  useEffect(() => usePlaceFx.subscribe((st, prev) => {
    if (st.rot !== prev.rot && lastPt.current) latest.current.updateGhost(lastPt.current.p, lastPt.current.alt);
  }), []);

  useEffect(() => {
    const canvas = el();
    let raf = 0;
    let pending: PointerEvent | null = null;

    const hoverNow = () => {
      raf = 0;
      const e = pending;
      pending = null;
      if (!e || drag.current) return;
      const s = useStore.getState();
      if (s.view !== 'site' || s.tool !== 'select') return;
      const L = latest.current;
      if (s.placing || heldRef.current) {
        if (heldRef.current) { const p = L.groundAt(e.clientX, e.clientY); if (p) L.updateGhost(p, e.altKey); }
        return;
      }
      const id = L.buildingAt(e.clientX, e.clientY);
      const key = id ? `b:${id}` : null;
      if (key !== s.hover && (key || buildingKey(s.hover))) s.set({ hover: key });
      if (id) cursor('grab');
      else if (canvas.style.cursor === 'grab') cursor('auto');
    };

    const onDown = (e: PointerEvent) => {
      const s = useStore.getState();
      if (e.button !== 0 || e.target !== canvas || s.view !== 'site' || s.tool !== 'select' || drag.current) return;
      finishSpringBack();
      const L = latest.current;
      const base = { cx: e.clientX, cy: e.clientY, active: false, pointerId: e.pointerId, alt: e.altKey };
      if (s.placing || heldRef.current) {
        if (!heldRef.current) return;
        const p = L.groundAt(e.clientX, e.clientY);
        if (p) L.updateGhost(p, e.altKey);
        drag.current = { ...base, kind: 'place', shift: e.shiftKey || e.ctrlKey || e.metaKey };
        return;
      }
      const id = L.buildingAt(e.clientX, e.clientY);
      const p0 = L.groundAt(e.clientX, e.clientY);
      const b = id ? resolvedBuildings(useStore.getState().project).find(x => x.id === id) : undefined;
      if (b && p0) {
        // Runs before the camera controls see the press, so pressing a building never orbits the view.
        setControls(false);
        drag.current = { ...base, kind: 'building', id: b.id, p0, c0: buildingCentre(b), rot: b.rotation, last: p0 };
      } else drag.current = { ...base, kind: 'empty' };
    };

    const onMove = (e: PointerEvent) => {
      const d = drag.current;
      if (!d) {
        if (e.target !== canvas) return;
        lastClient.current = { x: e.clientX, y: e.clientY };
        pending = e;
        if (!raf) raf = requestAnimationFrame(hoverNow);
        return;
      }
      d.alt = e.altKey;
      if (!d.active) {
        if (Math.hypot(e.clientX - d.cx, e.clientY - d.cy) < DRAG_PX) return;
        d.active = true;
        if (d.kind === 'building') {
          try { canvas.setPointerCapture(d.pointerId); } catch { /* pointer gone */ }
          const s = useStore.getState();
          s.select([`b:${d.id}`]);
          if (s.hover) s.set({ hover: null });
          lastBad.current = false;
          lift.current.id = d.id;
          hand.rotate = deg => latest.current.rotateBuilding(deg);
          hand.secondary = () => latest.current.cancelCarry();
          hand.cancel = () => latest.current.cancelCarry();
          sfx.pick();
        }
      }
      if (d.kind === 'building') {
        const p = latest.current.groundAt(e.clientX, e.clientY);
        if (p) latest.current.moveBuilding(d, p);
      }
    };

    const onUp = () => {
      if (!drag.current) return;
      const bad = lastBad.current;
      const d = latest.current.release();
      if (!d) return;
      const s = useStore.getState();
      if (d.kind === 'building') {
        if (!d.active) {
          s.select([`b:${d.id}`]);
          const hit = latest.current.buildingHit(d.cx, d.cy);
          if (hit?.id === d.id) setEnterAt({ id: d.id, at: [hit.point.x, hit.point.y, hit.point.z], screen: [d.cx, d.cy] });
          return;
        }
        if (bad) { sfx.invalid(); latest.current.returnBuilding(d.id); return; }
        s.endGesture('Move building');
        const b = resolvedBuildings(useStore.getState().project).find(x => x.id === d.id);
        if (b) ringFx(buildingCentre(b), Math.hypot(b.doc.hall.width, b.doc.hall.depth) / 2 + 1.5);
        sfx.drop();
      } else if (d.kind === 'place') {
        if (!d.active) latest.current.placeHeld(d.shift);
      } else if (!d.active && s.selection.some(k => buildingKey(k))) s.select([]);
    };

    const onDouble = (e: MouseEvent) => {
      const s = useStore.getState();
      if (e.target !== canvas || s.view !== 'site' || s.placing || heldRef.current || s.tool !== 'select') return;
      const id = latest.current.buildingAt(e.clientX, e.clientY);
      if (id) enterBuildingView(id);
    };

    const onLeave = () => {
      if (drag.current) return;
      const s = useStore.getState();
      if (buildingKey(s.hover)) s.set({ hover: null });
      if (ghostRef.current) setGhost(null);
    };

    const cap = { capture: true } as const;
    window.addEventListener('pointerdown', onDown, cap);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    canvas.addEventListener('dblclick', onDouble);
    canvas.addEventListener('pointerleave', onLeave);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener('pointerdown', onDown, cap);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('dblclick', onDouble);
      canvas.removeEventListener('pointerleave', onLeave);
      if (drag.current) {
        const d = latest.current.release();
        if (d?.kind === 'building' && d.active) useStore.getState().endGesture('Move building');
      }
      const s = useStore.getState();
      if (buildingKey(s.hover)) s.set({ hover: null });
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [get]);

  // Carried building rises and settles back on release; the placement ghost shakes when refused.
  useFrame(({ invalidate, scene }, dt) => {
    const L = lift.current;
    const want = L.id ? LIFT : 0;
    if (L.id && !L.objs.length) {
      L.objs = buildingRoots(scene, L.id);
      L.base = L.objs.map(o => o.position.y);
    }
    if (L.objs.length) {
      L.off += (want - L.off) * (reducedMotion() ? 1 : 1 - Math.exp(-Math.min(dt, 0.05) * 18));
      if (!L.id && L.off < 0.005) L.off = 0;
      L.objs.forEach((o, k) => { o.position.y = L.base[k] + L.off; });
      if (!L.id && L.off === 0) { L.objs = []; L.base = []; }
      else invalidate();
    }
    const g = shakeRef.current;
    if (g && fx.shake) {
      const k = (performance.now() - fx.shake) / SHAKE_MS;
      if (k >= 1) { fx.shake = 0; g.position.x = 0; }
      else { g.position.x = 0.4 * Math.sin(k * Math.PI * 7) * (1 - k); invalidate(); }
    }
  });

  const g = held ? ghost : null;
  const ghostColor = g?.issue ? WARN : ACCENT;
  const guides = carry?.guides ?? g?.guides ?? [];

  return (
    <>
      {children}
      <DropRing />

      {g && held && (
        <>
          <group position={[g.centre.x, 0, g.centre.y]} rotation-y={held.kind === 'building' ? 0 : rad(g.rot)}>
            <group ref={shakeRef}>
              {held.kind === 'element' && held.el === 'tree' ? (
                <mesh position-y={g.h / 2} raycast={noRaycast}>
                  <coneGeometry args={[g.plate.w / 2, g.h, 16]} />
                  <meshStandardMaterial color={ghostColor} transparent opacity={0.35} depthWrite={false} />
                </mesh>
              ) : (
                <mesh position-y={g.h / 2} raycast={noRaycast}>
                  <boxGeometry args={[g.plate.w, g.h, g.plate.d]} />
                  <meshStandardMaterial color={ghostColor} transparent opacity={0.3} depthWrite={false} />
                </mesh>
              )}
            </group>
          </group>
          <FootPlate p={g.plate} bad={!!g.issue} pad={held.kind === 'building' ? 0.4 : 0.1} y={0.06} />
          <RotateHint x={g.centre.x} y={g.centre.y} r={Math.hypot(g.plate.w, g.plate.d) / 2 + (held.kind === 'building' ? 1.5 : 0.6)} color={ghostColor} />
          {g.issue && (
            <Html position={[g.centre.x, g.h + 1, g.centre.y]} center style={{ pointerEvents: 'none' }} zIndexRange={[20, 0]}>
              <div style={tag(WARN)}>{g.issue}</div>
            </Html>
          )}
        </>
      )}

      {carry && (
        <>
          <CarryShadow p={carry.plate} spread={1.2} />
          <FootPlate p={carry.plate} bad={!!carry.issue} pad={0.4} y={0.06} />
          <RotateHint x={carry.plate.x} y={carry.plate.y} r={Math.hypot(carry.plate.w, carry.plate.d) / 2 + 1.5} color={carry.issue ? WARN : ACCENT} />
          {carry.issue && (
            <Html position={[carry.plate.x, 1, carry.plate.y]} center style={{ pointerEvents: 'none' }} zIndexRange={[20, 0]}>
              <div style={{ ...tag(WARN), transform: 'translateY(-28px)' }}>{carry.issue}</div>
            </Html>
          )}
        </>
      )}

      {enterAt && <EnterPill key={`${enterAt.id}:${enterAt.at.join(',')}`} id={enterAt.id} at={enterAt.at} screen={enterAt.screen} out={!!enterAt.out} />}

      {guides.map((gd, k) => (
        <Line key={k} points={[[gd.a.x, 0.08, gd.a.y], [gd.b.x, 0.08, gd.b.y]]} color={ACCENT} lineWidth={1.5} transparent opacity={0.9} />
      ))}
    </>
  );
}

/** A soft "Enter" pill where a building was clicked; a click on it opens the building. */
function EnterPill({ id, at, screen, out }: { id: Id; at: [number, number, number]; screen: [number, number]; out: boolean }) {
  const name = useStore(s => s.project.buildings.find(b => b.id === id)?.name ?? '');
  const gl = useThree(st => st.gl);
  // Pinned to the exact screen point that was clicked, so a camera settling after the selection never moves it.
  const place = () => { const r = gl.domElement.getBoundingClientRect(); return [screen[0] - r.left, screen[1] - r.top]; };
  return (
    <Html position={at} calculatePosition={place} zIndexRange={[24, 0]} style={{ pointerEvents: 'none' }}>
      <button type="button" className={`${css.pill} ${out ? css.out : ''}`} aria-label={`Enter ${name}`} title={name}
        onPointerDown={e => e.stopPropagation()} onClick={() => enterBuildingView(id)}>
        <LogIn size={14} aria-hidden />Enter
      </button>
    </Html>
  );
}
