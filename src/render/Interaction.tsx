import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import * as THREE from 'three';
import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { Html, Line } from '@react-three/drei';
import { useStore, uid } from '../core/store';
import type { Id, Item, Project, Vec2 } from '../core/types';
import { bounds, fmtM, footprint, rad, rect } from '../core/geometry';
import {
  firstIssue, labelPrefix, moveIssues, nextLabel, placementIssues, snapBox, snapMove,
  type Gap, type Guide, type Issue, type MoveIssues, type SnapOpts,
} from '../core/snap';
import ItemModel from './ItemModel';
import DropRing from './fx/DropRing';
import { useItemFx } from './fx/useItemFx';
import { dropFx, fx, shakeFx, usePlaceFx } from './fx/state';
import * as sfx from '../ui/sfx';

const ACCENT = '#0b5fff';
const VALID = '#16a34a';
const WARN = '#e11d48';
const DRAG_PX = 3;
const Y = 0.02;
const CARRY = 0.04;
const SHAKE_MS = 320;
const floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const tmp = new THREE.Vector3();
const ndc = new THREE.Vector2();
const caster = new THREE.Raycaster();
const noRaycast = () => {};

// Footprint plate: one shared unit quad plus outline, scaled per item.
const plateGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
const edgeGeo = new THREE.BufferGeometry().setFromPoints(
  [[-0.5, -0.5], [0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [0.5, 0.5], [-0.5, 0.5], [-0.5, 0.5], [-0.5, -0.5]].map(([x, z]) => new THREE.Vector3(x, 0, z)),
);
const plateMat = (color: string) => new THREE.MeshBasicMaterial({
  color, transparent: true, opacity: 0.25, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
});
const PLATE = { ok: plateMat(VALID), bad: plateMat(WARN) };
const EDGE = {
  ok: new THREE.LineBasicMaterial({ color: VALID, transparent: true, opacity: 0.8, depthWrite: false }),
  bad: new THREE.LineBasicMaterial({ color: WARN, transparent: true, opacity: 0.85, depthWrite: false }),
};

function itemIdOf(o: THREE.Object3D | null): Id | null {
  for (let x = o; x; x = x.parent) if (typeof x.userData?.itemId === 'string') return x.userData.itemId as Id;
  return null;
}

const hitFloor = (ray: THREE.Ray): Vec2 | null => (ray.intersectPlane(floorPlane, tmp) ? { x: tmp.x, y: tmp.z } : null);

/** Ids plus every item sharing a group with one of them. */
function withGroups(items: Item[], ids: Id[]): Id[] {
  const groups = new Set(items.filter(i => ids.includes(i.id) && i.groupId).map(i => i.groupId));
  return items.filter(i => ids.includes(i.id) || (i.groupId && groups.has(i.groupId))).map(i => i.id);
}

const snapOpts = (alt: boolean): SnapOpts => (useStore.getState().snap && !alt ? {} : { grid: 0, align: false });
const angleOf = (c: Vec2, p: Vec2) => (Math.atan2(-(p.y - c.y), p.x - c.x) * 180) / Math.PI;
const norm = (deg: number) => +(((deg % 360) + 360) % 360).toFixed(3);

/** Stable key of the lines a box is aligned to, so a tick plays once per new alignment. */
const guideKey = (gs: Guide[]) => gs.map(g => (Math.abs(g.a.x - g.b.x) < 1e-6 ? `x${g.a.x.toFixed(3)}` : `y${g.a.y.toFixed(3)}`)).sort().join('|');

type Drag = { cx: number; cy: number; active: boolean; shift: boolean; mod: boolean } & (
  | { kind: 'item'; start: Vec2; base: Project; ids: Id[]; onClick: Id[] | null }
  | { kind: 'box'; start: Vec2 }
  | { kind: 'rotate'; id: Id; centre: Vec2; a0: number; rot0: number }
  | { kind: 'click' }
  | { kind: 'place' }
);

interface Plate { x: number; y: number; rot: number; w: number; d: number }
interface Feedback { guides: Guide[]; gaps: Gap[]; plates: Plate[]; issue: string | null }
interface GhostState extends Feedback { pos: Vec2; rot: number }

const loop = (poly: Vec2[], y = Y) => [...poly, poly[0]].map(p => [p.x, y, p.y] as [number, number, number]);

const issueText = (issue: Issue | null, i: MoveIssues): string | null =>
  issue === 'outside' ? 'Outside hall' : issue === 'overlap' ? 'Overlaps' : issue === 'zone' ? i.zoneName ?? 'Blocked zone' : null;

/** Footprint tint, padded so a rim stays visible around an opaque item seen from above. */
function FootPlate({ p, bad, pad = 0.08 }: { p: Plate; bad: boolean; pad?: number }) {
  return (
    <group position={[p.x, 0.012, p.y]} rotation-y={rad(p.rot)} scale={[p.w + 2 * pad, 1, p.d + 2 * pad]}>
      <mesh geometry={plateGeo} material={bad ? PLATE.bad : PLATE.ok} raycast={noRaycast} renderOrder={1} />
      <lineSegments geometry={edgeGeo} material={bad ? EDGE.bad : EDGE.ok} raycast={noRaycast} renderOrder={1} />
    </group>
  );
}

export default function Interaction({ children }: { children?: ReactNode }) {
  const get = useThree(s => s.get);
  const drag = useRef<Drag | null>(null);
  const root = useRef<THREE.Group>(null);
  const shakeRef = useRef<THREE.Group>(null);
  const lastGuides = useRef('');
  const lastBad = useRef(false);
  const lastAngle = useRef<number | null>(null);
  const lastPt = useRef<{ p: Vec2; alt: boolean } | null>(null);
  const [fb, setFb] = useState<Feedback | null>(null);
  const [box, setBox] = useState<{ a: Vec2; b: Vec2 } | null>(null);
  const [ghost, setGhostState] = useState<GhostState | null>(null);
  const ghostRef = useRef<GhostState | null>(null);
  const [angle, setAngle] = useState<number | null>(null);
  const [ringHot, setRingHot] = useState(false);

  const placing = useStore(s => s.placing);
  const view = useStore(s => s.view);
  const tool = useStore(s => s.tool);
  const hall = useStore(s => s.project.hall);
  const ringItem = useStore(s => (s.selection.length === 1 ? s.project.items.find(i => i.id === s.selection[0]) ?? null : null));

  useItemFx(root);

  const setGhost = (g: GhostState | null) => { ghostRef.current = g; setGhostState(g); };

  const ghostItem = useMemo<Item | null>(() => placing && {
    id: '__placing', assetId: placing.id, label: '', name: placing.name, position: { x: 0, y: 0 }, rotation: 0, elevation: 0,
    size: { ...placing.size }, color: placing.color, props: {}, provenance: { ...placing.provenance },
  }, [placing]);

  const setControls = (enabled: boolean) => {
    const c = get().controls as unknown as { enabled?: boolean } | null;
    if (c && 'enabled' in c) c.enabled = enabled;
  };
  const cursor = (c: string) => { get().gl.domElement.style.cursor = c; };

  const floorAt = (cx: number, cy: number): Vec2 | null => {
    const { camera, gl } = get();
    const r = gl.domElement.getBoundingClientRect();
    ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    caster.setFromCamera(ndc, camera);
    return hitFloor(caster.ray);
  };

  const tick = (guides: Guide[]) => {
    const key = guideKey(guides);
    if (key && key !== lastGuides.current) sfx.snap();
    lastGuides.current = key;
  };

  const updateGhost = (p: Vec2, alt: boolean) => {
    const s = useStore.getState();
    const a = s.placing;
    if (!a) return;
    lastPt.current = { p, alt };
    const rot = usePlaceFx.getState().rot;
    const local = bounds(footprint({ position: { x: 0, y: 0 }, rotation: rot, size: a.size }));
    const r = snapBox(s.project, [], local, p, snapOpts(alt));
    const pos = { x: r.delta.x, y: r.delta.y };
    const issues = placementIssues(s.project, [{ position: pos, rotation: rot, size: a.size, elevation: 0 }]);
    const issue = issueText(firstIssue(issues), issues);
    tick(r.guides);
    cursor(issue ? 'not-allowed' : 'copy');
    setGhost({ pos, rot, guides: r.guides, gaps: r.gaps, plates: [{ x: 0, y: 0, rot: 0, w: a.size.w, d: a.size.d }], issue });
  };

  const placeAt = (keep: boolean) => {
    const s = useStore.getState();
    const a = s.placing;
    const g = ghostRef.current;
    if (!a || !g) return;
    if (g.issue) { sfx.invalid(); shakeFx(); return; }
    const item: Item = {
      id: uid('it'), assetId: a.id, label: nextLabel(s.project.items, labelPrefix(a.category)), name: a.name,
      position: { x: +g.pos.x.toFixed(4), y: +g.pos.y.toFixed(4) }, rotation: g.rot, elevation: 0,
      size: { ...a.size }, color: a.color, props: {}, provenance: { ...a.provenance },
    };
    s.apply({ t: 'addItems', items: [item] }, `Place ${a.name}`);
    s.select([item.id]);
    dropFx([item]);
    sfx.drop();
    // Shift keeps the asset in hand for placing several in a row.
    if (keep && lastPt.current) updateGhost(lastPt.current.p, lastPt.current.alt);
    else s.set({ placing: null });
  };

  // Handlers read through a ref so window and DOM listeners always see the latest closures.
  const latest = useRef({ updateGhost, placeAt, floorAt });
  latest.current = { updateGhost, placeAt, floorAt };

  useEffect(() => {
    lastGuides.current = '';
    usePlaceFx.getState().reset();
    if (!placing) { setGhost(null); lastPt.current = null; return; }
    sfx.pick();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placing]);

  // Turning the ghost with R re-snaps it where it is.
  useEffect(() => usePlaceFx.subscribe((st, prev) => {
    if (st.rot !== prev.rot && lastPt.current) latest.current.updateGhost(lastPt.current.p, lastPt.current.alt);
  }), []);

  // Catalog rows dragged onto the canvas (HTML5 drag and drop).
  useEffect(() => {
    const el = get().gl.domElement;
    const over = (e: DragEvent) => {
      if (!useStore.getState().placing) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      const p = latest.current.floorAt(e.clientX, e.clientY);
      if (p) latest.current.updateGhost(p, e.altKey);
    };
    const drop = (e: DragEvent) => {
      if (!useStore.getState().placing) return;
      e.preventDefault();
      const p = latest.current.floorAt(e.clientX, e.clientY);
      if (p) latest.current.updateGhost(p, e.altKey);
      latest.current.placeAt(e.shiftKey);
    };
    const leave = () => { setGhost(null); };
    el.addEventListener('dragover', over);
    el.addEventListener('drop', drop);
    el.addEventListener('dragleave', leave);
    return () => {
      el.removeEventListener('dragover', over);
      el.removeEventListener('drop', drop);
      el.removeEventListener('dragleave', leave);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [get]);

  useFrame(({ invalidate }) => {
    const g = shakeRef.current;
    if (!g || !fx.shake) return;
    const k = (performance.now() - fx.shake) / SHAKE_MS;
    if (k >= 1) { fx.shake = 0; g.position.x = 0; }
    else { g.position.x = 0.07 * Math.sin(k * Math.PI * 7) * (1 - k); invalidate(); }
  });

  const onWinMove = (ev: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (!d.active) {
      if (Math.hypot(ev.clientX - d.cx, ev.clientY - d.cy) < DRAG_PX) return;
      d.active = true;
      if (d.kind === 'item' && d.ids.length) { fx.carried = d.ids; lastGuides.current = ''; sfx.pick(); }
    }
    const p = latest.current.floorAt(ev.clientX, ev.clientY);
    if (!p) return;
    const s = useStore.getState();
    if (d.kind === 'item') {
      if (!d.ids.length) return;
      cursor('grabbing');
      const r = snapMove(d.base, d.ids, { x: p.x - d.start.x, y: p.y - d.start.y }, snapOpts(ev.altKey));
      const byId = new Map(d.base.items.map(i => [i.id, i]));
      s.preview({ t: 'updateItems', patches: d.ids.map(id => {
        const o = byId.get(id)!.position;
        return { id, patch: { position: { x: +(o.x + r.delta.x).toFixed(4), y: +(o.y + r.delta.y).toFixed(4) } } };
      }) });
      const issues = moveIssues(d.base, d.ids, r.delta);
      const issue = issueText(firstIssue(issues), issues);
      lastBad.current = !!issue;
      tick(r.guides);
      const plates = d.ids.map(id => {
        const i = byId.get(id)!;
        return { x: i.position.x + r.delta.x, y: i.position.y + r.delta.y, rot: i.rotation, w: i.size.w, d: i.size.d };
      });
      // A single item's gaps are already labelled by the selection overlay.
      setFb({ guides: r.guides, gaps: d.ids.length > 1 ? r.gaps : [], plates, issue });
    } else if (d.kind === 'box') {
      setBox({ a: d.start, b: p });
    } else if (d.kind === 'rotate') {
      let rot = d.rot0 + angleOf(d.centre, p) - d.a0;
      if (!ev.shiftKey) rot = Math.round(rot / 15) * 15;
      rot = norm(rot);
      if (lastAngle.current !== null && lastAngle.current !== rot && !ev.shiftKey) sfx.snap();
      lastAngle.current = rot;
      setAngle(rot);
      s.preview({ t: 'updateItems', patches: [{ id: d.id, patch: { rotation: rot } }] });
    }
  };

  const onWinUp = (ev: PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    fx.carried = [];
    window.removeEventListener('pointermove', onWinMove);
    window.removeEventListener('pointerup', onWinUp);
    window.removeEventListener('pointercancel', onWinUp);
    try { get().gl.domElement.releasePointerCapture(ev.pointerId); } catch { /* not captured */ }
    setControls(true);
    cursor('auto');
    setFb(null); setBox(null); setAngle(null);
    lastGuides.current = '';
    if (!d) return;
    const s = useStore.getState();
    if (d.kind === 'item' || d.kind === 'rotate') {
      if (d.active) {
        s.endGesture();
        const ids = d.kind === 'item' ? d.ids : [d.id];
        const moved = useStore.getState().project.items.filter(i => ids.includes(i.id));
        const bad = d.kind === 'item' && lastBad.current;
        if (moved.length) { dropFx(moved, bad ? WARN : ACCENT); if (bad) sfx.invalid(); else sfx.drop(); }
      } else if (d.kind === 'item' && d.onClick) s.select(d.onClick);
    } else if (d.kind === 'box') {
      if (!d.active) { if (!d.mod) s.select([]); return; }
      const p = latest.current.floorAt(ev.clientX, ev.clientY) ?? d.start;
      const x0 = Math.min(p.x, d.start.x), x1 = Math.max(p.x, d.start.x), y0 = Math.min(p.y, d.start.y), y1 = Math.max(p.y, d.start.y);
      const hit = s.project.items.filter(i => i.position.x >= x0 && i.position.x <= x1 && i.position.y >= y0 && i.position.y <= y1).map(i => i.id);
      const ids = withGroups(s.project.items, hit);
      s.select(d.mod ? [...new Set([...s.selection, ...ids])] : ids);
    } else if (d.kind === 'click') {
      if (!d.active && !d.shift) s.select([]);
    } else if (d.kind === 'place') {
      if (!d.active) latest.current.placeAt(d.shift);
    }
  };

  const begin = (d: Drag, pointerId: number, lockControls: boolean) => {
    drag.current = d;
    lastBad.current = false;
    lastAngle.current = null;
    if (lockControls) {
      setControls(false);
      try { get().gl.domElement.setPointerCapture(pointerId); } catch { /* pointer already gone */ }
    }
    window.addEventListener('pointermove', onWinMove);
    window.addEventListener('pointerup', onWinUp);
    window.addEventListener('pointercancel', onWinUp);
  };

  useEffect(() => () => {
    window.removeEventListener('pointermove', onWinMove);
    window.removeEventListener('pointerup', onWinUp);
    window.removeEventListener('pointercancel', onWinUp);
    fx.carried = [];
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onDown = (e: ThreeEvent<PointerEvent>) => {
    const s = useStore.getState();
    if (s.tool !== 'select' || e.button !== 0 || drag.current) return;
    e.stopPropagation();
    const mod = e.ctrlKey || e.metaKey;
    const base = { cx: e.clientX, cy: e.clientY, active: false, shift: e.shiftKey || mod, mod };
    if (s.placing) {
      const p = hitFloor(e.ray);
      if (p) updateGhost(p, e.altKey);
      begin({ ...base, kind: 'place' }, e.pointerId, false);
      return;
    }
    const id = itemIdOf(e.object);
    const start = hitFloor(e.ray);
    if (!start) return;
    if (id) {
      const group = withGroups(s.project.items, [id]);
      const was = s.selection.includes(id);
      let onClick: Id[] | null = null;
      if (base.shift) {
        if (was) onClick = s.selection.filter(x => !group.includes(x));
        else s.select([...new Set([...s.selection, ...group])]);
      } else if (!was) s.select(group);
      else if (s.selection.length > group.length) onClick = group;
      const sel = useStore.getState().selection;
      const ids = s.project.items.filter(i => sel.includes(i.id) && !i.locked).map(i => i.id);
      const movable = s.view !== 'walk';
      begin({ ...base, kind: 'item', start, base: s.project, ids: movable ? ids : [], onClick }, e.pointerId, movable);
    } else if (s.view === 'plan' && e.shiftKey) {
      // Plain left-drag pans the plan, Shift+drag draws a selection box.
      begin({ ...base, kind: 'box', start }, e.pointerId, true);
    } else {
      begin({ ...base, kind: 'click' }, e.pointerId, false);
    }
  };

  const onMove = (e: ThreeEvent<PointerEvent>) => {
    const s = useStore.getState();
    if (s.tool !== 'select') return;
    e.stopPropagation();
    if (drag.current) return;
    if (s.placing) {
      const p = hitFloor(e.ray);
      if (p) updateGhost(p, e.altKey);
      return;
    }
    const id = itemIdOf(e.object);
    if (s.hover !== id) s.set({ hover: id });
    cursor(id && s.view !== 'walk' ? 'pointer' : 'auto');
  };

  const onOut = () => {
    if (drag.current) return;
    if (useStore.getState().hover) useStore.getState().set({ hover: null });
    setGhost(null);
    cursor('auto');
  };

  const onRingDown = (e: ThreeEvent<PointerEvent>) => {
    if (!ringItem || e.button !== 0) return;
    e.stopPropagation();
    const p = hitFloor(e.ray);
    if (!p) return;
    begin({ cx: e.clientX, cy: e.clientY, active: false, shift: e.shiftKey, mod: false, kind: 'rotate', id: ringItem.id, centre: ringItem.position, a0: angleOf(ringItem.position, p), rot0: ringItem.rotation }, e.pointerId, true);
  };

  const showRing = !!ringItem && !ringItem.locked && !placing && view !== 'walk' && tool === 'select' && !fb;
  const ringR = ringItem ? Math.hypot(ringItem.size.w, ringItem.size.d) / 2 + 0.3 : 1;
  const feedback: Feedback | null = placing && ghost ? { ...ghost, plates: [] } : fb;
  const size = Math.max(hall.width, hall.depth) * 20 + 200;
  const tagAt = fb?.plates.length ? bounds(fb.plates.map(p => ({ x: p.x, y: p.y }))) : null;

  return (
    <>
      <group onPointerDown={onDown} onPointerMove={onMove} onPointerUp={e => e.stopPropagation()} onPointerOver={onMove} onPointerOut={onOut}>
        <group ref={root}>{children}</group>
        <mesh rotation-x={-Math.PI / 2} position={[hall.width / 2, 0, hall.depth / 2]} visible={false}>
          <planeGeometry args={[size, size]} />
        </mesh>
      </group>

      <DropRing />

      {showRing && ringItem && (
        <group position={[ringItem.position.x, 0.03, ringItem.position.y]}>
          <mesh rotation-x={-Math.PI / 2} onPointerDown={onRingDown} onPointerMove={e => e.stopPropagation()}
            onPointerOver={e => { e.stopPropagation(); setRingHot(true); cursor('grab'); }}
            onPointerOut={() => { setRingHot(false); if (!drag.current) cursor('auto'); }}>
            <ringGeometry args={[ringR, ringR + 0.1, 72]} />
            <meshBasicMaterial color={ACCENT} transparent opacity={ringHot ? 0.85 : 0.5} depthWrite={false} side={THREE.DoubleSide} />
          </mesh>
          {angle !== null && (
            <Html position={[0, 0.1, -ringR - 0.35]} center style={{ pointerEvents: 'none' }} zIndexRange={[20, 0]}>
              <div style={tag(ACCENT)}>{Math.round(angle)}°</div>
            </Html>
          )}
        </group>
      )}

      {placing && ghost && ghostItem && (
        <group position={[ghost.pos.x, 0, ghost.pos.y]} rotation-y={rad(ghost.rot)}>
          <group ref={shakeRef}>
            <group position-y={CARRY}>
              <ItemModel item={ghostItem} ghost selected={false} hovered={false} />
            </group>
            <FootPlate p={ghost.plates[0]} bad={!!ghost.issue} pad={0.03} />
          </group>
          {ghost.issue && (
            <Html position={[0, placing.size.h + 0.35, 0]} center style={{ pointerEvents: 'none' }} zIndexRange={[20, 0]}>
              <div style={tag(WARN)}>{ghost.issue}</div>
            </Html>
          )}
        </group>
      )}

      {fb && fb.plates.map((p, k) => <FootPlate key={k} p={p} bad={!!fb.issue} />)}
      {fb?.issue && tagAt && (
        <Html position={[(tagAt.x0 + tagAt.x1) / 2, 0.1, (tagAt.y0 + tagAt.y1) / 2]} center style={{ pointerEvents: 'none' }} zIndexRange={[20, 0]}>
          <div style={{ ...tag(WARN), transform: 'translateY(-28px)' }}>{fb.issue}</div>
        </Html>
      )}

      {feedback && (
        <group>
          {feedback.guides.map((g, k) => (
            <Line key={`g${k}`} points={[[g.a.x, Y + 0.005, g.a.y], [g.b.x, Y + 0.005, g.b.y]]} color={ACCENT} lineWidth={1} transparent opacity={0.9} />
          ))}
          {feedback.gaps.map((g, k) => (
            <group key={`d${k}`}>
              <Line points={[[g.a.x, Y, g.a.y], [g.b.x, Y, g.b.y]]} color={ACCENT} lineWidth={1} dashed dashSize={0.08} gapSize={0.06} />
              <Html position={[(g.a.x + g.b.x) / 2, 0.06, (g.a.y + g.b.y) / 2]} center style={{ pointerEvents: 'none' }} zIndexRange={[20, 0]}>
                <div style={tag(ACCENT)}>{fmtM(g.d)}</div>
              </Html>
            </group>
          ))}
        </group>
      )}

      {box && (() => {
        const x0 = Math.min(box.a.x, box.b.x), x1 = Math.max(box.a.x, box.b.x), y0 = Math.min(box.a.y, box.b.y), y1 = Math.max(box.a.y, box.b.y);
        return (
          <group>
            <mesh rotation-x={-Math.PI / 2} position={[(x0 + x1) / 2, 0.03, (y0 + y1) / 2]} scale={[Math.max(x1 - x0, 1e-3), Math.max(y1 - y0, 1e-3), 1]}>
              <planeGeometry />
              <meshBasicMaterial color={ACCENT} transparent opacity={0.1} depthWrite={false} />
            </mesh>
            <Line points={loop(rect(x0, y0, x1, y1), 0.035)} color={ACCENT} lineWidth={1} />
          </group>
        );
      })()}
    </>
  );
}

const tag = (bg: string): CSSProperties => ({
  font: '600 11px Inter, system-ui, sans-serif', color: '#fff', background: bg, padding: '2px 6px',
  borderRadius: 6, whiteSpace: 'nowrap',
});
