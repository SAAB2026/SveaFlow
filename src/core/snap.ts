import type { Category, Id, Item, Project, Vec2, Zone } from './types';
import { bounds, footprint, pointInPoly, polysOverlap } from './geometry';

export interface Box { x0: number; y0: number; x1: number; y1: number }
export interface Guide { a: Vec2; b: Vec2 }
export interface Gap { a: Vec2; b: Vec2; d: number }
export interface SnapOpts {
  /** Grid step in metres, 0 disables the grid. */
  grid?: number;
  /** Alignment tolerance in metres. */
  tol?: number;
  /** Snap edges and centres to other items and walls. */
  align?: boolean;
}
export interface SnapResult { delta: Vec2; guides: Guide[]; gaps: Gap[] }

export const GRID = 0.05;
export const ALIGN_TOL = 0.15;
const EPS = 1e-6;

interface Line { v: number; lo: number; hi: number }
type Rect = Box;

const itemBox = (i: Pick<Item, 'position' | 'rotation' | 'size'>): Box => bounds(footprint(i));

function obstacles(project: Project, exclude: Set<Id>): Rect[] {
  const out: Rect[] = project.items.filter(i => !exclude.has(i.id)).map(itemBox);
  for (const w of project.hall.walls) {
    const h = w.thickness / 2;
    if (Math.abs(w.a.x - w.b.x) < EPS) out.push({ x0: w.a.x - h, x1: w.a.x + h, y0: Math.min(w.a.y, w.b.y), y1: Math.max(w.a.y, w.b.y) });
    else if (Math.abs(w.a.y - w.b.y) < EPS) out.push({ x0: Math.min(w.a.x, w.b.x), x1: Math.max(w.a.x, w.b.x), y0: w.a.y - h, y1: w.a.y + h });
  }
  return out;
}

/** Candidate alignment lines: other items' edges and centres, wall lines and faces, hall bounds. */
function candidates(project: Project, exclude: Set<Id>) {
  const xs: Line[] = [], ys: Line[] = [];
  for (const i of project.items) {
    if (exclude.has(i.id)) continue;
    const b = itemBox(i);
    for (const v of [b.x0, (b.x0 + b.x1) / 2, b.x1]) xs.push({ v, lo: b.y0, hi: b.y1 });
    for (const v of [b.y0, (b.y0 + b.y1) / 2, b.y1]) ys.push({ v, lo: b.x0, hi: b.x1 });
  }
  for (const w of project.hall.walls) {
    const h = w.thickness / 2;
    if (Math.abs(w.a.x - w.b.x) < EPS) {
      const lo = Math.min(w.a.y, w.b.y), hi = Math.max(w.a.y, w.b.y);
      for (const v of [w.a.x - h, w.a.x, w.a.x + h]) xs.push({ v, lo, hi });
    } else if (Math.abs(w.a.y - w.b.y) < EPS) {
      const lo = Math.min(w.a.x, w.b.x), hi = Math.max(w.a.x, w.b.x);
      for (const v of [w.a.y - h, w.a.y, w.a.y + h]) ys.push({ v, lo, hi });
    }
  }
  const { width: W, depth: D } = project.hall;
  xs.push({ v: 0, lo: 0, hi: D }, { v: W, lo: 0, hi: D });
  ys.push({ v: 0, lo: 0, hi: W }, { v: D, lo: 0, hi: W });
  return { xs, ys };
}

/** Best alignment offset on one axis, or null when nothing is within tolerance. */
function alignAxis(keys: number[], lines: Line[], tol: number, mid: number): number | null {
  let best: number | null = null, bestAbs = Infinity, bestPerp = Infinity;
  for (const l of lines) {
    for (const k of keys) {
      const d = l.v - k, ad = Math.abs(d);
      if (ad > tol) continue;
      const perp = mid < l.lo ? l.lo - mid : mid > l.hi ? mid - l.hi : 0;
      if (ad < bestAbs - EPS || (Math.abs(ad - bestAbs) <= EPS && perp < bestPerp)) { best = d; bestAbs = ad; bestPerp = perp; }
    }
  }
  return best;
}

/** One guide per aligned line value, spanning the moved box and every target on that line. */
function guidesFor(keys: number[], lines: Line[], lo: number, hi: number, vertical: boolean): Guide[] {
  const spans = new Map<number, { lo: number; hi: number }>();
  for (const l of lines) {
    if (!keys.some(k => Math.abs(l.v - k) < 1e-5)) continue;
    const key = Math.round(l.v * 1e4) / 1e4;
    const s = spans.get(key) ?? { lo, hi };
    spans.set(key, { lo: Math.min(s.lo, l.lo), hi: Math.max(s.hi, l.hi) });
  }
  return [...spans].map(([v, s]) => vertical
    ? { a: { x: v, y: s.lo }, b: { x: v, y: s.hi } }
    : { a: { x: s.lo, y: v }, b: { x: s.hi, y: v } });
}

/** Nearest free distance from the box to an obstacle along each axis. */
export function nearestGaps(box: Box, obs: Rect[], maxGap = 6): Gap[] {
  let bx: Gap | null = null, by: Gap | null = null;
  for (const o of obs) {
    const oy0 = Math.max(box.y0, o.y0), oy1 = Math.min(box.y1, o.y1);
    if (oy1 - oy0 > EPS) {
      const y = (oy0 + oy1) / 2;
      const right = o.x0 - box.x1, left = box.x0 - o.x1;
      if (right >= -EPS && right <= maxGap && (!bx || right < bx.d)) bx = { a: { x: box.x1, y }, b: { x: o.x0, y }, d: Math.max(0, right) };
      if (left >= -EPS && left <= maxGap && (!bx || left < bx.d)) bx = { a: { x: o.x1, y }, b: { x: box.x0, y }, d: Math.max(0, left) };
    }
    const ox0 = Math.max(box.x0, o.x0), ox1 = Math.min(box.x1, o.x1);
    if (ox1 - ox0 > EPS) {
      const x = (ox0 + ox1) / 2;
      const down = o.y0 - box.y1, up = box.y0 - o.y1;
      if (down >= -EPS && down <= maxGap && (!by || down < by.d)) by = { a: { x, y: box.y1 }, b: { x, y: o.y0 }, d: Math.max(0, down) };
      if (up >= -EPS && up <= maxGap && (!by || up < by.d)) by = { a: { x, y: o.y1 }, b: { x, y: box.y0 }, d: Math.max(0, up) };
    }
  }
  return [bx, by].filter((g): g is Gap => !!g && g.d > EPS);
}

/** Snap a free box (e.g. a placement ghost) moved by proposedDelta. */
export function snapBox(project: Project, exclude: Id[], box: Box, proposedDelta: Vec2, opts: SnapOpts = {}): SnapResult {
  const grid = opts.grid ?? GRID, tol = opts.tol ?? ALIGN_TOL, align = opts.align ?? true;
  const ex = new Set(exclude);
  const mv = (dx: number, dy: number): Box => ({ x0: box.x0 + dx, x1: box.x1 + dx, y0: box.y0 + dy, y1: box.y1 + dy });
  const p = mv(proposedDelta.x, proposedDelta.y);
  const kx = [p.x0, (p.x0 + p.x1) / 2, p.x1], ky = [p.y0, (p.y0 + p.y1) / 2, p.y1];
  const { xs, ys } = align ? candidates(project, ex) : { xs: [], ys: [] };
  const ax = align ? alignAxis(kx, xs, tol, (p.y0 + p.y1) / 2) : null;
  const ay = align ? alignAxis(ky, ys, tol, (p.x0 + p.x1) / 2) : null;
  const snapGrid = (v: number) => (grid > 0 ? Math.round(v / grid) * grid - v : 0);
  const dx = ax ?? snapGrid(p.x0), dy = ay ?? snapGrid(p.y0);
  const delta = { x: proposedDelta.x + dx, y: proposedDelta.y + dy };
  const f = mv(delta.x, delta.y);
  const guides: Guide[] = [];
  if (ax !== null) guides.push(...guidesFor([f.x0, (f.x0 + f.x1) / 2, f.x1], xs, f.y0, f.y1, true));
  if (ay !== null) guides.push(...guidesFor([f.y0, (f.y0 + f.y1) / 2, f.y1], ys, f.x0, f.x1, false));
  return { delta, guides, gaps: nearestGaps(f, obstacles(project, ex)) };
}

/** Snap a move of the given items. Positions are read from `project` (state before the move). */
export function snapMove(project: Project, movingIds: Id[], proposedDelta: Vec2, opts: SnapOpts = {}): SnapResult {
  const moving = project.items.filter(i => movingIds.includes(i.id));
  if (!moving.length) return { delta: proposedDelta, guides: [], gaps: [] };
  const box = bounds(moving.flatMap(i => footprint(i)));
  return snapBox(project, movingIds, box, proposedDelta, opts);
}

export interface MoveIssues { overlap: boolean; outside: boolean; zone: boolean; polys: Vec2[][]; zoneName?: string }
export type Issue = 'overlap' | 'outside' | 'zone';
type Placed = Pick<Item, 'position' | 'rotation' | 'size' | 'elevation'>;

/** Zones that equipment may never stand in: corridors, keep-outs and hard zones. */
export const blockingZones = (project: Project): Zone[] =>
  project.zones.filter(z => z.kind === 'corridor' || z.kind === 'keepout' || z.hard);

function isConvex(poly: Vec2[]): boolean {
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], c = poly[(i + 2) % poly.length];
    const z = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(z) < EPS) continue;
    if (sign && Math.sign(z) !== sign) return false;
    sign = Math.sign(z);
  }
  return true;
}

const segsCross = (p: Vec2, q: Vec2, a: Vec2, b: Vec2) => {
  const o = (u: Vec2, v: Vec2, w: Vec2) => (v.x - u.x) * (w.y - u.y) - (v.y - u.y) * (w.x - u.x);
  const d1 = o(a, b, p), d2 = o(a, b, q), d3 = o(p, q, a), d4 = o(p, q, b);
  return ((d1 > EPS && d2 < -EPS) || (d1 < -EPS && d2 > EPS)) && ((d3 > EPS && d4 < -EPS) || (d3 < -EPS && d4 > EPS));
};

/** Whether a convex footprint enters a zone polygon (which may be concave). Touching edges do not count. */
export function entersZone(poly: Vec2[], zone: Vec2[]): boolean {
  if (zone.length < 3) return false;
  if (isConvex(zone)) return polysOverlap(poly, zone);
  const cx = poly.reduce((a, p) => a + p.x, 0) / poly.length, cy = poly.reduce((a, p) => a + p.y, 0) / poly.length;
  if (pointInPoly({ x: cx, y: cy }, zone)) return true;
  if (zone.some(z => pointInPoly(z, poly))) return true;
  for (let i = 0; i < poly.length; i++)
    for (let j = 0; j < zone.length; j++)
      if (segsCross(poly[i], poly[(i + 1) % poly.length], zone[j], zone[(j + 1) % zone.length])) return true;
  return false;
}

/** Collisions, hall bounds and blocked zones for items at their given positions, ignoring `exclude`. */
export function placementIssues(project: Project, placed: Placed[], exclude: Id[] = []): MoveIssues {
  const ex = new Set(exclude);
  const others = project.items.filter(i => !ex.has(i.id));
  const polys = placed.map(i => footprint(i));
  const { width: W, depth: D } = project.hall;
  const outside = polys.some(poly => poly.some(p => p.x < -EPS || p.y < -EPS || p.x > W + EPS || p.y > D + EPS));
  const overlap = placed.some((m, k) => others.some(o => {
    const vz = Math.min(m.elevation + m.size.h, o.elevation + o.size.h) - Math.max(m.elevation, o.elevation);
    return vz > EPS && polysOverlap(polys[k], footprint(o));
  }));
  const zones = blockingZones(project);
  let hit: Zone | undefined;
  placed.some((m, k) => m.elevation < EPS && (hit = zones.find(z => entersZone(polys[k], z.polygon))));
  return { overlap, outside, zone: !!hit, polys, zoneName: hit?.name };
}

/** The most important reason a placement is blocked, or null when it is free. */
export const firstIssue = (i: Pick<MoveIssues, 'overlap' | 'outside' | 'zone'>): Issue | null =>
  i.outside ? 'outside' : i.overlap ? 'overlap' : i.zone ? 'zone' : null;

/** Footprints of the moved items and whether they collide with other items, leave the hall or enter a blocked zone. */
export function moveIssues(project: Project, movingIds: Id[], delta: Vec2): MoveIssues {
  const ids = new Set(movingIds);
  const moved = project.items.filter(i => ids.has(i.id)).map(i => ({ ...i, position: { x: i.position.x + delta.x, y: i.position.y + delta.y } }));
  return placementIssues(project, moved, movingIds);
}

const PREFIX: Record<Category, string> = {
  machine: 'M', bench: 'A', jig: 'J', robot: 'R', storage: 'S', cabinet: 'V',
  transport: 'P', utility: 'U', safety: 'K', generic: 'G',
};

export const labelPrefix = (c: Category) => PREFIX[c] ?? 'G';

/** Next free label for a prefix, e.g. "M12" when M1..M11 exist. */
export function nextLabel(items: Pick<Item, 'label'>[], prefix: string): string {
  const re = new RegExp(`^${prefix.replace(/[^A-Za-z]/g, '')}(\\d+)$`);
  let max = 0;
  for (const i of items) { const m = re.exec(i.label); if (m) max = Math.max(max, +m[1]); }
  return `${prefix}${max + 1}`;
}

/** Letter prefix of an existing label ("M10" -> "M"). */
export const prefixOf = (label: string) => /^[A-Za-z]+/.exec(label)?.[0] ?? 'G';
