import * as THREE from 'three';
import type { Hall, Item, Vec2 } from '../../core/types';
import { footprint, pointInPoly } from '../../core/geometry';

// Polyline helpers in plan coordinates (x right, y down). 3D: X = x, Z = y.

export function roundCorners(path: Vec2[], r = 0.5, seg = 7): Vec2[] {
  if (path.length < 3) return path;
  const out: Vec2[] = [path[0]];
  for (let i = 1; i < path.length - 1; i++) {
    const a = path[i - 1], b = path[i], c = path[i + 1];
    const la = Math.hypot(a.x - b.x, a.y - b.y), lc = Math.hypot(c.x - b.x, c.y - b.y);
    const t = Math.min(r, la / 2, lc / 2);
    if (t < 1e-3) { out.push(b); continue; }
    const p1 = { x: b.x + ((a.x - b.x) * t) / la, y: b.y + ((a.y - b.y) * t) / la };
    const p2 = { x: b.x + ((c.x - b.x) * t) / lc, y: b.y + ((c.y - b.y) * t) / lc };
    for (let k = 0; k <= seg; k++) {
      const u = k / seg, v = 1 - u;
      out.push({ x: v * v * p1.x + 2 * v * u * b.x + u * u * p2.x, y: v * v * p1.y + 2 * v * u * b.y + u * u * p2.y });
    }
  }
  out.push(path[path.length - 1]);
  return dedupe(out);
}

export function dedupe(pts: Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (const p of pts) {
    const l = out[out.length - 1];
    if (!l || Math.hypot(l.x - p.x, l.y - p.y) > 1e-4) out.push(p);
  }
  return out;
}

/** Unit normal and miter scale at vertex i. */
function miter(p: Vec2[], i: number): { nx: number; ny: number; k: number } {
  const a = p[Math.max(0, i - 1)], b = p[i], c = p[Math.min(p.length - 1, i + 1)];
  let d1x = b.x - a.x, d1y = b.y - a.y, d2x = c.x - b.x, d2y = c.y - b.y;
  const l1 = Math.hypot(d1x, d1y) || 1, l2 = Math.hypot(d2x, d2y) || 1;
  d1x /= l1; d1y /= l1; d2x /= l2; d2y /= l2;
  if (i === 0) { d1x = d2x; d1y = d2y; }
  if (i === p.length - 1) { d2x = d1x; d2y = d1y; }
  let tx = d1x + d2x, ty = d1y + d2y;
  const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
  const nx = -ty, ny = tx;
  return { nx, ny, k: 1 / Math.max(0.35, nx * -d1y + ny * d1x) };
}

/** Parallel polyline at signed distance d (lane offset). */
export function offsetPolyline(p: Vec2[], d: number): Vec2[] {
  if (Math.abs(d) < 1e-6 || p.length < 2) return p;
  return p.map((b, i) => { const m = miter(p, i); return { x: b.x + m.nx * d * m.k, y: b.y + m.ny * d * m.k }; });
}

export interface Track { pts: Vec2[]; cum: number[]; total: number }

export function track(pts: Vec2[]): Track {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  return { pts, cum, total: cum[cum.length - 1] };
}

export interface Pose { x: number; y: number; dx: number; dy: number }

/** Position and unit heading (plan) at arc length s, written into out. */
export function sampleInto(t: Track, s: number, out: Pose): Pose {
  const { pts, cum } = t;
  if (pts.length === 1) { out.x = pts[0].x; out.y = pts[0].y; out.dx = 1; out.dy = 0; return out; }
  let lo = 0, hi = cum.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= s) lo = m; else hi = m; }
  const a = pts[lo], b = pts[hi];
  const L = cum[hi] - cum[lo] || 1;
  const u = Math.max(0, Math.min(1, (s - cum[lo]) / L));
  const dx = b.x - a.x, dy = b.y - a.y, dl = Math.hypot(dx, dy) || 1;
  out.x = a.x + dx * u; out.y = a.y + dy * u; out.dx = dx / dl; out.dy = dy / dl;
  return out;
}

export const sample = (t: Track, s: number): Pose => sampleInto(t, s, { x: 0, y: 0, dx: 1, dy: 0 });

/** Three rotation.y for a plan heading. */
export const yaw = (dx: number, dy: number) => Math.atan2(-dy, dx);

function segDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/**
 * Arc length along a straight blocked leg where it first meets floor-standing equipment or a solid wall
 * (door and gate spans are free). Falls back to the midpoint.
 */
export function obstructionAt(path: Vec2[], items: Item[], hall: Hall): number {
  const t = track(path);
  const polys = items.filter(i => i.elevation < 2 && i.size.w > 0 && i.size.d > 0).map(i => footprint(i));
  const inOpening = (p: Vec2) => hall.openings.some(o => segDist(p, o.a, o.b) < 0.4);
  const onWall = (p: Vec2) => hall.walls.some(w => segDist(p, w.a, w.b) <= w.thickness / 2 + 0.05) && !inOpening(p);
  for (let s = 0; s <= t.total; s += 0.1) {
    const p = sample(t, s);
    if (polys.some(poly => pointInPoly(p, poly)) || onWall(p)) return s;
  }
  return t.total / 2;
}

/**
 * Floor ribbon with a shallow domed cross-section. u runs along the path in metres, v across (0..1).
 */
export function ribbonGeometry(paths: Vec2[][], width: number, y: number, dome = 0.012): THREE.BufferGeometry {
  const V = [0, 0.18, 0.5, 0.82, 1];
  const H = [0, 0.55, 1, 0.55, 0];
  const C = V.length;
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  for (const p of paths) {
    if (p.length < 2) continue;
    const base = pos.length / 3;
    const t = track(p);
    for (let i = 0; i < p.length; i++) {
      const m = miter(p, i);
      for (let c = 0; c < C; c++) {
        const o = (V[c] - 0.5) * width * m.k;
        pos.push(p[i].x + m.nx * o, y + H[c] * dome, p[i].y + m.ny * o);
        uv.push(t.cum[i], V[c]);
      }
      if (i > 0) {
        const r0 = base + (i - 1) * C, r1 = base + i * C;
        for (let c = 0; c < C - 1; c++) idx.push(r0 + c, r0 + c + 1, r1 + c, r0 + c + 1, r1 + c + 1, r1 + c);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  // Winding may face down depending on travel direction; keep normals pointing up for even shading.
  const n = g.getAttribute('normal') as THREE.BufferAttribute;
  for (let i = 0; i < n.count; i++) if (n.getY(i) < 0) n.setXYZ(i, -n.getX(i), -n.getY(i), -n.getZ(i));
  return g;
}
