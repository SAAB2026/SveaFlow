import type { Hall, Opening, Project, Vec2, Wall, Zone } from './types';
import type { Op } from './store';
import { activeBuilding, toSite } from './site';
import { rect } from './geometry';

// Pure geometry for editing the building shell: moving outer walls, placing doors and gates, painting rooms.
// The hall always spans [0, width] x [0, depth] with its four outer walls on those lines, so growing or
// shrinking the north or west side shifts the content and the building's site origin to keep everything put.

export type Side = 'n' | 'e' | 's' | 'w';
export type OpeningKind = 'door' | 'gate';

export const MIN_HALL = 6;
export const MAX_HALL = 600;
export const HALL_SNAP = 0.5;
export const OPENING_SPEC: Record<OpeningKind, { width: number; height: number; label: string }> = {
  door: { width: 1, height: 2.1, label: 'Door' },
  gate: { width: 4, height: 4.5, label: 'Gate' },
};

const TOL = 0.05;     // a wall endpoint counts as on a hall line within this distance
const END = 0.2;      // openings keep this far from a wall's ends (corners)
const MIN_SPAN = 0.3; // shorter walls or openings are dropped
const ROOM_MIN = 1;
const ROOM_COLORS = ['#dbeafe', '#dcfce7', '#fef3c7', '#fce7f3', '#ede9fe', '#ccfbf1'];

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const pt = (x: number, y: number): Vec2 => ({ x: r3(x), y: r3(y) });
const newId = (p: string) => `${p}_${Math.random().toString(36).slice(2, 9)}`;

/** Size class of a building by floor area. */
export function sizeClassOf(w: number, d: number): 'S' | 'M' | 'L' | 'XL' {
  const a = w * d;
  return a < 400 ? 'S' : a < 1200 ? 'M' : a < 3000 ? 'L' : 'XL';
}

/** The outer side a segment lies on, if any. */
export function sideOf(hall: Pick<Hall, 'width' | 'depth'>, a: Vec2, b: Vec2): Side | null {
  const on = (p: number, q: number, v: number) => Math.abs(p - v) < TOL && Math.abs(q - v) < TOL;
  if (on(a.y, b.y, 0)) return 'n';
  if (on(a.x, b.x, hall.width)) return 'e';
  if (on(a.y, b.y, hall.depth)) return 's';
  if (on(a.x, b.x, 0)) return 'w';
  return null;
}

/** How far the content moves when a side grows by `delta` (only north and west move the origin). */
export function shiftFor(side: Side, delta: number): Vec2 {
  return side === 'w' ? { x: delta, y: 0 } : side === 'n' ? { x: 0, y: delta } : { x: 0, y: 0 };
}

/** Clip a segment to the box [0, W] x [0, D] (Liang-Barsky). Null when nothing is left inside. */
function clip(a: Vec2, b: Vec2, W: number, D: number): [Vec2, Vec2] | null {
  const dx = b.x - a.x, dy = b.y - a.y;
  let t0 = 0, t1 = 1;
  const edges: [number, number][] = [[-dx, a.x], [dx, W - a.x], [-dy, a.y], [dy, D - a.y]];
  for (const [p, q] of edges) {
    if (Math.abs(p) < 1e-12) { if (q < -TOL) return null; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return null; t0 = Math.max(t0, t); } else { if (t < t0) return null; t1 = Math.min(t1, t); }
  }
  return [pt(clamp(a.x + dx * t0, 0, W), clamp(a.y + dy * t0, 0, D)), pt(clamp(a.x + dx * t1, 0, W), clamp(a.y + dy * t1, 0, D))];
}

/** Slide an opening along its outer wall so it fits between the corners, shrinking it only if the wall is shorter. */
function fitOnSide(o: Opening, side: Side, W: number, D: number): Opening | null {
  const horiz = side === 'n' || side === 's';
  const L = horiz ? W : D;
  const line = side === 'n' ? 0 : side === 's' ? D : side === 'e' ? W : 0;
  let sa = horiz ? o.a.x : o.a.y, sb = horiz ? o.b.x : o.b.y;
  const flip = sa > sb;
  if (flip) [sa, sb] = [sb, sa];
  let len = sb - sa;
  const room = L - 2 * END;
  if (room < MIN_SPAN) return null;
  if (len > room) { len = room; sa = END; }
  sa = clamp(sa, END, L - END - len);
  sb = sa + len;
  const at = (s: number) => (horiz ? pt(s, line) : pt(line, s));
  return { ...o, a: at(flip ? sb : sa), b: at(flip ? sa : sb) };
}

/**
 * The hall with one outer side moved outward by `delta` metres (negative moves it inward).
 * The outer walls are rebuilt on the new outline; interior walls and openings keep their place on the
 * floor, are clipped to the new outline, and openings on the moved wall travel with it.
 */
export function resizeHall(hall: Hall, side: Side, delta: number): Hall {
  const horiz = side === 'e' || side === 'w';
  const W = r3(hall.width + (horiz ? delta : 0)), D = r3(hall.depth + (horiz ? 0 : delta));
  const s = shiftFor(side, delta);
  const mv = (p: Vec2) => pt(p.x + s.x, p.y + s.y);

  const outer: Partial<Record<Side, Wall>> = {};
  const inner: Wall[] = [];
  for (const w of hall.walls) {
    const sd = sideOf(hall, w.a, w.b);
    if (sd) outer[sd] ??= w;
    else inner.push(w);
  }
  const ref = outer.n ?? outer.e ?? outer.s ?? outer.w;
  const sides: Side[] = ref ? (['n', 'e', 's', 'w'] as Side[]).filter(k => outer[k]) : ['n', 'e', 's', 'w'];
  const ends: Record<Side, [Vec2, Vec2]> = {
    n: [pt(0, 0), pt(W, 0)], e: [pt(W, 0), pt(W, D)], s: [pt(W, D), pt(0, D)], w: [pt(0, D), pt(0, 0)],
  };
  const walls: Wall[] = sides.map(k => {
    const w = outer[k];
    return { id: w?.id ?? `w_${k}`, a: ends[k][0], b: ends[k][1], thickness: w?.thickness ?? ref?.thickness ?? 0.25, height: w?.height ?? hall.height };
  });
  // Points on the moved wall travel with it: partitions stretch to meet it, openings stay in it.
  const onMoved = (v: Vec2) => (side === 'n' ? Math.abs(v.y) : side === 's' ? Math.abs(v.y - hall.depth) : side === 'w' ? Math.abs(v.x) : Math.abs(v.x - hall.width)) < TOL;
  const toMoved = (v: Vec2) => (side === 'n' ? pt(v.x, 0) : side === 's' ? pt(v.x, D) : side === 'w' ? pt(0, v.y) : pt(W, v.y));
  const follow = (v: Vec2) => (onMoved(v) ? toMoved(mv(v)) : mv(v));
  for (const w of inner) {
    const c = clip(follow(w.a), follow(w.b), W, D);
    if (c && Math.hypot(c[1].x - c[0].x, c[1].y - c[0].y) >= MIN_SPAN) walls.push({ ...w, a: c[0], b: c[1] });
  }

  const openings: Opening[] = [];
  for (const o of hall.openings) {
    const sd = sideOf(hall, o.a, o.b);
    const a = sd === side ? follow(o.a) : mv(o.a), b = sd === side ? follow(o.b) : mv(o.b);
    if (sd) {
      const f = fitOnSide({ ...o, a, b }, sd, W, D);
      if (f) openings.push(f);
      continue;
    }
    const c = clip(a, b, W, D);
    if (c && Math.hypot(c[1].x - c[0].x, c[1].y - c[0].y) >= MIN_SPAN) openings.push({ ...o, a: c[0], b: c[1] });
  }
  return { ...hall, width: W, depth: D, walls, openings };
}

/**
 * Every op for a side move, computed from the unedited project so it can be previewed repeatedly during a drag:
 * the new hall and, for the north and west sides, items, zones, underlay and the building's site origin shifted
 * so nothing moves on the floor or on the site.
 */
export function resizeOps(p: Project, side: Side, delta: number): Op[] {
  const ops: Op[] = [{ t: 'setHall', hall: resizeHall(p.hall, side, delta) }];
  if (side === 'e' || side === 's') return ops;
  const s = shiftFor(side, delta);
  const mv = (v: Vec2) => pt(v.x + s.x, v.y + s.y);
  ops.push({ t: 'updateItems', patches: p.items.map(i => ({ id: i.id, patch: { position: mv(i.position) } })) });
  ops.push({ t: 'setZones', zones: p.zones.map(z => ({ ...z, polygon: z.polygon.map(mv) })) });
  if (p.underlay) ops.push({ t: 'setUnderlay', underlay: { ...p.underlay, origin: mv(p.underlay.origin) } });
  const b = activeBuilding(p);
  if (b) {
    const o = toSite(b, { x: -s.x, y: -s.y });
    ops.push({ t: 'updateBuilding', id: b.id, patch: { origin: pt(o.x, o.y) } });
  }
  return ops;
}

/** New dimension for a side drag of `raw` metres: snapped to the grid, never below the minimum. */
export function snapDimension(current: number, raw: number): { value: number; atMin: boolean } {
  const min = Math.min(MIN_HALL, current);
  if (Math.abs(raw) < HALL_SNAP / 2) return { value: current, atMin: false };
  const v = Math.round((current + raw) / HALL_SNAP) * HALL_SNAP;
  return { value: r3(clamp(v, min, MAX_HALL)), atMin: v < min };
}

/** Next free numbered name, e.g. "Door 3" after "Door 1" and "Door 2". */
export function nextName(names: string[], base: string): string {
  const re = new RegExp(`^${base} (\\d+)$`);
  const max = names.reduce((m, n) => Math.max(m, Number(re.exec(n)?.[1] ?? 0)), 0);
  return `${base} ${max + 1}`;
}

/**
 * An opening of `width` metres centred on the wall nearest `point` (within `tol` of its face),
 * slid along the wall so it stays clear of the ends. Null when no wall is close or the wall is too short.
 * The result has no id or name yet.
 */
export function openingOnWall(hall: Hall, point: Vec2, width: number, kind: OpeningKind = width >= 2 ? 'gate' : 'door', tol = 0.75): Opening | null {
  let best: { w: Wall; d: number; s: number; L: number; ux: number; uy: number } | null = null;
  for (const w of hall.walls) {
    const dx = w.b.x - w.a.x, dy = w.b.y - w.a.y, L = Math.hypot(dx, dy);
    if (L < MIN_SPAN) continue;
    const ux = dx / L, uy = dy / L;
    const s = (point.x - w.a.x) * ux + (point.y - w.a.y) * uy;
    const off = Math.abs((point.x - w.a.x) * uy - (point.y - w.a.y) * ux);
    const d = Math.max(0, off - w.thickness / 2) + Math.max(0, -s, s - L);
    if (d <= tol && (!best || d < best.d)) best = { w, d, s, L, ux, uy };
  }
  if (!best) return null;
  const { w, s, L, ux, uy } = best;
  if (L - 2 * END < width) return null;
  const half = width / 2;
  const c = clamp(Math.round(s * 10) / 10, END + half, L - END - half);
  return {
    id: '', kind, name: '',
    a: pt(w.a.x + ux * (c - half), w.a.y + uy * (c - half)),
    b: pt(w.a.x + ux * (c + half), w.a.y + uy * (c + half)),
    height: Math.min(OPENING_SPEC[kind].height, w.height),
  };
}

/** Whether an opening overlaps (or nearly touches) another opening on the same wall line. */
export function openingClash(hall: Hall, o: Opening, gap = 0.1): boolean {
  const dx = o.b.x - o.a.x, dy = o.b.y - o.a.y, L = Math.hypot(dx, dy);
  if (L < 1e-6) return false;
  const ux = dx / L, uy = dy / L;
  const along = (p: Vec2) => (p.x - o.a.x) * ux + (p.y - o.a.y) * uy;
  const off = (p: Vec2) => Math.abs((p.x - o.a.x) * uy - (p.y - o.a.y) * ux);
  return hall.openings.some(e => {
    if (e.id === o.id || off(e.a) > 0.3 || off(e.b) > 0.3) return false;
    const s0 = Math.min(along(e.a), along(e.b)), s1 = Math.max(along(e.a), along(e.b));
    return s0 < L + gap && s1 > -gap;
  });
}

/** The existing opening nearest `point`, if within `tol` of its span. */
export function openingAt(hall: Hall, point: Vec2, tol = 0.6): Opening | null {
  let best: Opening | null = null, bd = tol;
  for (const o of hall.openings) {
    const dx = o.b.x - o.a.x, dy = o.b.y - o.a.y, L2 = dx * dx + dy * dy;
    const t = L2 > 0 ? clamp(((point.x - o.a.x) * dx + (point.y - o.a.y) * dy) / L2, 0, 1) : 0;
    const d = Math.hypot(point.x - (o.a.x + dx * t), point.y - (o.a.y + dy * t));
    if (d <= bd) { bd = d; best = o; }
  }
  return best;
}

/** The hall with a new door or gate added, auto-named, or unchanged if it would overlap another opening. */
export function addOpening(hall: Hall, o: Opening): Hall {
  if (openingClash(hall, o)) return hall;
  const kind = o.kind === 'gate' ? 'gate' : 'door';
  const name = o.name || nextName(hall.openings.map(x => x.name), OPENING_SPEC[kind].label);
  return { ...hall, openings: [...hall.openings, { ...o, id: o.id || newId('o'), name }] };
}

export function removeOpening(hall: Hall, id: string): Hall {
  return { ...hall, openings: hall.openings.filter(o => o.id !== id) };
}

/** Snapped room rectangle between two floor points, clipped to the hall. Null when smaller than 1 x 1 m. */
export function roomRect(hall: Pick<Hall, 'width' | 'depth'>, a: Vec2, b: Vec2): { x0: number; y0: number; x1: number; y1: number } | null {
  const sn = (v: number, hi: number) => clamp(Math.round(v / HALL_SNAP) * HALL_SNAP, 0, hi);
  const x0 = sn(Math.min(a.x, b.x), hall.width), x1 = sn(Math.max(a.x, b.x), hall.width);
  const y0 = sn(Math.min(a.y, b.y), hall.depth), y1 = sn(Math.max(a.y, b.y), hall.depth);
  return x1 - x0 >= ROOM_MIN && y1 - y0 >= ROOM_MIN ? { x0: r3(x0), y0: r3(y0), x1: r3(x1), y1: r3(y1) } : null;
}

/** A new room zone for the rectangle between two floor points, auto-named with a soft colour. */
export function roomZone(p: Pick<Project, 'hall' | 'zones'>, a: Vec2, b: Vec2): Zone | null {
  const r = roomRect(p.hall, a, b);
  if (!r) return null;
  const rooms = p.zones.filter(z => z.kind === 'room').length;
  return {
    id: newId('z'), kind: 'room',
    name: nextName(p.zones.map(z => z.name), 'Room'),
    polygon: rect(r.x0, r.y0, r.x1, r.y1),
    color: ROOM_COLORS[rooms % ROOM_COLORS.length],
  };
}
