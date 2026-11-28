import type { Building, Category, Clearance, Id, Item, Project, Site, Vec2, Zone } from './types';
import { bounds, footprint, pointInPoly, polysOverlap, toPlan } from './geometry';
import { buildingFootprint, resolvedBuildings, toSite } from './site';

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
  const overlap = placed.some((m, k) => others.some(o => shareHeight(m, o) && polysOverlap(polys[k], footprint(o))));
  const zones = blockingZones(project);
  let hit: Zone | undefined;
  placed.some((m, k) => m.elevation < EPS && (hit = zones.find(z => entersZone(polys[k], z.polygon))));
  return { overlap, outside, zone: !!hit, polys, zoneName: hit?.name };
}

/** The most important reason a placement is blocked, or null when it is free. */
export const firstIssue = (i: Pick<MoveIssues, 'overlap' | 'outside' | 'zone'>): Issue | null =>
  i.outside ? 'outside' : i.overlap ? 'overlap' : i.zone ? 'zone' : null;

/**
 * Footprints of the moved items and whether they collide with other items, leave the hall or enter a blocked zone.
 * `elevations` gives new heights for items that land on (or come off) a surface.
 */
export function moveIssues(project: Project, movingIds: Id[], delta: Vec2, elevations?: Map<Id, number>): MoveIssues {
  const ids = new Set(movingIds);
  const moved = project.items.filter(i => ids.has(i.id)).map(i => ({
    ...i, position: { x: i.position.x + delta.x, y: i.position.y + delta.y }, elevation: elevations?.get(i.id) ?? i.elevation,
  }));
  return placementIssues(project, moved, movingIds);
}

// ---- Stacking ----

/** Vertical slack in metres: an item resting within this of another item's top stands on it, not in it. */
export const STACK_TOL = 0.01;
/** Surfaces higher than this only take tiny items. */
const SURFACE_MAX = 1.3;
/** Items taller than this stand on the floor. */
const CARRY_MAX_H = 1.2;
const SURFACES = /bench|table|desk|\bcart\b|trolley|pallet|platform|stand|stillage|plinth/;
const NEVER = /robot|fence|guard|barrier|column|pillar|forklift|agv|tank|receiver|\bbin\b|container|skip|crane|rack|shel/;

type Body = Pick<Item, 'position' | 'rotation' | 'size' | 'elevation'>;
type Tagged = Body & Pick<Item, 'id' | 'assetId' | 'name'>;

const top = (i: Body) => i.elevation + i.size.h;
const tiny = (s: Item['size']) => Math.max(s.w, s.d) <= 0.4 && s.h <= 0.4;

/** Whether two items share height. One resting on the other's top, within STACK_TOL, does not. */
export function shareHeight(a: Pick<Item, 'elevation' | 'size'>, b: Pick<Item, 'elevation' | 'size'>): boolean {
  const [lo, hi] = a.elevation <= b.elevation ? [a, b] : [b, a];
  const t = lo.elevation + lo.size.h;
  if (hi.elevation >= t - EPS) return false;
  return !(hi.elevation > lo.elevation + EPS && hi.elevation >= t - STACK_TOL);
}

/** Whether `support` has a top that `moving` can stand on: a bench, table, cart or platform, or a low item, and bigger than `moving`. */
export function canSupport(support: Tagged, moving: Pick<Item, 'size'>): boolean {
  const m = moving.size, s = support.size;
  if (m.h > CARRY_MAX_H) return false;
  const key = `${support.assetId} ${support.name}`.toLowerCase();
  if (NEVER.test(key)) return false;
  if (!SURFACES.test(key) && top(support) > SURFACE_MAX + EPS && !tiny(m)) return false;
  return Math.min(m.w, m.d) < Math.min(s.w, s.d) - EPS && Math.max(m.w, m.d) < Math.max(s.w, s.d) - EPS;
}

/** The item whose top an item centred at `at` would rest on (the highest one that can carry it), or null for the floor. */
export function surfaceUnder(project: Project, at: Vec2, moving: Pick<Item, 'size'>, exclude: Id[] = []): Item | null {
  const ex = new Set(exclude);
  let best: Item | null = null;
  for (const o of project.items) {
    if (ex.has(o.id) || !pointInPoly(at, footprint(o)) || !canSupport(o, moving)) continue;
    if (!best || top(o) > top(best)) best = o;
  }
  return best;
}

/** Whether the item stands on the floor or on another item's top (not mounted at some other height). */
export function isResting(project: Project, item: Body & Pick<Item, 'id'>, exclude: Id[] = []): boolean {
  if (item.elevation < STACK_TOL) return true;
  const ex = new Set(exclude);
  return project.items.some(o => o.id !== item.id && !ex.has(o.id) && Math.abs(top(o) - item.elevation) <= STACK_TOL && pointInPoly(item.position, footprint(o)));
}

const restsOn = (rider: Body, carrier: Body) =>
  rider.elevation > carrier.elevation + EPS && Math.abs(top(carrier) - rider.elevation) <= STACK_TOL && pointInPoly(rider.position, footprint(carrier));

/** Unlocked items resting (directly or in a stack) on any of `ids`, so they travel with their support. */
export function ridersOf(project: Project, ids: Id[]): Id[] {
  const carried = project.items.filter(i => ids.includes(i.id));
  const out: Id[] = [];
  for (let grew = true; grew;) {
    grew = false;
    for (const i of project.items) {
      if (i.locked || ids.includes(i.id) || out.includes(i.id) || !carried.some(c => restsOn(i, c))) continue;
      out.push(i.id); carried.push(i); grew = true;
    }
  }
  return out;
}

export interface StackResult {
  /** New elevation of every moved item. */
  elevation: Map<Id, number>;
  /** Items whose tops the moved items now rest on. */
  surfaces: Item[];
}

/**
 * Heights for items moved by `delta`: a resting item lands on the surface under its centre, or the floor when there is none;
 * an item riding on another moved item keeps its place on it; mounted items keep their height.
 */
export function stackMove(project: Project, movingIds: Id[], delta: Vec2): StackResult {
  const moving = project.items.filter(i => movingIds.includes(i.id));
  const dz = new Map<Id, number>();
  const surfaces: Item[] = [];
  const lift = (i: Item, depth: number): number => {
    const known = dz.get(i.id);
    if (known !== undefined) return known;
    let v = 0;
    const carrier = depth < 8 ? moving.find(c => c !== i && restsOn(i, c)) : undefined;
    if (carrier) v = lift(carrier, depth + 1);
    else if (isResting(project, i, movingIds)) {
      const s = surfaceUnder(project, { x: i.position.x + delta.x, y: i.position.y + delta.y }, i, movingIds);
      if (s && !surfaces.includes(s)) surfaces.push(s);
      v = (s ? top(s) : 0) - i.elevation;
    }
    dz.set(i.id, v);
    return v;
  };
  const elevation = new Map(moving.map(i => [i.id, +Math.max(0, i.elevation + lift(i, 0)).toFixed(4)]));
  return { elevation, surfaces };
}

// ---- Painting rows ----

/** Most copies one paint stroke lays. */
export const ROW_MAX = 40;

/**
 * Centre-to-centre step for copies laid in a row along a plan axis: the footprint's extent along the axis plus
 * the wider of the two access clearances facing each other across the gap (neighbours share that aisle).
 * `tight` leaves no gap, so the footprints touch.
 */
export function rowPitch(a: { size: Item['size']; clearance?: Clearance }, rotation: number, axis: 'x' | 'y', tight = false): number {
  const at = { position: { x: 0, y: 0 }, rotation };
  const body = bounds(footprint({ ...at, size: a.size }));
  const ext = axis === 'x' ? body.x1 - body.x0 : body.y1 - body.y0;
  if (tight || !a.clearance) return +ext.toFixed(4);
  const c = a.clearance, hw = a.size.w / 2, hd = a.size.d / 2;
  // Local frame: the front is +y, so the access box runs from the back to the front and from the left to the right.
  const reach = bounds([
    toPlan(at, -hw - c.left, -hd - c.back), toPlan(at, hw + c.right, -hd - c.back),
    toPlan(at, hw + c.right, hd + c.front), toPlan(at, -hw - c.left, hd + c.front),
  ]);
  const gap = axis === 'x' ? Math.max(reach.x1 - body.x1, body.x0 - reach.x0) : Math.max(reach.y1 - body.y1, body.y0 - reach.y0);
  return +(ext + Math.max(0, gap)).toFixed(4);
}

const PREFIX: Record<Category, string> = {
  machine: 'M', bench: 'A', jig: 'J', robot: 'R', storage: 'S', cabinet: 'V',
  transport: 'P', utility: 'U', safety: 'K', generic: 'G', product: 'F',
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

// ---- Site level ----

/** Grid for buildings on the site, metres. */
export const SITE_GRID = 1;
/** How close a building edge must come to a kerb before it snaps to it, metres. */
export const KERB_TOL = 2;

/** A kerb line; `side` is the direction (+1 / -1 along the axis) in which the kerb faces away from the road. */
interface Kerb extends Line { side: 1 | -1 }

/** Kerb lines of the straight, axis-aligned road segments on the site. */
export function kerbs(site: Pick<Site, 'elements'>): { xs: Kerb[]; ys: Kerb[] } {
  const xs: Kerb[] = [], ys: Kerb[] = [];
  for (const e of site.elements) {
    if (e.kind !== 'road' || !e.path || e.path.length < 2) continue;
    const h = (e.width ?? 6) / 2;
    for (let i = 0; i + 1 < e.path.length; i++) {
      const a = e.path[i], b = e.path[i + 1];
      if (Math.abs(a.x - b.x) < EPS) {
        const lo = Math.min(a.y, b.y), hi = Math.max(a.y, b.y);
        xs.push({ v: a.x - h, lo, hi, side: -1 }, { v: a.x + h, lo, hi, side: 1 });
      } else if (Math.abs(a.y - b.y) < EPS) {
        const lo = Math.min(a.x, b.x), hi = Math.max(a.x, b.x);
        ys.push({ v: a.y - h, lo, hi, side: -1 }, { v: a.y + h, lo, hi, side: 1 });
      }
    }
  }
  return { xs, ys };
}

export interface SiteSnapOpts { grid?: number; tol?: number }

/**
 * Snap a box on the site moved by `proposed`: an edge that comes within `tol` of a kerb running alongside
 * it lands on the kerb (outside the road), otherwise the box's corner lands on the grid.
 */
export function snapSiteBox(site: Pick<Site, 'elements'>, box: Box, proposed: Vec2, opts: SiteSnapOpts = {}): { delta: Vec2; guides: Guide[] } {
  const grid = opts.grid ?? SITE_GRID, tol = opts.tol ?? KERB_TOL;
  const mv = (dx: number, dy: number): Box => ({ x0: box.x0 + dx, x1: box.x1 + dx, y0: box.y0 + dy, y1: box.y1 + dy });
  const p = mv(proposed.x, proposed.y);
  const { xs, ys } = tol > 0 ? kerbs(site) : { xs: [], ys: [] };
  const pick = (lines: Kerb[], lo: number, hi: number, kMin: number, kMax: number) => {
    let best: { d: number; v: number } | null = null;
    for (const l of lines) {
      if (l.hi < lo - EPS || l.lo > hi + EPS) continue;
      // A box west of a road touches its west kerb with its east edge, and so on.
      const d = l.v - (l.side > 0 ? kMin : kMax);
      if (Math.abs(d) <= tol && (!best || Math.abs(d) < Math.abs(best.d) - EPS)) best = { d, v: l.v };
    }
    return best;
  };
  const ax = pick(xs, p.y0, p.y1, p.x0, p.x1), ay = pick(ys, p.x0, p.x1, p.y0, p.y1);
  const g = (v: number) => (grid > 0 ? Math.round(v / grid) * grid - v : 0);
  const delta = { x: proposed.x + (ax ? ax.d : g(p.x0)), y: proposed.y + (ay ? ay.d : g(p.y0)) };
  const f = mv(delta.x, delta.y), ext = Math.max(2, tol * 2);
  const guides: Guide[] = [];
  if (ax) guides.push({ a: { x: ax.v, y: f.y0 - ext }, b: { x: ax.v, y: f.y1 + ext } });
  if (ay) guides.push({ a: { x: f.x0 - ext, y: ay.v }, b: { x: f.x1 + ext, y: ay.v } });
  return { delta, guides };
}

/** Buildings stand at quarter turns. */
export const quarterTurn = (deg: number) => ((Math.round(deg / 90) * 90) % 360 + 360) % 360;

/** Whether a footprint on the site overlaps any building other than `exclude`. Touching walls are fine. */
export function overlapsBuilding(project: Project, poly: Vec2[], exclude?: Id): boolean {
  return resolvedBuildings(project).some(b => b.id !== exclude && polysOverlap(poly, buildingFootprint(b)));
}

/** Whether a footprint leaves the compound. */
export const outsideSite = (site: Pick<Site, 'width' | 'depth'>, poly: Vec2[]) =>
  poly.some(p => p.x < -EPS || p.y < -EPS || p.x > site.width + EPS || p.y > site.depth + EPS);

export interface BuildingSnap {
  origin: Vec2; rotation: number; footprint: Vec2[]; guides: Guide[];
  overlap: boolean; outside: boolean;
  /** overlap or outside: the building may not be dropped here. */
  blocked: boolean;
}

/**
 * Where a building lands when its centre is dragged to `centre` at `rotation`: snapped to kerbs and the
 * 1 m grid, and blocked when it would overlap another building or leave the compound. `b` may be a new building not yet on the site.
 */
export function snapBuildingAt(project: Project, b: Building, centre: Vec2, rotation: number, opts: SiteSnapOpts = {}): BuildingSnap {
  const rot = quarterTurn(rotation);
  const { width: w, depth: d } = b.doc.hall;
  const half = toSite({ origin: { x: 0, y: 0 }, rotation: rot }, { x: w / 2, y: d / 2 });
  const o0 = { x: centre.x - half.x, y: centre.y - half.y };
  const box = bounds(buildingFootprint({ ...b, origin: o0, rotation: rot }));
  const r = snapSiteBox(project.site, box, { x: 0, y: 0 }, opts);
  const origin = { x: +(o0.x + r.delta.x).toFixed(4), y: +(o0.y + r.delta.y).toFixed(4) };
  const poly = buildingFootprint({ ...b, origin, rotation: rot });
  const overlap = overlapsBuilding(project, poly, b.id), outside = outsideSite(project.site, poly);
  return { origin, rotation: rot, footprint: poly, guides: r.guides, overlap, outside, blocked: overlap || outside };
}

/** Same as snapBuildingAt for a building already on the site. */
export function snapBuilding(project: Project, id: Id, centre: Vec2, rotation: number, opts: SiteSnapOpts = {}): BuildingSnap | null {
  const b = resolvedBuildings(project).find(x => x.id === id);
  return b ? snapBuildingAt(project, b, centre, rotation, opts) : null;
}

/** Centre of a building on the site. */
export function buildingCentre(b: Building): Vec2 {
  return toSite(b, { x: b.doc.hall.width / 2, y: b.doc.hall.depth / 2 });
}
