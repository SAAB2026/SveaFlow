import { useEffect, useMemo, useReducer, useRef } from 'react';
import * as THREE from 'three';
import { create } from 'zustand';
import { useFrame, useThree } from '@react-three/fiber';
import { Html, Line } from '@react-three/drei';
import { useStore, uid } from '../../core/store';
import type { Site, SiteElement, SiteElementKind, Vec2 } from '../../core/types';
import { dist, footprint, pointInPoly, rect } from '../../core/geometry';
import { buildingFootprint, resolvedBuildings } from '../../core/site';
import { kerbs, overlapsBuilding, type Guide } from '../../core/snap';
import { routeSiteMemo, type SiteRoute } from '../../analysis/siteRoute';
import { offsetPolyline, ribbonGeometry } from '../flow/path';
import { ACCENT, WARN, tag } from '../fx/Hints';
import { buildingKey, ringFx, toast } from '../fx/state';
import { flatPoly, isClosed, lineDist, noRaycast, parkingBays, smoothPath } from './util';
import * as sfx from '../../ui/sfx';

// Shaping the compound by hand: draw roads, walkways and fences as polylines, drag out parking and yards,
// and erase site elements. The tool strip (SiteTools) picks the tool; this layer reads the pointer on the
// canvas, previews in place and commits one setSite per finished shape. While a tool is active the global
// tool is 'route', which keeps the building drag, hover and radial menu of the site view quiet.

export type DrawTool = 'road' | 'walkway' | 'fence' | 'parking' | 'yard' | 'erase';
type LineTool = 'road' | 'walkway' | 'fence';
type AreaTool = 'parking' | 'yard';

export const useSiteDraw = create<{ tool: DrawTool | null; busy: boolean }>(() => ({ tool: null, busy: false }));

export function pickDrawTool(t: DrawTool | null) {
  const s = useStore.getState();
  if (t) {
    useSiteDraw.setState({ tool: t, busy: false });
    s.set({ tool: 'route', placing: null, hover: null });
    if (s.selection.some(k => buildingKey(k))) s.select([]);
  } else {
    useSiteDraw.setState({ tool: null, busy: false });
    if (s.tool === 'route') s.set({ tool: 'select' });
  }
}

// Leaving the site view, picking another tool or taking something from the library ends drawing.
useStore.subscribe(s => {
  if (useSiteDraw.getState().tool && (s.view !== 'site' || s.tool !== 'route' || s.placing)) useSiteDraw.setState({ tool: null, busy: false });
});

const LINE: Record<LineTool, { width: number; round: number; label: string; endR: number }> = {
  road: { width: 7, round: Math.max(3, 7 * 0.9), label: 'Road', endR: 3.5 },
  walkway: { width: 2, round: 1.2, label: 'Walkway', endR: 1.5 },
  fence: { width: 0.1, round: 0, label: 'Fence', endR: 1.5 },
};
const AREA_LABEL: Record<AreaTool, string> = { parking: 'Parking', yard: 'Yard' };
const KIND_LABEL: Partial<Record<SiteElementKind, string>> = {
  road: 'Road', walkway: 'Walkway', fence: 'Fence', parking: 'Parking', yard: 'Yard', tree: 'Tree', container: 'Container',
};
/** Erasable kinds, small and thin things first so they win over the surface they stand on. */
const ERASABLE: SiteElementKind[] = ['tree', 'container', 'fence', 'walkway', 'road', 'parking', 'yard'];

const DRAG_PX = 4;
const FENCE_H = 1.8;
const Y_FILL = 0.07, Y_EDGE = 0.09;

const isLine = (t: DrawTool): t is LineTool => t === 'road' || t === 'walkway' || t === 'fence';
const isArea = (t: DrawTool): t is AreaTool => t === 'parking' || t === 'yard';
const r2 = (p: Vec2): Vec2 => ({ x: +p.x.toFixed(2), y: +p.y.toFixed(2) });
const pathLen = (p: Vec2[]) => p.reduce((s, q, i) => (i ? s + dist(q, p[i - 1]) : 0), 0);
const fmtLen = (m: number) => `${m < 10 ? m.toFixed(1) : Math.round(m)} m`;
const isTyping = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el?.tagName && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
};
const onControl = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.('button, a, [role="button"], [role="menuitem"], [role="tab"]');

function closestOnSeg(p: Vec2, a: Vec2, b: Vec2): Vec2 {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return { x: a.x + dx * t, y: a.y + dy * t };
}

// ---- snapping ----

type SnapKind = 'close' | 'end' | 'line' | 'edge' | 'grid' | 'free';
interface Snap { p: Vec2; kind: SnapKind }

function snapLine(raw: Vec2, tool: LineTool, site: Site, pts: Vec2[], free: boolean, ortho: boolean): Snap {
  const W = site.width, D = site.depth;
  const clamp = (p: Vec2) => ({ x: Math.min(W, Math.max(0, p.x)), y: Math.min(D, Math.max(0, p.y)) });
  const q = clamp(raw);
  if (free) return { p: r2(q), kind: 'free' };
  const spec = LINE[tool];
  if (pts.length >= 3 && dist(q, pts[0]) < spec.endR) return { p: pts[0], kind: 'close' };
  const last = pts[pts.length - 1];
  if (ortho && last) {
    // Shift: 15° steps and whole metres from the last point.
    const step = Math.PI / 12;
    const a = Math.round(Math.atan2(q.y - last.y, q.x - last.x) / step) * step;
    const l = Math.max(1, Math.round(dist(q, last)));
    return { p: r2(clamp({ x: last.x + Math.cos(a) * l, y: last.y + Math.sin(a) * l })), kind: 'grid' };
  }
  const lines = site.elements.filter(e => e.kind === tool && e.path && e.path.length > 1);
  // Joins: ends and corners of lines of the same kind.
  let best: Snap | null = null, bd = Infinity;
  for (const e of lines) for (const v of e.path!) {
    const d = dist(q, v);
    if (d < spec.endR && d < bd) { bd = d; best = { p: v, kind: 'end' }; }
  }
  if (best) return best;
  // Centrelines.
  for (const e of lines) {
    const tol = tool === 'fence' ? 1 : Math.max(1.2, (e.width ?? spec.width) / 2);
    const path = e.path!;
    for (let i = 1; i < path.length; i++) {
      const c = closestOnSeg(q, path[i - 1], path[i]), d = dist(q, c);
      if (d < tol && d < bd) { bd = d; best = { p: r2(c), kind: 'line' }; }
    }
  }
  if (best) return best;
  const g = { x: Math.round(q.x), y: Math.round(q.y) };
  if (tool === 'fence') {
    // The plot boundary pulls fences onto it.
    const ex = q.x < 1.5 ? 0 : W - q.x < 1.5 ? W : null, ey = q.y < 1.5 ? 0 : D - q.y < 1.5 ? D : null;
    if (ex !== null || ey !== null) return { p: { x: ex ?? g.x, y: ey ?? g.y }, kind: 'edge' };
  }
  return { p: clamp(g), kind: 'grid' };
}

interface Corner { p: Vec2; gx: number | null; gy: number | null }

/** Area corners land on whole metres or on a road kerb running past them. */
function snapCorner(raw: Vec2, site: Site, free: boolean): Corner {
  const q = { x: Math.min(site.width, Math.max(0, raw.x)), y: Math.min(site.depth, Math.max(0, raw.y)) };
  if (free) return { p: r2(q), gx: null, gy: null };
  const { xs, ys } = kerbs(site);
  const near = (ls: { v: number; lo: number; hi: number }[], v: number, along: number) => {
    let b: number | null = null;
    for (const l of ls) if (along > l.lo - 3 && along < l.hi + 3 && Math.abs(l.v - v) < 1.5 && (b === null || Math.abs(l.v - v) < Math.abs(b - v))) b = l.v;
    return b;
  };
  const gx = near(xs, q.x, q.y), gy = near(ys, q.y, q.x);
  return { p: { x: gx ?? Math.round(q.x), y: gy ?? Math.round(q.y) }, gx, gy };
}

// ---- hit testing for the eraser ----

function hitElement(p: Vec2, site: Site): SiteElement | null {
  let best: SiteElement | null = null, bestScore = Infinity;
  for (const e of site.elements) {
    const pri = ERASABLE.indexOf(e.kind);
    if (pri < 0) continue;
    let d = Infinity;
    if (e.kind === 'tree' && e.position) {
      const r = Math.max(1.5, (e.size?.w ?? 4) / 2), dd = dist(p, e.position);
      if (dd < r) d = dd / r;
    } else if (e.kind === 'container' && e.position) {
      const size = e.size ?? { w: 6.06, d: 2.44, h: 2.59 };
      if (pointInPoly(p, footprint({ position: e.position, rotation: e.rotation ?? 0, size }, 0.4))) d = 0;
    } else if (e.path && e.path.length > 1) {
      const half = e.kind === 'fence' ? 0.8 : (e.width ?? (e.kind === 'road' ? 6 : 2)) / 2 + 0.3;
      const dd = lineDist(p, e.path, isClosed(e.path));
      if (dd < half) d = dd / half;
    } else if (e.polygon && e.polygon.length > 2 && pointInPoly(p, e.polygon)) d = 0.5;
    if (d === Infinity) continue;
    const score = pri + d * 0.99;
    if (score < bestScore) { bestScore = score; best = e; }
  }
  return best;
}

// ---- committing ----

const routeSig = (rs: SiteRoute[]) => rs.map(r => `${r.status}:${r.length.toFixed(1)}`).join('|');

/** One undo step; routes recompute from the new site and a short note says when they changed. */
function commitSite(site: Site, label: string, note?: string) {
  const s = useStore.getState();
  const flows = s.project.site.flows.length > 0;
  const before = flows ? routeSig(routeSiteMemo(s.project)) : '';
  s.apply({ t: 'setSite', site }, label);
  window.setTimeout(() => {
    const changed = flows && routeSig(routeSiteMemo(useStore.getState().project)) !== before;
    const msg = [note, changed ? 'Routes updated' : null].filter(Boolean).join(' · ');
    if (msg) toast(msg, 2200);
  }, 30);
}

const nextName = (site: Site, kind: SiteElementKind, label: string) => `${label} ${site.elements.filter(e => e.kind === kind).length + 1}`;

/** True when a path runs through a building (touching a wall is fine). */
function crossesBuilding(path: Vec2[], polys: Vec2[][]): boolean {
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i], n = Math.max(1, Math.ceil(dist(a, b) / 0.5));
    for (let k = 0; k <= n; k++) {
      const q = { x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n };
      if (polys.some(poly => pointInPoly(q, poly) && lineDist(q, poly, true) > 0.3)) return true;
    }
  }
  return false;
}

// ---- preview geometry (rebuilt per pointer step, only a few hundred vertices) ----

const fillMat = (color: string, depthTest = true) => new THREE.MeshBasicMaterial({
  color, transparent: true, opacity: 0.24, depthWrite: false, depthTest, side: THREE.DoubleSide,
  polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
});
const MAT = {
  fill: fillMat(ACCENT),
  bad: fillMat(WARN),
  erase: fillMat(WARN, false),
  curtain: new THREE.MeshBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide }),
  bays: new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.95, depthWrite: false, side: THREE.DoubleSide }),
  dot: new THREE.MeshBasicMaterial({ color: '#ffffff', depthTest: false, transparent: true }),
  ring: new THREE.MeshBasicMaterial({ color: ACCENT, depthTest: false, transparent: true }),
  ringBad: new THREE.MeshBasicMaterial({ color: WARN, depthTest: false, transparent: true }),
};
const GEO = {
  dot: new THREE.CircleGeometry(0.5, 20).rotateX(-Math.PI / 2),
  ring: new THREE.RingGeometry(0.5, 0.85, 28).rotateX(-Math.PI / 2),
  disc: new THREE.CircleGeometry(0.5, 40).rotateX(-Math.PI / 2),
};

function curtainGeo(path: Vec2[], h: number) {
  const pos: number[] = [], idx: number[] = [];
  path.forEach((p, i) => {
    pos.push(p.x, 0, p.y, p.x, h, p.y);
    if (i) { const a = (i - 1) * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}

/** Painted bay lines as thin flat strips (one merged mesh). */
function baysGeo(poly: Vec2[]) {
  const pos: number[] = [], idx: number[] = [];
  const hw = 0.09;
  for (const l of parkingBays(poly).lines) {
    const ux = Math.cos(l.yaw), uy = -Math.sin(l.yaw), h = l.len / 2;
    const n = pos.length / 3;
    for (const [s, o] of [[-h, -hw], [h, -hw], [h, hw], [-h, hw]]) pos.push(l.x + ux * s - uy * o, Y_EDGE, l.y + uy * s + ux * o);
    idx.push(n, n + 1, n + 2, n, n + 2, n + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}

const circle = (c: Vec2, r: number, n = 40): Vec2[] => Array.from({ length: n + 1 }, (_, k) => ({ x: c.x + Math.cos((k / n) * Math.PI * 2) * r, y: c.y + Math.sin((k / n) * Math.PI * 2) * r }));
const loop = (poly: Vec2[]) => [...poly, poly[0]];

interface Shape {
  fill: THREE.BufferGeometry | null;
  edges: Vec2[][];
  curtain: THREE.BufferGeometry | null;
  bays: THREE.BufferGeometry | null;
  label: { at: Vec2; text: string } | null;
  bad: boolean;
}

/** Fill and outline of an existing element, for the eraser highlight. */
function elementShape(e: SiteElement): Shape {
  const out: Shape = { fill: null, edges: [], curtain: null, bays: null, label: null, bad: true };
  if (e.path && e.path.length > 1) {
    const fence = e.kind === 'fence';
    const w = fence ? 0.9 : (e.width ?? (e.kind === 'road' ? 6 : 2)) + 0.4;
    const sm = fence ? e.path : smoothPath(e.path, e.kind === 'road' ? Math.max(3, (e.width ?? 6) * 0.9) : 1.2);
    out.fill = ribbonGeometry([sm], w, Y_FILL, 0);
    out.edges = fence ? [sm] : [offsetPolyline(sm, w / 2), offsetPolyline(sm, -w / 2)];
  } else if (e.polygon && e.polygon.length > 2) {
    out.fill = flatPoly(e.polygon, Y_FILL);
    out.edges = [loop(e.polygon)];
  } else if (e.position) {
    if (e.kind === 'tree') {
      const r = Math.max(1.5, (e.size?.w ?? 4) / 2);
      out.fill = new THREE.CircleGeometry(r, 32).rotateX(-Math.PI / 2).translate(e.position.x, Y_FILL, e.position.y);
      out.edges = [circle(e.position, r)];
    } else {
      const poly = footprint({ position: e.position, rotation: e.rotation ?? 0, size: e.size ?? { w: 6.06, d: 2.44, h: 2.59 } }, 0.3);
      out.fill = flatPoly(poly, Y_FILL);
      out.edges = [loop(poly)];
    }
  }
  return out;
}

// ---- small in-world parts ----

/** Vertex or cursor marker that keeps a steady size on screen. */
function Marker({ p, big = false, bad = false }: { p: Vec2; big?: boolean; bad?: boolean }) {
  const g = useRef<THREE.Group>(null);
  const v = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ camera }) => {
    if (!g.current) return;
    const k = Math.min(3, Math.max(0.25, camera.position.distanceTo(v.set(p.x, 0, p.y)) * 0.008)) * (big ? 1.5 : 1);
    g.current.scale.setScalar(k);
  });
  return (
    <group ref={g} position={[p.x, Y_EDGE + 0.01, p.y]}>
      <mesh geometry={GEO.dot} material={MAT.dot} raycast={noRaycast} renderOrder={6} />
      <mesh geometry={GEO.ring} material={bad ? MAT.ringBad : MAT.ring} raycast={noRaycast} renderOrder={7} />
    </group>
  );
}

function Label({ at, text, bad }: { at: Vec2; text: string; bad?: boolean }) {
  return (
    <Html position={[at.x, 0.4, at.y]} center style={{ pointerEvents: 'none' }} zIndexRange={[20, 0]}>
      <div style={{ ...tag(bad ? WARN : ACCENT), transform: 'translateY(-24px)', boxShadow: '0 4px 12px rgba(15,23,42,.18)' }}>{text}</div>
    </Html>
  );
}

function Outline({ edges, color, top = false }: { edges: Vec2[][]; color: string; top?: boolean }) {
  return (
    <>
      {edges.filter(e => e.length > 1).map((e, i) => (
        <Line key={i} points={e.map(p => [p.x, Y_EDGE, p.y] as [number, number, number])} color={color} lineWidth={2}
          transparent opacity={0.95} depthTest={!top} renderOrder={5} />
      ))}
    </>
  );
}

// ---- the layer ----

interface Live {
  pts: Vec2[];
  hover: Snap | null;
  corner: Corner | null;          // area tools: snapped corner under the pointer
  anchor: Corner | null;          // area tools: where the drag started
  dragId: number | null;
  target: SiteElement | null;     // eraser
  cursor: Vec2 | null;
  down: { x: number; y: number } | null;
}

export default function SiteDraw() {
  const tool = useSiteDraw(s => s.tool);
  return tool ? <DrawLayer key={tool} tool={tool} /> : null;
}

const ndc = new THREE.Vector2();
const caster = new THREE.Raycaster();
const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const hit = new THREE.Vector3();

function DrawLayer({ tool }: { tool: DrawTool }) {
  const get = useThree(s => s.get);
  const site = useStore(s => s.project.site);
  const buildings = useStore(s => s.project.buildings);
  const hall = useStore(s => s.project.hall);
  const [v, bump] = useReducer((x: number) => x + 1, 0);
  const S = useRef<Live>({ pts: [], hover: null, corner: null, anchor: null, dragId: null, target: null, cursor: null, down: null });

  const footprints = useMemo(
    () => resolvedBuildings(useStore.getState().project).map(buildingFootprint),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [buildings, hall],
  );
  const fpRef = useRef(footprints);
  fpRef.current = footprints;

  useEffect(() => {
    const canvas = get().gl.domElement;
    const st = S.current;
    let raf = 0;
    let pending: PointerEvent | null = null;

    const setBusy = () => {
      const busy = st.pts.length > 0 || st.anchor !== null;
      if (useSiteDraw.getState().busy !== busy) useSiteDraw.setState({ busy });
    };
    const groundAt = (cx: number, cy: number): Vec2 | null => {
      const r = canvas.getBoundingClientRect();
      ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
      caster.setFromCamera(ndc, get().camera);
      return caster.ray.intersectPlane(ground, hit) ? { x: hit.x, y: hit.z } : null;
    };
    const siteNow = () => useStore.getState().project.site;
    const blocked = () => { const s = useStore.getState(); return s.view !== 'site' || s.modal !== 'none'; };
    const cursor = (c: string) => { if (canvas.style.cursor !== c) canvas.style.cursor = c; };

    // Segment to `p` from the last point would run through a building.
    const crossing = (p: Vec2) => {
      const last = st.pts[st.pts.length - 1];
      return crossesBuilding(last ? [last, p] : [p, p], fpRef.current);
    };

    const pointer = (e: PointerEvent) => {
      const raw = groundAt(e.clientX, e.clientY);
      st.cursor = raw;
      if (!raw) { if (st.hover || st.target) { st.hover = null; st.target = null; bump(); } return; }
      const site = siteNow();
      if (isLine(tool)) {
        const s = snapLine(raw, tool, site, st.pts, e.altKey, e.shiftKey);
        const prev = st.hover;
        if (prev && prev.kind === s.kind && prev.p.x === s.p.x && prev.p.y === s.p.y) return;
        if ((s.kind === 'end' || s.kind === 'line' || s.kind === 'close' || s.kind === 'edge') && prev?.kind !== s.kind) sfx.snap();
        st.hover = s;
        cursor('crosshair');
        bump();
      } else if (isArea(tool)) {
        const c = snapCorner(raw, site, e.altKey);
        const prev = st.corner;
        if (prev && prev.p.x === c.p.x && prev.p.y === c.p.y) return;
        if ((c.gx !== null || c.gy !== null) && prev && prev.gx === null && prev.gy === null) sfx.snap();
        st.corner = c;
        cursor('crosshair');
        bump();
      } else {
        const t = hitElement(raw, site);
        cursor(t ? 'pointer' : 'default');
        if (t?.id !== st.target?.id) { st.target = t; bump(); }
        else if (t) bump(); // label follows the pointer
      }
    };

    const cancelShape = () => {
      const had = st.pts.length > 0 || st.anchor !== null;
      st.pts = [];
      if (st.dragId !== null) { try { canvas.releasePointerCapture(st.dragId); } catch { /* gone */ } }
      st.anchor = null; st.dragId = null;
      setBusy();
      bump();
      if (had) sfx.undo();
    };

    const finishLine = (close = false) => {
      if (!isLine(tool)) return;
      const pts = st.pts;
      const path = close ? [...pts, pts[0]] : pts;
      if (path.length < 2 || pathLen(path) < 1) { cancelShape(); return; }
      const spec = LINE[tool];
      const site = siteNow();
      const el: SiteElement = { id: uid('e'), kind: tool, name: nextName(site, tool, spec.label), path: path.map(r2), width: spec.width };
      commitSite({ ...site, elements: [...site.elements, el] }, `Add ${spec.label.toLowerCase()}`);
      ringFx(path[path.length - 1], spec.width / 2 + 1.2);
      sfx.drop();
      st.pts = [];
      setBusy();
      bump();
    };

    const clickLine = () => {
      const h = st.hover;
      if (!h) return;
      if (h.kind === 'close' && st.pts.length >= 3) { finishLine(true); return; }
      const last = st.pts[st.pts.length - 1];
      if (last && dist(last, h.p) < 0.5) { if (st.pts.length >= 2) finishLine(); return; }
      if (crossing(h.p)) { sfx.invalid(); return; }
      st.pts = [...st.pts, h.p];
      if (st.pts.length === 1) sfx.pick(); else sfx.snap();
      setBusy();
      bump();
    };

    const finishArea = () => {
      if (!isArea(tool) || !st.anchor || !st.corner) return;
      const a = st.anchor.p, b = st.corner.p;
      if (st.dragId !== null) { try { canvas.releasePointerCapture(st.dragId); } catch { /* gone */ } }
      st.anchor = null; st.dragId = null;
      setBusy();
      bump();
      const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x), y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y);
      if (x1 - x0 < 2 || y1 - y0 < 2) return; // a click, or too small to use
      const poly = rect(x0, y0, x1, y1).map(r2);
      const s = useStore.getState();
      if (overlapsBuilding(s.project, poly)) { sfx.invalid(); return; }
      const site = s.project.site, label = AREA_LABEL[tool];
      const el: SiteElement = { id: uid('e'), kind: tool, name: nextName(site, tool, label), polygon: poly };
      commitSite({ ...site, elements: [...site.elements, el] }, `Add ${label.toLowerCase()}`);
      ringFx({ x: (x0 + x1) / 2, y: (y0 + y1) / 2 }, Math.hypot(x1 - x0, y1 - y0) / 2 + 1);
      sfx.drop();
    };

    const erase = (e: PointerEvent) => {
      const p = groundAt(e.clientX, e.clientY);
      const site = siteNow();
      const t = p ? hitElement(p, site) : null;
      if (!t) return;
      const label = KIND_LABEL[t.kind] ?? 'Item';
      commitSite({ ...site, elements: site.elements.filter(x => x.id !== t.id) }, `Remove ${label.toLowerCase()}`, `${t.name ?? label} removed`);
      sfx.undo();
      st.target = null;
      bump();
      pointer(e);
    };

    const onDown = (e: PointerEvent) => {
      if (e.button !== 0 || e.target !== canvas || blocked()) return;
      if (isArea(tool)) {
        // Keep the camera still while dragging out an area.
        e.stopPropagation();
        pointer(e);
        if (!st.corner) return;
        st.anchor = st.corner;
        st.dragId = e.pointerId;
        try { canvas.setPointerCapture(e.pointerId); } catch { /* gone */ }
        setBusy();
        bump();
        return;
      }
      // Lines and the eraser act on click, so a left drag still turns the view.
      st.down = { x: e.clientX, y: e.clientY };
    };

    const onMove = (e: PointerEvent) => {
      if (st.anchor) { pointer(e); return; }
      if (e.target !== canvas) return;
      pending = e;
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; const p = pending; pending = null; if (p) pointer(p); });
    };

    const onUp = (e: PointerEvent) => {
      if (st.anchor) { pointer(e); finishArea(); return; }
      const d = st.down;
      st.down = null;
      if (!d || e.button !== 0 || blocked() || Math.hypot(e.clientX - d.x, e.clientY - d.y) > DRAG_PX) return;
      pointer(e);
      if (isLine(tool)) clickLine();
      else if (tool === 'erase') erase(e);
    };

    const onCancel = () => { st.down = null; if (st.anchor) cancelShape(); };
    const onDouble = (e: MouseEvent) => { if (e.target === canvas && isLine(tool) && st.pts.length >= 2) finishLine(); };
    const onLeave = () => { if (st.anchor) return; st.hover = null; st.target = null; st.corner = null; bump(); };

    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || blocked()) return;
      const stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
      const mod = e.ctrlKey || e.metaKey;
      if (e.key === 'Escape') {
        stop();
        if (st.pts.length || st.anchor) cancelShape(); else pickDrawTool(null);
      } else if (e.key === 'Enter') {
        if (st.pts.length) { stop(); finishLine(); } else if (!onControl(e.target)) stop();
      } else if (e.key === 'Backspace' || e.key === 'Delete' || (mod && !e.shiftKey && e.key.toLowerCase() === 'z' && st.pts.length)) {
        // Steps back through the points being drawn; never deletes a building while a tool is out.
        stop();
        if (st.pts.length) { st.pts = st.pts.slice(0, -1); sfx.undo(); setBusy(); bump(); }
      }
    };

    const cap = { capture: true } as const;
    window.addEventListener('pointerdown', onDown, cap);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, cap);
    canvas.addEventListener('dblclick', onDouble);
    canvas.addEventListener('pointerleave', onLeave);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener('pointerdown', onDown, cap);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, cap);
      canvas.removeEventListener('dblclick', onDouble);
      canvas.removeEventListener('pointerleave', onLeave);
      if (st.dragId !== null) { try { canvas.releasePointerCapture(st.dragId); } catch { /* gone */ } }
      canvas.style.cursor = '';
      if (useSiteDraw.getState().busy) useSiteDraw.setState({ busy: false });
    };
  }, [get, tool]);

  // ---- what to draw this step ----
  const view = useMemo((): Shape & { markers: { p: Vec2; big?: boolean }[]; cursor: Snap | Corner | null; guides: Guide[]; disc: { p: Vec2; r: number } | null } => {
    const st = S.current;
    const base: Shape = { fill: null, edges: [], curtain: null, bays: null, label: null, bad: false };
    const guides: Guide[] = [];
    if (isLine(tool)) {
      const spec = LINE[tool];
      const h = st.hover;
      const path = h && st.pts.length ? (h.kind === 'close' ? [...st.pts, st.pts[0]] : [...st.pts, h.p]) : st.pts;
      const markers = st.pts.map(p => ({ p }));
      let disc: { p: Vec2; r: number } | null = null;
      if (path.length >= 2) {
        const bad = crossesBuilding(path, footprints);
        if (tool === 'fence') {
          base.edges = [path];
          base.curtain = curtainGeo(path, FENCE_H);
        } else {
          const sm = smoothPath(path, spec.round);
          base.fill = ribbonGeometry([sm], spec.width, Y_FILL, 0);
          base.edges = [offsetPolyline(sm, spec.width / 2), offsetPolyline(sm, -spec.width / 2)];
        }
        base.bad = bad;
        const at = h?.p ?? path[path.length - 1];
        base.label = { at, text: bad ? 'Crosses a building' : h?.kind === 'close' ? 'Close loop' : fmtLen(pathLen(path)) };
      } else if (h && tool !== 'fence') {
        disc = { p: h.p, r: spec.width / 2 };
      }
      return { ...base, markers, cursor: h, guides, disc };
    }
    if (isArea(tool)) {
      const c = st.corner, a = st.anchor;
      if (c) {
        if (c.gx !== null) guides.push({ a: { x: c.gx, y: c.p.y - 8 }, b: { x: c.gx, y: c.p.y + 8 } });
        if (c.gy !== null) guides.push({ a: { x: c.p.x - 8, y: c.gy }, b: { x: c.p.x + 8, y: c.gy } });
      }
      if (a && c) {
        const x0 = Math.min(a.p.x, c.p.x), x1 = Math.max(a.p.x, c.p.x), y0 = Math.min(a.p.y, c.p.y), y1 = Math.max(a.p.y, c.p.y);
        if (x1 - x0 >= 0.5 && y1 - y0 >= 0.5) {
          const poly = rect(x0, y0, x1, y1);
          const bad = overlapsBuilding(useStore.getState().project, poly);
          base.fill = flatPoly(poly, Y_FILL);
          base.edges = [loop(poly)];
          base.bad = bad;
          const size = `${Math.round(x1 - x0)} × ${Math.round(y1 - y0)} m`;
          let text = size;
          if (tool === 'parking') {
            const plan = parkingBays(poly);
            if (!bad) base.bays = baysGeo(poly);
            text = `${size} · ${plan.bays.length} ${plan.bays.length === 1 ? 'bay' : 'bays'}`;
          }
          base.label = { at: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 }, text: bad ? 'Overlaps a building' : text };
        }
        return { ...base, markers: [{ p: a.p }], cursor: c, guides, disc: null };
      }
      return { ...base, markers: [], cursor: c, guides, disc: null };
    }
    const t = st.target;
    if (t) {
      const shape = elementShape(t);
      const at = st.cursor ?? t.position ?? (t.path ?? t.polygon ?? [{ x: 0, y: 0 }])[0];
      return { ...shape, label: { at, text: t.name ?? KIND_LABEL[t.kind] ?? 'Item' }, markers: [], cursor: null, guides, disc: null };
    }
    return { ...base, markers: [], cursor: null, guides, disc: null };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v, tool, footprints, site]);

  useEffect(() => () => { view.fill?.dispose(); view.curtain?.dispose(); view.bays?.dispose(); }, [view]);

  const erasing = tool === 'erase';
  const color = view.bad ? WARN : ACCENT;
  const cur = view.cursor;
  const snapped = cur && ('kind' in cur ? cur.kind !== 'grid' && cur.kind !== 'free' : cur.gx !== null || cur.gy !== null);

  return (
    <group>
      {view.fill && <mesh geometry={view.fill} material={erasing ? MAT.erase : view.bad ? MAT.bad : MAT.fill} raycast={noRaycast} renderOrder={4} />}
      {view.curtain && <mesh geometry={view.curtain} material={MAT.curtain} raycast={noRaycast} renderOrder={4} />}
      {view.bays && <mesh geometry={view.bays} material={MAT.bays} raycast={noRaycast} renderOrder={5} />}
      <Outline edges={view.edges} color={color} top={erasing} />
      {view.disc && (
        <mesh geometry={GEO.disc} material={MAT.fill} position={[view.disc.p.x, Y_FILL, view.disc.p.y]} scale={[view.disc.r * 2, 1, view.disc.r * 2]} raycast={noRaycast} renderOrder={4} />
      )}
      {view.markers.map((m, i) => <Marker key={i} p={m.p} bad={view.bad} />)}
      {cur && <Marker p={cur.p} big={!!snapped} bad={view.bad} />}
      {view.guides.map((g, i) => (
        <Line key={`g${i}`} points={[[g.a.x, Y_EDGE, g.a.y], [g.b.x, Y_EDGE, g.b.y]]} color={ACCENT} lineWidth={1.5} dashed dashSize={0.8} gapSize={0.5} transparent opacity={0.9} />
      ))}
      {view.label && <Label at={view.label.at} text={view.label.text} bad={view.bad} />}
    </group>
  );
}
