import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { useFrame, useThree } from '@react-three/fiber';
import { Html } from '@react-three/drei';
import { useStore } from '../../../core/store';
import type { AssetDef, Id, Project, SiteObject, Vec2 } from '../../../core/types';
import { bounds, footprint } from '../../../core/geometry';
import { isSiteAsset } from '../../../catalog/siteCatalog';
import { kindOf, outdoorAsset, spacingOf } from '../../../outdoor/assets';
import { BLOCKER_TEXT, checker } from '../../../outdoor/checks';
import { makeObject, nextTags, objectsOf, prefixFor } from '../../../outdoor/objects';
import { baySlots, standSlots, type Slot } from '../../../outdoor/layout';
import { ACCENT, CarryShadow, FootPlate, RotateHint, WARN, tag, type Plate } from '../../fx/Hints';
import { clearHand, fx, hand, reducedMotion, ringFx, shakeFx, toast, usePlaceFx } from '../../fx/state';
import * as sfx from '../../../ui/sfx';
import { ObjectSet } from './OutdoorObjects';
import { rayHit } from './models';

// Hand controls for outdoor objects in the site view, matching the building views: take one from the library and
// click to drop it (Shift keeps it in hand, a drag lays a row), the wheel or Q/E turns it, right-click or Esc puts
// it back. Click an object to select it, drag to move (selected ones move together), Delete removes, R turns.
// Cars find the painted bays and aircraft the apron stands; Alt places freely.

const DRAG_PX = 4;
const GRID = 0.5;
const LIFT = 0.6;
const ROW_MAX = 60;
const SHAKE_MS = 320;
const ndc = new THREE.Vector2();
const caster = new THREE.Raycaster();
const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const tmp = new THREE.Vector3();

const r4 = (v: number) => +v.toFixed(4);
const norm = (deg: number) => r4(((deg % 360) + 360) % 360);
const keyOf = (id: Id) => `o:${id}`;
const selectedIds = (sel: string[]) => sel.filter(k => k.startsWith('o:')).map(k => k.slice(2));
const isTyping = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
};

/** The equipment asset in hand while on the site: it becomes an outdoor object. */
const outdoorHeld = (): AssetDef | null => {
  const s = useStore.getState();
  return s.view === 'site' && s.tool === 'select' && s.placing && !isSiteAsset(s.placing) ? s.placing : null;
};
const onSite = () => { const s = useStore.getState(); return s.view === 'site' && s.tool === 'select'; };

function buildingRoots(scene: THREE.Object3D): THREE.Object3D[] {
  const out: THREE.Object3D[] = [];
  const walk = (o: THREE.Object3D) => {
    for (const c of o.children) {
      if (!c.visible) continue;
      if (typeof c.userData?.buildingId === 'string') out.push(c);
      else walk(c);
    }
  };
  walk(scene);
  return out;
}

interface Ghost { slots: Slot[]; bad: boolean[]; issue: string | null; tip: Vec2 }
interface Carry { ids: Id[]; base: SiteObject[]; start: Vec2; centre: Vec2; delta: Vec2; turn: number; issue: string | null }
type Drag = { cx: number; cy: number; active: boolean; pointerId: number; alt: boolean } & (
  | { kind: 'object'; id: Id; shift: boolean }
  | { kind: 'place'; at: Slot | null; keep: boolean }
);

/** Carried objects moved by `delta` and turned `turn` degrees about their common centre. */
function carried(c: Pick<Carry, 'base' | 'centre' | 'delta' | 'turn'>): SiteObject[] {
  const t = (c.turn * Math.PI) / 180, cs = Math.cos(t), sn = Math.sin(t);
  return c.base.map(o => {
    const dx = o.position.x - c.centre.x, dy = o.position.y - c.centre.y;
    // CCW from above with y pointing south, as for item rotation.
    const x = c.centre.x + dx * cs + dy * sn + c.delta.x, y = c.centre.y - dx * sn + dy * cs + c.delta.y;
    return { ...o, position: { x: r4(x), y: r4(y) }, rotation: norm(o.rotation + c.turn) };
  });
}

export default function OutdoorInteraction({ onCarry }: { onCarry: (ids: ReadonlySet<string>) => void }) {
  const get = useThree(s => s.get);
  const placingAny = useStore(s => s.placing);
  const view = useStore(s => s.view);
  const tool = useStore(s => s.tool);
  const library = useStore(s => s.project.library);
  const elements = useStore(s => s.project.site.elements);
  const asset = view === 'site' && tool === 'select' && placingAny && !isSiteAsset(placingAny) ? placingAny : null;
  const [ghost, setGhostState] = useState<Ghost | null>(null);
  const [carry, setCarryState] = useState<Carry | null>(null);
  const ghostRef = useRef<Ghost | null>(null);
  const carryRef = useRef<Carry | null>(null);
  const drag = useRef<Drag | null>(null);
  const lastPt = useRef<{ p: Vec2; alt: boolean } | null>(null);
  const shakeRef = useRef<THREE.Group>(null);

  const setGhost = (g: Ghost | null) => { ghostRef.current = g; setGhostState(g); get().invalidate(); };
  const setCarry = (c: Carry | null) => {
    carryRef.current = c;
    setCarryState(c);
    onCarry(new Set(c?.ids ?? []));
    get().invalidate();
  };
  const el = () => get().gl.domElement;
  const cursor = (c: string) => { el().style.cursor = c; };
  const setControls = (enabled: boolean) => {
    const c = get().controls as unknown as { enabled?: boolean } | null;
    if (c && 'enabled' in c) c.enabled = enabled;
  };

  const aim = (cx: number, cy: number) => {
    const r = el().getBoundingClientRect();
    ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    caster.setFromCamera(ndc, get().camera);
  };
  const groundAt = (cx: number, cy: number): Vec2 | null => {
    aim(cx, cy);
    return caster.ray.intersectPlane(groundPlane, tmp) ? { x: tmp.x, y: tmp.z } : null;
  };
  /** The object under the pointer, unless a building stands in front of it. */
  const objectAt = (cx: number, cy: number): SiteObject | null => {
    aim(cx, cy);
    let best: { t: number; o: SiteObject } | null = null;
    for (const o of objectsOf(useStore.getState().project.site)) {
      const t = rayHit(caster.ray, o);
      if (t !== null && (!best || t < best.t)) best = { t, o };
    }
    if (!best) return null;
    const wall = caster.intersectObjects(buildingRoots(get().scene), true)[0];
    return wall && wall.distance < best.t ? null : best.o;
  };

  // ---- snapping and checks ----

  /** Bays for cars and vans, stands for aircraft: where a held asset snaps to on this site. */
  const targets = useMemo(() => {
    if (!asset) return [] as Slot[];
    const p = useStore.getState().project;
    const out: Slot[] = [];
    for (const e of p.site.elements) {
      if (!e.polygon || e.polygon.length < 3) continue;
      if (e.kind === 'parking') out.push(...baySlots(e.polygon, asset));
      if (e.kind === 'apron' && kindOf(asset) === 'aircraft') out.push(...standSlots(p, e.polygon, asset).slots);
    }
    return out;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asset, elements]);

  const snap = (p: Vec2, alt: boolean): Slot => {
    const turn = usePlaceFx.getState().rot;
    if (!alt && asset) {
      const reach = kindOf(asset) === 'aircraft' ? 8 : 2;
      let best: { d: number; s: Slot } | null = null;
      for (const s of targets) {
        const d = Math.hypot(s.position.x - p.x, s.position.y - p.y);
        if (d < reach && (!best || d < best.d)) best = { d, s };
      }
      if (best) return { position: best.s.position, rotation: norm(best.s.rotation + turn) };
    }
    const g = alt ? 0.01 : GRID;
    return { position: { x: r4(Math.round(p.x / g) * g), y: r4(Math.round(p.y / g) * g) }, rotation: turn };
  };

  const checkFor = (p: Project, a: Pick<AssetDef, 'id' | 'category' | 'size'>) =>
    checker(p, { taxiways: kindOf(a) === 'aircraft' || kindOf(a) === 'airside' });
  /** Aircraft and airside equipment may stand on taxiways. */
  const airside = (o: SiteObject) => { const a = outdoorAsset(o.assetId, library); return !!a && (kindOf(a) === 'aircraft' || kindOf(a) === 'airside'); };

  // ---- placing ----

  const updateGhost = (p: Vec2, alt: boolean) => {
    const a = outdoorHeld();
    if (!a) return;
    lastPt.current = { p, alt };
    const s = snap(p, alt);
    const b = checkFor(useStore.getState().project, a).issue(footprint({ ...s, size: a.size }));
    cursor(b ? 'not-allowed' : 'copy');
    setGhost({ slots: [s], bad: [!!b], issue: b ? BLOCKER_TEXT[b] : null, tip: s.position });
  };

  /** A row from the press point along the drag's main axis, spaced like the planner spaces them. */
  const paintRow = (from: Slot, p: Vec2) => {
    const a = outdoorHeld();
    if (!a) return;
    const dx = p.x - from.position.x, dy = p.y - from.position.y;
    const axis = Math.abs(dx) >= Math.abs(dy) ? { x: Math.sign(dx) || 1, y: 0 } : { x: 0, y: Math.sign(dy) || 1 };
    const fp = bounds(footprint({ position: { x: 0, y: 0 }, rotation: from.rotation, size: a.size }));
    const ext = axis.x ? fp.x1 - fp.x0 : fp.y1 - fp.y0;
    const t = (from.rotation * Math.PI) / 180;
    const lengthwise = Math.abs(axis.x ? Math.sin(t) : Math.cos(t)) > 0.7;
    const sp = spacingOf(a);
    const pitch = ext + (lengthwise ? sp.end : sp.side);
    const along = Math.abs(axis.x ? dx : dy);
    const n = Math.min(ROW_MAX, Math.floor(along / pitch + 0.4) + 1);
    const check = checkFor(useStore.getState().project, a);
    const slots: Slot[] = [], bad: boolean[] = [];
    for (let k = 0; k < n; k++) {
      const s = { position: { x: r4(from.position.x + axis.x * k * pitch), y: r4(from.position.y + axis.y * k * pitch) }, rotation: from.rotation };
      const f = footprint({ ...s, size: a.size });
      const b = check.issue(f);
      if (!b) check.take(f);
      slots.push(s);
      bad.push(!!b);
    }
    if (ghostRef.current && ghostRef.current.slots.length !== n) sfx.snap();
    const ok = bad.filter(x => !x).length;
    cursor(ok ? 'copy' : 'not-allowed');
    setGhost({ slots, bad, issue: ok ? null : 'Nothing fits', tip: p });
  };

  /** Drop the free spots of the ghost as one undo step. */
  const dropGhost = (keep: boolean) => {
    const a = outdoorHeld(), g = ghostRef.current;
    if (!a || !g) return;
    const good = g.slots.filter((_, i) => !g.bad[i]);
    if (!good.length) {
      sfx.invalid();
      shakeFx();
      if (g.slots.length > 1) toast('Nothing fits along that row');
      if (lastPt.current) updateGhost(lastPt.current.p, lastPt.current.alt);
      return;
    }
    const s = useStore.getState(), objs = objectsOf(s.project.site);
    const tags = nextTags(objs, prefixFor(a), good.length);
    const made = good.map((x, i) => makeObject(a, x.position, x.rotation, tags[i]));
    s.apply({ t: 'setSite', site: { ...s.project.site, objects: [...objs, ...made] } }, made.length > 1 ? `Place ${made.length} × ${a.name}` : `Place ${a.name}`);
    s.select(made.map(o => keyOf(o.id)));
    const b = bounds(made.flatMap(o => footprint(o)));
    ringFx({ x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 }, Math.hypot(b.x1 - b.x0, b.y1 - b.y0) / 2 + 0.6);
    sfx.drop();
    if (keep && lastPt.current) updateGhost(lastPt.current.p, lastPt.current.alt);
    else s.set({ placing: null });
  };

  // ---- carrying ----

  const moveCarry = (p: Vec2, alt: boolean) => {
    const c = carryRef.current;
    if (!c) return;
    const raw = { x: p.x - c.start.x, y: p.y - c.start.y };
    const g = alt ? 0.01 : GRID;
    const delta = { x: Math.round(raw.x / g) * g, y: Math.round(raw.y / g) * g };
    const next = { ...c, delta };
    const check = checker(useStore.getState().project, { exclude: c.ids, taxiways: c.base.every(airside) });
    const blocker = carried(next).map(o => check.issue(footprint(o))).find(b => !!b);
    const issue = blocker ? BLOCKER_TEXT[blocker] : null;
    cursor(issue ? 'not-allowed' : 'grabbing');
    setCarry({ ...next, issue });
  };

  const turnCarry = (deg: number) => {
    const c = carryRef.current;
    if (!c) return;
    carryRef.current = { ...c, turn: norm(c.turn + deg) };
    if (lastPt.current) moveCarry(lastPt.current.p, lastPt.current.alt);
  };

  const endCarry = (commit: boolean) => {
    const c = carryRef.current;
    clearHand();
    setControls(true);
    setCarry(null);
    if (!c) return;
    const moved = carried(c);
    const b = bounds(moved.flatMap(o => footprint(o)));
    if (!commit || c.issue) {
      if (commit) { sfx.invalid(); shakeFx(); } else sfx.undo();
      const o = bounds(c.base.flatMap(x => footprint(x)));
      ringFx({ x: (o.x0 + o.x1) / 2, y: (o.y0 + o.y1) / 2 }, Math.hypot(o.x1 - o.x0, o.y1 - o.y0) / 2 + 0.6);
      return;
    }
    if (!c.delta.x && !c.delta.y && !c.turn) return;
    const s = useStore.getState(), byId = new Map(moved.map(o => [o.id, o]));
    s.apply({ t: 'setSite', site: { ...s.project.site, objects: objectsOf(s.project.site).map(o => byId.get(o.id) ?? o) } }, c.delta.x || c.delta.y ? 'Move' : 'Rotate');
    ringFx({ x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 }, Math.hypot(b.x1 - b.x0, b.y1 - b.y0) / 2 + 0.6);
    sfx.drop();
  };

  const startCarry = (id: Id, p: Vec2) => {
    const s = useStore.getState();
    const sel = selectedIds(s.selection);
    const ids = sel.includes(id) ? sel : [id];
    if (!sel.includes(id)) s.select([keyOf(id)]);
    const base = objectsOf(s.project.site).filter(o => ids.includes(o.id));
    if (!base.length) return;
    const b = bounds(base.flatMap(o => footprint(o)));
    setCarry({ ids: base.map(o => o.id), base, start: p, centre: { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 }, delta: { x: 0, y: 0 }, turn: 0, issue: null });
    if (s.hover) s.set({ hover: null });
    hand.rotate = deg => latest.current.turnCarry(deg);
    hand.secondary = hand.cancel = () => { latest.current.release(); latest.current.endCarry(false); };
    sfx.pick();
  };

  // ---- keys on a selection ----

  const removeSelected = () => {
    const s = useStore.getState(), ids = new Set(selectedIds(s.selection));
    const objs = objectsOf(s.project.site);
    if (!ids.size || !objs.some(o => ids.has(o.id))) return false;
    s.apply({ t: 'setSite', site: { ...s.project.site, objects: objs.filter(o => !ids.has(o.id)) } }, ids.size > 1 ? `Delete ${ids.size} outdoor` : 'Delete');
    s.select(s.selection.filter(k => !k.startsWith('o:')));
    sfx.undo();
    return true;
  };

  const turnSelected = (deg: number) => {
    const s = useStore.getState(), ids = selectedIds(s.selection);
    const base = objectsOf(s.project.site).filter(o => ids.includes(o.id));
    if (!base.length) return false;
    const b = bounds(base.flatMap(o => footprint(o)));
    const moved = carried({ base, centre: { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 }, delta: { x: 0, y: 0 }, turn: deg });
    const byId = new Map(moved.map(o => [o.id, o]));
    s.apply({ t: 'setSite', site: { ...s.project.site, objects: objectsOf(s.project.site).map(o => byId.get(o.id) ?? o) } }, 'Rotate');
    sfx.snap();
    return true;
  };

  const release = (): Drag | null => {
    const d = drag.current;
    drag.current = null;
    if (d) { try { el().releasePointerCapture(d.pointerId); } catch { /* not captured */ } }
    return d;
  };

  const latest = useRef({ updateGhost, paintRow, dropGhost, moveCarry, turnCarry, endCarry, startCarry, removeSelected, turnSelected, release, groundAt, objectAt, snap });
  latest.current = { updateGhost, paintRow, dropGhost, moveCarry, turnCarry, endCarry, startCarry, removeSelected, turnSelected, release, groundAt, objectAt, snap };

  // A new asset in hand starts unturned; letting go of it clears the ghost.
  useEffect(() => {
    usePlaceFx.getState().reset();
    if (!asset) { setGhost(null); lastPt.current = null; return; }
    sfx.pick();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asset]);

  useEffect(() => usePlaceFx.subscribe((st, prev) => {
    if (st.rot !== prev.rot && lastPt.current && !drag.current?.active) latest.current.updateGhost(lastPt.current.p, lastPt.current.alt);
  }), []);

  // Leaving the site view puts anything carried back.
  useEffect(() => { if (view !== 'site' && carryRef.current) { latest.current.release(); latest.current.endCarry(false); } }, [view]);

  useEffect(() => {
    const canvas = el();
    let raf = 0;
    let pending: PointerEvent | null = null;

    const hoverNow = () => {
      raf = 0;
      const e = pending;
      pending = null;
      if (!e || drag.current || !onSite()) return;
      const L = latest.current;
      if (outdoorHeld()) { const p = L.groundAt(e.clientX, e.clientY); if (p) L.updateGhost(p, e.altKey); return; }
      if (useStore.getState().placing) return;
      const o = L.objectAt(e.clientX, e.clientY);
      const s = useStore.getState();
      const key = o ? keyOf(o.id) : null;
      if (key !== s.hover && (key || s.hover?.startsWith('o:'))) s.set({ hover: key });
      if (o) cursor('pointer');
      else if (canvas.style.cursor === 'pointer') cursor('auto');
    };

    const onDown = (e: PointerEvent) => {
      if (e.button !== 0 || e.target !== canvas || !onSite() || drag.current) return;
      const L = latest.current;
      const base = { cx: e.clientX, cy: e.clientY, active: false, pointerId: e.pointerId, alt: e.altKey };
      if (outdoorHeld()) {
        const p = L.groundAt(e.clientX, e.clientY);
        if (p) L.updateGhost(p, e.altKey);
        drag.current = { ...base, kind: 'place', at: p ? L.snap(p, e.altKey) : null, keep: e.shiftKey || e.ctrlKey || e.metaKey };
        setControls(false);
        return;
      }
      if (useStore.getState().placing) return;
      const o = L.objectAt(e.clientX, e.clientY);
      if (!o) return;
      // The press is the object's: no building drag and no orbit start under it.
      e.stopImmediatePropagation();
      document.querySelector<HTMLElement>('.stage')?.focus({ preventScroll: true });
      setControls(false);
      drag.current = { ...base, kind: 'object', id: o.id, shift: e.shiftKey || e.ctrlKey || e.metaKey };
    };

    const onMove = (e: PointerEvent) => {
      const d = drag.current;
      if (!d) {
        if (e.target !== canvas) return;
        pending = e;
        if (!raf) raf = requestAnimationFrame(hoverNow);
        return;
      }
      d.alt = e.altKey;
      const L = latest.current;
      const p = L.groundAt(e.clientX, e.clientY);
      if (!d.active) {
        if (Math.hypot(e.clientX - d.cx, e.clientY - d.cy) < DRAG_PX) return;
        d.active = true;
        try { canvas.setPointerCapture(d.pointerId); } catch { /* pointer gone */ }
        if (d.kind === 'object' && p) L.startCarry(d.id, p);
        if (d.kind === 'place') hand.secondary = hand.cancel = () => { L.release(); setControls(true); clearHand(); if (lastPt.current) L.updateGhost(lastPt.current.p, lastPt.current.alt); sfx.undo(); };
      }
      if (!p) return;
      lastPt.current = { p, alt: e.altKey };
      if (d.kind === 'object') L.moveCarry(p, e.altKey);
      else if (d.at) L.paintRow(d.at, p);
    };

    const onUp = () => {
      const d = latest.current.release();
      if (!d) return;
      setControls(true);
      const L = latest.current, s = useStore.getState();
      if (d.kind === 'place') {
        clearHand();
        L.dropGhost(d.keep);
        return;
      }
      if (d.active) { L.endCarry(true); return; }
      const key = keyOf(d.id);
      s.select([key], d.shift);
    };

    // A click on open ground lets go of the outdoor selection (buildings keep their own).
    const onClick = (e: MouseEvent) => {
      if (e.target !== canvas || !onSite() || useStore.getState().placing) return;
      const s = useStore.getState();
      if (!s.selection.some(k => k.startsWith('o:')) || latest.current.objectAt(e.clientX, e.clientY)) return;
      s.select(s.selection.filter(k => !k.startsWith('o:')));
    };

    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || !onSite() || useStore.getState().modal !== 'none' || e.ctrlKey || e.metaKey || e.altKey) return;
      if (drag.current || useStore.getState().placing || hand.rotate) return;
      const L = latest.current;
      if (e.key === 'Delete' || e.key === 'Backspace') { if (L.removeSelected()) e.preventDefault(); return; }
      const k = e.key.toLowerCase();
      if (k === 'r' || k === 'q' || k === 'e') {
        if (L.turnSelected((k === 'e' ? -1 : 1) * (e.shiftKey ? 15 : 90))) e.preventDefault();
      }
    };

    // Library rows dragged onto the canvas.
    const over = (e: DragEvent) => {
      if (!outdoorHeld()) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      const p = latest.current.groundAt(e.clientX, e.clientY);
      if (p) latest.current.updateGhost(p, e.altKey);
    };
    const dropped = (e: DragEvent) => {
      if (!outdoorHeld()) return;
      e.preventDefault();
      const p = latest.current.groundAt(e.clientX, e.clientY);
      if (p) latest.current.updateGhost(p, e.altKey);
      latest.current.dropGhost(e.shiftKey);
    };
    const leave = () => { if (!drag.current && ghostRef.current) setGhost(null); };

    const cap = { capture: true } as const;
    window.addEventListener('pointerdown', onDown, cap);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('keydown', onKey);
    canvas.addEventListener('click', onClick);
    canvas.addEventListener('dragover', over);
    canvas.addEventListener('drop', dropped);
    canvas.addEventListener('dragleave', leave);
    canvas.addEventListener('pointerleave', leave);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener('pointerdown', onDown, cap);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('keydown', onKey);
      canvas.removeEventListener('click', onClick);
      canvas.removeEventListener('dragover', over);
      canvas.removeEventListener('drop', dropped);
      canvas.removeEventListener('dragleave', leave);
      canvas.removeEventListener('pointerleave', leave);
      if (latest.current.release() && carryRef.current) latest.current.endCarry(false);
      const s = useStore.getState();
      if (s.hover?.startsWith('o:')) s.set({ hover: null });
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [get]);

  // The ghost shakes when a drop is refused.
  useFrame(({ invalidate }) => {
    const g = shakeRef.current;
    if (!g || !fx.shake) return;
    const k = (performance.now() - fx.shake) / SHAKE_MS;
    if (k >= 1 || reducedMotion()) { g.position.x = 0; return; }
    g.position.x = 0.35 * Math.sin(k * Math.PI * 7) * (1 - k);
    invalidate();
  });

  const ghostObjs = useMemo(
    () => (asset && ghost ? ghost.slots.map(s => ({ ...makeObject(asset, s.position, s.rotation), id: '' })) : []),
    [asset, ghost],
  );
  const moving = useMemo(() => (carry ? carried(carry) : []), [carry]);
  const plate = (o: Pick<SiteObject, 'position' | 'rotation' | 'size'>): Plate => ({ x: o.position.x, y: o.position.y, rot: o.rotation, w: o.size.w, d: o.size.d });
  const ring = (os: SiteObject[]) => {
    const b = bounds(os.flatMap(o => footprint(o)));
    return { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2, r: Math.hypot(b.x1 - b.x0, b.y1 - b.y0) / 2 + 0.8 };
  };

  return (
    <>
      {asset && ghost && ghostObjs.length > 0 && (() => {
        const rg = ring(ghostObjs), ok = ghost.bad.filter(b => !b).length;
        return (
          <>
            <group ref={shakeRef}>
              <ObjectSet objects={ghostObjs} library={library} look="g" lift={0.04} />
            </group>
            {ghostObjs.map((o, i) => <FootPlate key={i} p={plate(o)} bad={ghost.bad[i]} pad={0.1} y={0.1} />)}
            {ghostObjs.length === 1 && <RotateHint x={rg.x} y={rg.y} r={rg.r} color={ghost.issue ? WARN : ACCENT} />}
            {ghost.issue && ghostObjs.length === 1 && (
              <Html position={[rg.x, asset.size.h + 1, rg.y]} center style={{ pointerEvents: 'none' }} zIndexRange={[20, 0]}>
                <div style={tag(WARN)}>{ghost.issue}</div>
              </Html>
            )}
            {ghostObjs.length > 1 && (
              <Html position={[ghost.tip.x, 0.1, ghost.tip.y]} style={{ pointerEvents: 'none' }} zIndexRange={[20, 0]}>
                <div style={{ ...tag(ok ? ACCENT : WARN), transform: 'translate(14px, -30px)' }}>{ok ? `×${ok}` : "Won't fit"}</div>
              </Html>
            )}
          </>
        );
      })()}

      {carry && moving.length > 0 && (() => {
        const rg = ring(moving);
        return (
          <>
            <ObjectSet objects={moving} library={library} look="s" lift={LIFT} />
            {moving.map(o => <CarryShadow key={o.id} p={plate(o)} spread={0.8} />)}
            {moving.map(o => <FootPlate key={`f${o.id}`} p={plate(o)} bad={!!carry.issue} pad={0.1} y={0.1} />)}
            <RotateHint x={rg.x} y={rg.y} r={rg.r} color={carry.issue ? WARN : ACCENT} />
            {carry.issue && (
              <Html position={[rg.x, LIFT + 1, rg.y]} center style={{ pointerEvents: 'none' }} zIndexRange={[20, 0]}>
                <div style={{ ...tag(WARN), transform: 'translateY(-28px)' }}>{carry.issue}</div>
              </Html>
            )}
          </>
        );
      })()}
    </>
  );
}
