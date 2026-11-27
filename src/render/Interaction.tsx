import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import * as THREE from 'three';
import { useThree, type ThreeEvent } from '@react-three/fiber';
import { Html, Line } from '@react-three/drei';
import { useStore, uid } from '../core/store';
import type { Id, Item, Project, Vec2 } from '../core/types';
import { bounds, fmtM, footprint, polysOverlap, rect } from '../core/geometry';
import { labelPrefix, moveIssues, nextLabel, snapBox, snapMove, type Gap, type Guide, type SnapOpts } from '../core/snap';

const ACCENT = '#0b5fff';
const WARN = '#e11d48';
const DRAG_PX = 3;
const Y = 0.02;
const floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const tmp = new THREE.Vector3();
const ndc = new THREE.Vector2();
const caster = new THREE.Raycaster();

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

type Drag = { cx: number; cy: number; active: boolean; shift: boolean } & (
  | { kind: 'item'; start: Vec2; base: Project; ids: Id[]; onClick: Id[] | null }
  | { kind: 'box'; start: Vec2 }
  | { kind: 'rotate'; id: Id; centre: Vec2; a0: number; rot0: number }
  | { kind: 'click' }
  | { kind: 'place' }
);

interface Feedback { guides: Guide[]; gaps: Gap[]; polys: Vec2[][]; bad: boolean }
interface GhostState extends Feedback { pos: Vec2 }

const loop = (poly: Vec2[], y = Y) => [...poly, poly[0]].map(p => [p.x, y, p.y] as [number, number, number]);

export default function Interaction({ children }: { children?: ReactNode }) {
  const get = useThree(s => s.get);
  const drag = useRef<Drag | null>(null);
  const [fb, setFb] = useState<Feedback | null>(null);
  const [box, setBox] = useState<{ a: Vec2; b: Vec2 } | null>(null);
  const [ghost, setGhost] = useState<GhostState | null>(null);
  const [angle, setAngle] = useState<number | null>(null);
  const [ringHot, setRingHot] = useState(false);

  const placing = useStore(s => s.placing);
  const selection = useStore(s => s.selection);
  const view = useStore(s => s.view);
  const tool = useStore(s => s.tool);
  const hall = useStore(s => s.project.hall);
  const ringItem = useStore(s => (s.selection.length === 1 ? s.project.items.find(i => i.id === s.selection[0]) ?? null : null));

  useEffect(() => { if (!placing) setGhost(null); }, [placing]);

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

  const onWinMove = (ev: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (!d.active) {
      if (Math.hypot(ev.clientX - d.cx, ev.clientY - d.cy) < DRAG_PX) return;
      d.active = true;
    }
    const p = floorAt(ev.clientX, ev.clientY);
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
      // A single item's gaps are already labelled by the selection overlay.
      setFb({ guides: r.guides, gaps: d.ids.length > 1 ? r.gaps : [], polys: issues.polys, bad: issues.overlap || issues.outside });
    } else if (d.kind === 'box') {
      setBox({ a: d.start, b: p });
    } else if (d.kind === 'rotate') {
      let rot = d.rot0 + angleOf(d.centre, p) - d.a0;
      if (!ev.shiftKey) rot = Math.round(rot / 15) * 15;
      rot = norm(rot);
      setAngle(rot);
      s.preview({ t: 'updateItems', patches: [{ id: d.id, patch: { rotation: rot } }] });
    }
  };

  const onWinUp = (ev: PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    window.removeEventListener('pointermove', onWinMove);
    window.removeEventListener('pointerup', onWinUp);
    window.removeEventListener('pointercancel', onWinUp);
    try { get().gl.domElement.releasePointerCapture(ev.pointerId); } catch { /* not captured */ }
    setControls(true);
    cursor('auto');
    setFb(null); setBox(null); setAngle(null);
    if (!d) return;
    const s = useStore.getState();
    if (d.kind === 'item' || d.kind === 'rotate') {
      if (d.active) s.endGesture();
      else if (d.kind === 'item' && d.onClick) s.select(d.onClick);
    } else if (d.kind === 'box') {
      if (!d.active) { if (!d.shift) s.select([]); return; }
      const p = floorAt(ev.clientX, ev.clientY) ?? d.start;
      const x0 = Math.min(p.x, d.start.x), x1 = Math.max(p.x, d.start.x), y0 = Math.min(p.y, d.start.y), y1 = Math.max(p.y, d.start.y);
      const hit = s.project.items.filter(i => i.position.x >= x0 && i.position.x <= x1 && i.position.y >= y0 && i.position.y <= y1).map(i => i.id);
      const ids = withGroups(s.project.items, hit);
      s.select(d.shift ? [...new Set([...s.selection, ...ids])] : ids);
    } else if (d.kind === 'click') {
      if (!d.active && !d.shift) s.select([]);
    } else if (d.kind === 'place') {
      if (!d.active) placeAt();
    }
  };

  const begin = (d: Drag, pointerId: number, lockControls: boolean) => {
    drag.current = d;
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
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const updateGhost = (p: Vec2, alt: boolean) => {
    const s = useStore.getState();
    const a = s.placing;
    if (!a) return;
    const hw = a.size.w / 2, hd = a.size.d / 2;
    const r = snapBox(s.project, [], { x0: -hw, y0: -hd, x1: hw, y1: hd }, p, snapOpts(alt));
    const pos = r.delta;
    const poly = rect(pos.x - hw, pos.y - hd, pos.x + hw, pos.y + hd);
    const b = bounds(poly);
    const outside = b.x0 < -1e-6 || b.y0 < -1e-6 || b.x1 > s.project.hall.width + 1e-6 || b.y1 > s.project.hall.depth + 1e-6;
    const overlap = s.project.items.some(o => o.elevation < a.size.h && polysOverlap(poly, footprint(o)));
    setGhost({ pos, guides: r.guides, gaps: r.gaps, polys: [poly], bad: outside || overlap });
  };

  const ghostRef = useRef<GhostState | null>(null);
  ghostRef.current = ghost;

  const placeAt = () => {
    const s = useStore.getState();
    const a = s.placing;
    const g = ghostRef.current;
    if (!a || !g) return;
    const item: Item = {
      id: uid('it'), assetId: a.id, label: nextLabel(s.project.items, labelPrefix(a.category)), name: a.name,
      position: { x: +g.pos.x.toFixed(4), y: +g.pos.y.toFixed(4) }, rotation: 0, elevation: 0,
      size: { ...a.size }, color: a.color, props: {}, provenance: { ...a.provenance },
    };
    s.apply({ t: 'addItems', items: [item] }, `Place ${a.name}`);
    s.select([item.id]);
    s.set({ placing: null });
  };

  const onDown = (e: ThreeEvent<PointerEvent>) => {
    const s = useStore.getState();
    if (s.tool !== 'select' || e.button !== 0 || drag.current) return;
    e.stopPropagation();
    const base = { cx: e.clientX, cy: e.clientY, active: false, shift: e.shiftKey || e.ctrlKey || e.metaKey };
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
    } else if (s.view === 'plan') {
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
    begin({ cx: e.clientX, cy: e.clientY, active: false, shift: e.shiftKey, kind: 'rotate', id: ringItem.id, centre: ringItem.position, a0: angleOf(ringItem.position, p), rot0: ringItem.rotation }, e.pointerId, true);
  };

  const showRing = !!ringItem && !ringItem.locked && !placing && view !== 'walk' && tool === 'select' && !fb;
  const ringR = ringItem ? Math.hypot(ringItem.size.w, ringItem.size.d) / 2 + 0.3 : 1;
  const feedback = placing ? ghost : fb;
  const size = Math.max(hall.width, hall.depth) * 20 + 200;

  return (
    <>
      <group onPointerDown={onDown} onPointerMove={onMove} onPointerUp={e => e.stopPropagation()} onPointerOver={onMove} onPointerOut={onOut}>
        {children}
        <mesh rotation-x={-Math.PI / 2} position={[hall.width / 2, 0, hall.depth / 2]} visible={false}>
          <planeGeometry args={[size, size]} />
        </mesh>
      </group>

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

      {placing && ghost && (
        <mesh position={[ghost.pos.x, placing.size.h / 2, ghost.pos.y]}>
          <boxGeometry args={[placing.size.w, placing.size.h, placing.size.d]} />
          <meshBasicMaterial color={ghost.bad ? WARN : placing.color} transparent opacity={0.4} depthWrite={false} />
        </mesh>
      )}

      {feedback && (
        <group>
          {feedback.bad && feedback.polys.map((poly, k) => (
            <Line key={`p${k}`} points={loop(poly)} color={WARN} lineWidth={2} />
          ))}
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
