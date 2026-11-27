import type { Item, Vec2 } from './types';

export const rad = (deg: number) => (deg * Math.PI) / 180;

/** Local footprint point (lx along w, ly along d) to plan coordinates. */
export function toPlan(item: Pick<Item, 'position' | 'rotation'>, lx: number, ly: number): Vec2 {
  const t = rad(item.rotation);
  const c = Math.cos(t), s = Math.sin(t);
  return { x: item.position.x + lx * c + ly * s, y: item.position.y - lx * s + ly * c };
}

/** Footprint corners in plan coordinates, clockwise starting at local (-w/2,-d/2). */
export function footprint(item: Pick<Item, 'position' | 'rotation' | 'size'>, pad = 0): Vec2[] {
  const hw = item.size.w / 2 + pad, hd = item.size.d / 2 + pad;
  return [toPlan(item, -hw, -hd), toPlan(item, hw, -hd), toPlan(item, hw, hd), toPlan(item, -hw, hd)];
}

export function bounds(pts: Vec2[]) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
  return { x0, y0, x1, y1 };
}

/** Separating axis test for convex polygons. Touching edges do not count as overlap. */
export function polysOverlap(a: Vec2[], b: Vec2[], eps = 1e-6): boolean {
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i], q = poly[(i + 1) % poly.length];
      const nx = q.y - p.y, ny = p.x - q.x;
      let amin = Infinity, amax = -Infinity, bmin = Infinity, bmax = -Infinity;
      for (const v of a) { const d = v.x * nx + v.y * ny; amin = Math.min(amin, d); amax = Math.max(amax, d); }
      for (const v of b) { const d = v.x * nx + v.y * ny; bmin = Math.min(bmin, d); bmax = Math.max(bmax, d); }
      if (amax <= bmin + eps || bmax <= amin + eps) return false;
    }
  }
  return true;
}

export function polygonArea(pts: Vec2[]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; s += p.x * q.y - q.x * p.y; }
  return Math.abs(s) / 2;
}

export function pointInPoly(p: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

export const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);
export const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 },
];
export const fmtM = (m: number) => `${m.toFixed(2)} m`;
