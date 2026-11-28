import type { Hall, Item, Project, Vec2 } from '../../core/types';
import { footprint, pointInPoly } from '../../core/geometry';
import { buildingFootprint, resolvedBuildings, toSite } from '../../core/site';

// Free floor for the walk companion, by the walker's own rules: equipment below head height and walls block,
// door and gate openings let through. On top of that he needs a clear line of sight from the viewer, so he is
// never hidden behind a wall or a tall machine.

/** Clearance kept around the figure when choosing where to stand. */
export const BODY = 0.32;
/** Clearance while walking through: inside this he fades instead of clipping. */
export const TIGHT = 0.05;
const HEAD_ROOM = 1.75; // equipment hung higher than this is walked under (same as the walk)
const TALL = 1.1;       // equipment taller than this hides him from view

interface Poly { pts: Vec2[]; x0: number; y0: number; x1: number; y1: number; tall: boolean }
interface Seg { a: Vec2; b: Vec2; half: number; len: number; gaps: [number, number][] }

function poly(pts: Vec2[], tall: boolean): Poly {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
  return { pts, x0, y0, x1, y1, tall };
}

const itemCache = new WeakMap<Item[], { body: Poly[]; tight: Poly[] }>();
function itemPolys(items: Item[]) {
  let c = itemCache.get(items);
  if (!c) {
    const low = items.filter(it => it.elevation < HEAD_ROOM);
    c = {
      body: low.map(it => poly(footprint(it, BODY), it.size.h > TALL)),
      tight: low.map(it => poly(footprint(it, TIGHT), it.size.h > TALL)),
    };
    itemCache.set(items, c);
  }
  return c;
}

const inPoly = (p: Vec2, q: Poly) => p.x >= q.x0 && p.x <= q.x1 && p.y >= q.y0 && p.y <= q.y1 && pointInPoly(p, q.pts);

/** Wall segments with their openings (as distances along the wall), mapped into the drawn frame. */
function hallSegs(hall: Hall, map: (v: Vec2) => Vec2 = v => v): Seg[] {
  return hall.walls.map(w => {
    const dx = w.b.x - w.a.x, dy = w.b.y - w.a.y, len = Math.hypot(dx, dy) || 1;
    const off = (pt: Vec2) => Math.abs((pt.x - w.a.x) * dy - (pt.y - w.a.y) * dx) / len;
    const along = (pt: Vec2) => ((pt.x - w.a.x) * dx + (pt.y - w.a.y) * dy) / len;
    const gaps: [number, number][] = [];
    for (const o of hall.openings) {
      if (off(o.a) > 0.05 || off(o.b) > 0.05) continue;
      const ta = along(o.a), tb = along(o.b);
      gaps.push([Math.min(ta, tb), Math.max(ta, tb)]);
    }
    return { a: map(w.a), b: map(w.b), half: w.thickness / 2, len, gaps };
  });
}

const hallCache = new WeakMap<Hall, Seg[]>();
const siteCache = new WeakMap<Project, { segs: Seg[]; feet: Vec2[][] }>();

function siteParts(p: Project) {
  let c = siteCache.get(p);
  if (!c) {
    const bs = resolvedBuildings(p);
    c = { segs: bs.flatMap(b => hallSegs(b.doc.hall, v => toSite(b, v))), feet: bs.map(b => buildingFootprint(b)) };
    siteCache.set(p, c);
  }
  return c;
}

const inGap = (s: Seg, t: number, pad: number) => s.gaps.some(([a, b]) => t > a + pad && t < b - pad);

function nearWall(segs: Seg[], p: Vec2, pad: number): boolean {
  for (const s of segs) {
    const dx = s.b.x - s.a.x, dy = s.b.y - s.a.y;
    const k = Math.max(0, Math.min(1, ((p.x - s.a.x) * dx + (p.y - s.a.y) * dy) / (s.len * s.len)));
    if (Math.hypot(p.x - (s.a.x + k * dx), p.y - (s.a.y + k * dy)) >= s.half + pad) continue;
    if (!inGap(s, k * s.len, pad)) return true;
  }
  return false;
}

/** Where segment p→q crosses segment a→b, as the fraction along a→b, or -1. */
function cross(p: Vec2, q: Vec2, a: Vec2, b: Vec2): number {
  const rx = q.x - p.x, ry = q.y - p.y, sx = b.x - a.x, sy = b.y - a.y;
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-9) return -1;
  const t = ((a.x - p.x) * sy - (a.y - p.y) * sx) / den;
  const u = ((a.x - p.x) * ry - (a.y - p.y) * rx) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? u : -1;
}

function wallBetween(segs: Seg[], p: Vec2, q: Vec2): boolean {
  for (const s of segs) {
    const u = cross(p, q, s.a, s.b);
    if (u >= 0 && !inGap(s, u * s.len, 0.1)) return true;
  }
  return false;
}

function polyBetween(q: Poly, a: Vec2, b: Vec2): boolean {
  if (Math.max(a.x, b.x) < q.x0 || Math.min(a.x, b.x) > q.x1 || Math.max(a.y, b.y) < q.y0 || Math.min(a.y, b.y) > q.y1) return false;
  for (let i = 0; i < q.pts.length; i++) if (cross(a, b, q.pts[i], q.pts[(i + 1) % q.pts.length]) >= 0) return true;
  return false;
}

/**
 * Can the companion stand at `at` and be seen from `eye`? Coordinates are in the drawn frame: the compound when
 * `site`, else the active building's plan.
 */
export function spotFree(p: Project, site: boolean, eye: Vec2, at: Vec2): boolean {
  let segs: Seg[];
  if (site) {
    const parts = siteParts(p), m = 30;
    if (at.x < -m || at.y < -m || at.x > p.site.width + m || at.y > p.site.depth + m) return false;
    for (const f of parts.feet) if (pointInPoly(at, f)) return false;
    segs = parts.segs;
  } else {
    const h = p.hall;
    if (at.x < BODY || at.y < BODY || at.x > h.width - BODY || at.y > h.depth - BODY) return false;
    const polys = itemPolys(p.items);
    for (const q of polys.body) if (inPoly(at, q)) return false;
    for (const q of polys.tight) if (q.tall && polyBetween(q, eye, at)) return false;
    segs = hallCache.get(h) ?? hallSegs(h);
    hallCache.set(h, segs);
  }
  return !nearWall(segs, at, BODY) && !wallBetween(segs, eye, at);
}

/** Is the companion standing inside equipment right now (he fades while passing through)? */
export function insideItem(p: Project, site: boolean, at: Vec2): boolean {
  if (site) return false;
  for (const q of itemPolys(p.items).tight) if (inPoly(at, q)) return true;
  return false;
}
