import * as THREE from 'three';
import type { Building, Project, SiteElement, Vec2 } from '../../core/types';
import { buildingFootprint, resolvedBuildings } from '../../core/site';
import { pointInPoly } from '../../core/geometry';
import { dedupe, roundCorners } from '../flow/path';

// Shared helpers for the site renderer. Site coords: x east, y south; 3D: X = x, Z = y, Y up.

export const noRaycast = () => {};

/** Small deterministic PRNG so the compound looks the same on every load. */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

export function segDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

export function lineDist(p: Vec2, pts: Vec2[], closed = false): number {
  let d = Infinity;
  for (let i = 1; i < pts.length; i++) d = Math.min(d, segDist(p, pts[i - 1], pts[i]));
  if (closed && pts.length > 2) d = Math.min(d, segDist(p, pts[pts.length - 1], pts[0]));
  if (pts.length === 1) d = Math.hypot(p.x - pts[0].x, p.y - pts[0].y);
  return d;
}

export const isClosed = (p: Vec2[]) => p.length > 3 && Math.hypot(p[0].x - p[p.length - 1].x, p[0].y - p[p.length - 1].y) < 1e-3;

/** Rounded centreline. Closed loops are re-started mid-edge so every corner gets rounded. */
export function smoothPath(path: Vec2[], r: number): Vec2[] {
  const p = dedupe(path);
  if (p.length < 3) return p;
  if (isClosed(p)) {
    const m = { x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 };
    return roundCorners([m, ...p.slice(1, -1), p[0], m], r, 8);
  }
  return roundCorners(p, r, 8);
}

/** Flat polygon at height y. UVs are site metres (u = x, v = -y). */
export function flatPoly(pts: Vec2[], y: number): THREE.BufferGeometry {
  const s = new THREE.Shape(pts.map(p => new THREE.Vector2(p.x, -p.y)));
  const g = new THREE.ShapeGeometry(s);
  g.rotateX(-Math.PI / 2);
  g.translate(0, y, 0);
  return g;
}

/** Plan heading to Three rotation.y for a model whose forward is +X. */
export const yawOf = (dx: number, dy: number) => Math.atan2(-dy, dx);

const ox = new THREE.Vector3(), oq = new THREE.Quaternion(), os = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);
export function mat(out: THREE.Matrix4, x: number, y: number, z: number, yaw: number, sx = 1, sy = 1, sz = 1) {
  return out.compose(ox.set(x, y, z), oq.setFromAxisAngle(UP, yaw), os.set(sx, sy, sz));
}

/** Give every vertex one colour (for merged, vertex-coloured instanced parts). */
export function tint(g: THREE.BufferGeometry, color: string): THREE.BufferGeometry {
  const geo = g.index ? g.toNonIndexed() : g;
  const c = new THREE.Color(color);
  const n = geo.getAttribute('position').count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  if (geo.getAttribute('uv')) geo.deleteAttribute('uv');
  return geo;
}

/** Axis-aligned box between two corners, as a fresh geometry. */
export function boxAt(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) {
  const g = new THREE.BoxGeometry(Math.abs(x1 - x0), Math.abs(y1 - y0), Math.abs(z1 - z0));
  g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  return g;
}

// ---- canvas textures (cached, tiny) ----

const texCache = new Map<string, THREE.CanvasTexture>();
export function canvasTex(key: string, size: [number, number], draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void, srgb = true) {
  const hit = texCache.get(key);
  if (hit) return hit;
  const c = document.createElement('canvas');
  c.width = size[0]; c.height = size[1];
  const ctx = c.getContext('2d')!;
  draw(ctx, size[0], size[1]);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  texCache.set(key, t);
  return t;
}

/** Soft round blob for fake contact shadows (white, used as an alpha-ish map on a dark material). */
export const blobTex = () => canvasTex('blob', [64, 64], (ctx, w) => {
  const g = ctx.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.5, 'rgba(255,255,255,0.55)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, w);
});

/** Rectangle with a soft edge of fixed width in metres (9-slice), used for building shadows. */
export function softRect(x0: number, z0: number, x1: number, z1: number, pad: number, y: number): THREE.BufferGeometry {
  const xs = [x0 - pad, x0 + pad * 0.6, x1 - pad * 0.6, x1 + pad];
  const zs = [z0 - pad, z0 + pad * 0.6, z1 - pad * 0.6, z1 + pad];
  const a = [0, 1, 1, 0];
  const pos: number[] = [], col: number[] = [], idx: number[] = [];
  for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) { pos.push(xs[i], y, zs[j]); const v = a[i] * a[j]; col.push(v, v, v, v); }
  for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) {
    const p = j * 4 + i, q = p + 1, r = p + 4, s = r + 1;
    idx.push(p, r, q, q, r, s);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
  g.setIndex(idx);
  return g;
}

// ---- layout: everything later passes need to keep clear of ----

export interface Lane { pts: Vec2[]; width: number; closed: boolean; id: string }
export interface GatePlan {
  el: SiteElement;
  p: Vec2;        // where the barrier stands
  along: Vec2;    // unit vector along the barrier arm
  out: Vec2;      // unit vector pointing out of the compound (towards public road)
  width: number;  // clear opening
  onEdge: boolean;
}
export interface SiteLayout {
  W: number;
  D: number;
  roads: Lane[];
  walks: Lane[];
  fences: Vec2[][];
  parking: Vec2[][];
  yards: Vec2[][];
  lawns: Vec2[][];
  aprons: Vec2[][];
  buildings: { b: Building; poly: Vec2[] }[];
  points: SiteElement[];    // point elements: gate, dock, tree, container
  gate: GatePlan | null;
  outerRoad: Lane | null;   // public road outside the fence, when the gate sits on the boundary
  spur: Lane | null;        // entry road from the public road to the compound
  /** True when a disc of radius r at p clears roads, paving, buildings and extra keep-out lines. */
  free: (p: Vec2, r: number, inPlot?: boolean) => boolean;
}

const rotV = (v: Vec2, deg: number): Vec2 => {
  const t = (deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
  return { x: v.x * c + v.y * s, y: -v.x * s + v.y * c };
};

export function siteLayout(project: Project, keepOut: { pts: Vec2[]; r: number }[] = []): SiteLayout {
  const site = project.site;
  const W = site.width, D = site.depth;
  const els = site.elements;
  const lane = (e: SiteElement, def: number, r: number): Lane | null => {
    if (!e.path || e.path.length < 2) return null;
    return { pts: smoothPath(e.path, r), width: e.width ?? def, closed: isClosed(e.path), id: e.id };
  };
  const roads = els.filter(e => e.kind === 'road').map(e => lane(e, 6, Math.max(3, (e.width ?? 6) * 0.9))).filter((x): x is Lane => !!x);
  const walks = els.filter(e => e.kind === 'walkway').map(e => lane(e, 2, 1.2)).filter((x): x is Lane => !!x);
  const fences = els.filter(e => e.kind === 'fence' && e.path && e.path.length > 1).map(e => e.path!);
  const polys = (k: SiteElement['kind']) => els.filter(e => e.kind === k && e.polygon && e.polygon.length > 2).map(e => e.polygon!);
  const parking = polys('parking'), yards = polys('yard'), lawns = polys('lawn');
  const buildings = resolvedBuildings(project).map(b => ({ b, poly: buildingFootprint(b) }));
  // Kinds drawn by other layers (airfield surfaces and the like) are still kept clear of trees and props.
  const MINE = new Set(['road', 'walkway', 'parking', 'gate', 'dock', 'fence', 'tree', 'lawn', 'yard', 'container']);
  const foreign = els.filter(e => !MINE.has(e.kind));
  const foreignPolys = foreign.filter(e => e.polygon && e.polygon.length > 2).map(e => e.polygon!);
  const foreignLines = foreign.filter(e => e.path && e.path.length > 1).map(e => ({ pts: e.path!, w: e.width ?? 10 }));
  const foreignPoints = foreign.filter(e => e.position).map(e => ({ p: e.position!, r: Math.max(e.size?.w ?? 6, e.size?.d ?? 6) / 2 + 1 }));

  // Concrete aprons in front of every exterior gate so trucks and forklifts have somewhere to stand.
  const aprons: Vec2[][] = [];
  for (const { b } of buildings) {
    const { width: w, depth: d } = b.doc.hall;
    for (const o of b.doc.hall.openings) {
      if (o.kind !== 'gate') continue;
      const side = sideOf(o.a, o.b, w, d);
      if (!side) continue;
      const s0 = Math.min(side.s(o.a), side.s(o.b)) - 2, s1 = Math.max(side.s(o.a), side.s(o.b)) + 2;
      const deep = b.kind === 'warehouse' ? 12 : 8;
      const local = [side.at(s0, 0), side.at(s1, 0), side.at(s1, deep), side.at(s0, deep)];
      aprons.push(local.map(v => { const r = rotV(v, b.rotation); return { x: b.origin.x + r.x, y: b.origin.y + r.y }; }));
    }
  }

  // Gate: snap to the boundary when it sits near the fence line.
  let gate: GatePlan | null = null;
  const g = els.find(e => e.kind === 'gate' && e.position);
  if (g?.position) {
    const p = g.position;
    const edges = [
      { d: p.x, q: { x: 0, y: p.y }, out: { x: -1, y: 0 } },
      { d: W - p.x, q: { x: W, y: p.y }, out: { x: 1, y: 0 } },
      { d: p.y, q: { x: p.x, y: 0 }, out: { x: 0, y: -1 } },
      { d: D - p.y, q: { x: p.x, y: D }, out: { x: 0, y: 1 } },
    ].sort((a, b) => a.d - b.d);
    const e0 = edges[0];
    const width = Math.max(6, g.size?.w ?? 9);
    if (e0.d < 14) gate = { el: g, p: e0.q, along: { x: -e0.out.y, y: e0.out.x }, out: e0.out, width, onEdge: true };
    else {
      const a = rotV({ x: 1, y: 0 }, g.rotation ?? 0);
      gate = { el: g, p, along: a, out: { x: a.y, y: -a.x }, width, onEdge: false };
    }
  }

  let outerRoad: Lane | null = null, spur: Lane | null = null;
  if (gate?.onEdge) {
    const off = 16, far = 520;
    const c = { x: gate.p.x + gate.out.x * off, y: gate.p.y + gate.out.y * off };
    outerRoad = { id: 'outer', width: 8, closed: false, pts: [
      { x: c.x - gate.along.x * far, y: c.y - gate.along.y * far },
      { x: c.x + gate.along.x * far, y: c.y + gate.along.y * far },
    ] };
    // Spur runs inward until it meets a compound road (or 10 m in).
    let inward = 10;
    for (let t = 0; t <= 30; t += 0.5) {
      const q = { x: gate.p.x - gate.out.x * t, y: gate.p.y - gate.out.y * t };
      if (roads.some(r => lineDist(q, r.pts, r.closed) < r.width / 2 - 0.5)) { inward = t + 0.5; break; }
    }
    spur = { id: 'spur', width: 7, closed: false, pts: [
      { x: c.x, y: c.y },
      { x: gate.p.x - gate.out.x * inward, y: gate.p.y - gate.out.y * inward },
    ] };
  }

  const allRoads = [...roads, ...(spur ? [spur] : []), ...(outerRoad ? [outerRoad] : [])];
  const near = (p: Vec2, poly: Vec2[], r: number) => pointInPoly(p, poly) || lineDist(p, poly, true) < r;
  const free = (p: Vec2, r: number, inPlot = true) => {
    if (inPlot && (p.x < r + 0.8 || p.y < r + 0.8 || p.x > W - r - 0.8 || p.y > D - r - 0.8)) return false;
    if (!inPlot && p.x > -r - 2 && p.y > -r - 2 && p.x < W + r + 2 && p.y < D + r + 2) return false;
    for (const l of allRoads) if (lineDist(p, l.pts, l.closed) < l.width / 2 + r + 0.9) return false;
    for (const l of walks) if (lineDist(p, l.pts, l.closed) < l.width / 2 + r + 0.4) return false;
    for (const poly of parking) if (near(p, poly, r + 0.6)) return false;
    for (const poly of yards) if (near(p, poly, r + 0.4)) return false;
    for (const poly of aprons) if (near(p, poly, r + 0.4)) return false;
    for (const { poly } of buildings) if (near(p, poly, r + 1.2)) return false;
    if (gate && Math.hypot(p.x - gate.p.x, p.y - gate.p.y) < gate.width + r + 4) return false;
    for (const k of keepOut) if (lineDist(p, k.pts) < k.r + r) return false;
    for (const poly of foreignPolys) if (near(p, poly, r + 1)) return false;
    for (const l of foreignLines) if (lineDist(p, l.pts) < l.w / 2 + r + 1.5) return false;
    for (const f of foreignPoints) if (Math.hypot(p.x - f.p.x, p.y - f.p.y) < f.r + r) return false;
    return true;
  };

  const points = els.filter(e => !!e.position);
  return { W, D, roads, walks, fences, parking, yards, lawns, aprons, buildings, points, gate, outerRoad, spur, free };
}

/** Which outer wall of a w × d hall an opening sits on, with helpers to walk along it. */
export function sideOf(a: Vec2, b: Vec2, w: number, d: number) {
  const tol = 0.4;
  const on = (f: (v: Vec2) => number) => Math.abs(f(a)) < tol && Math.abs(f(b)) < tol;
  // at(s, out): point s metres along the wall, `out` metres outside it.
  if (on(v => v.y)) return { key: 'n' as const, s: (v: Vec2) => v.x, at: (s: number, o: number) => ({ x: s, y: -o }) };
  if (on(v => v.y - d)) return { key: 's' as const, s: (v: Vec2) => v.x, at: (s: number, o: number) => ({ x: s, y: d + o }) };
  if (on(v => v.x)) return { key: 'w' as const, s: (v: Vec2) => v.y, at: (s: number, o: number) => ({ x: -o, y: s }) };
  if (on(v => v.x - w)) return { key: 'e' as const, s: (v: Vec2) => v.y, at: (s: number, o: number) => ({ x: w + o, y: s }) };
  return null;
}

/** Sample points every `step` metres along a polyline (with heading). */
export function walk(pts: Vec2[], step: number, start = step / 2): { x: number; y: number; dx: number; dy: number; s: number }[] {
  const out: { x: number; y: number; dx: number; dy: number; s: number }[] = [];
  let acc = 0, next = start;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    if (L < 1e-6) continue;
    const dx = (b.x - a.x) / L, dy = (b.y - a.y) / L;
    while (next <= acc + L) {
      const t = next - acc;
      out.push({ x: a.x + dx * t, y: a.y + dy * t, dx, dy, s: next });
      next += step;
    }
    acc += L;
  }
  return out;
}

export interface Bay { x: number; y: number; yaw: number; w: number; d: number }
export interface BayPlan { bays: Bay[]; lines: { x: number; y: number; yaw: number; len: number }[] }

/** Painted bays in a parking polygon: rows along its long side, nose towards the aisle. */
export function parkingBays(poly: Vec2[]): BayPlan {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of poly) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
  const horiz = x1 - x0 >= y1 - y0;
  const L = horiz ? x1 - x0 : y1 - y0, S = horiz ? y1 - y0 : x1 - x0;
  const bw = 2.5, bd = 5;
  const n = Math.max(0, Math.floor((L - 1) / bw));
  const start = (L - n * bw) / 2;
  const rows: { o: number; dir: number }[] = S >= 2 * bd + 3 ? [{ o: 0.3, dir: 1 }, { o: S - 0.3, dir: -1 }] : S >= bd ? [{ o: 0.3, dir: 1 }] : [];
  // Local frame: a along the long side, b across. Map (a, b) to site.
  const at = (a: number, b: number): Vec2 => (horiz ? { x: x0 + a, y: y0 + b } : { x: x0 + b, y: y0 + a });
  const bays: Bay[] = [], lines: BayPlan['lines'] = [];
  for (const r of rows) {
    const bMid = r.o + (r.dir * bd) / 2;
    for (let i = 0; i <= n; i++) {
      const a = start + i * bw;
      const c = at(a, bMid);
      lines.push({ x: c.x, y: c.y, yaw: horiz ? Math.PI / 2 : 0, len: bd });
      if (i < n) {
        const m = at(a + bw / 2, bMid);
        if (!pointInPoly(m, poly)) continue;
        // Nose points towards the aisle (away from the row's edge).
        const yaw = horiz ? (r.dir > 0 ? -Math.PI / 2 : Math.PI / 2) : (r.dir > 0 ? 0 : Math.PI);
        bays.push({ x: m.x, y: m.y, yaw, w: bw, d: bd });
      }
    }
  }
  return { bays, lines };
}
