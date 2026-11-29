import type { AssetDef, Category, Clearance, Hall, Item, Project, Vec2, Zone } from '../../core/types';
import { bounds, footprint, pointInPoly, polygonArea, polysOverlap, rect, toPlan } from '../../core/geometry';
import { clearanceZone, clipConvex, defaultClearance, findConflicts } from '../../analysis/checks';
import { decksOf, suggestSpots, type Pattern } from '../ontology';
import { layoutScore } from '../../analysis/score';

// Several items in one go: candidate spots laid out as a row, column, grid, ring or packed area, accepted greedily
// when each one is clear of walls, doorways, corridors, keep-out areas, other footprints and access zones.
// Pure: returns the new items; the caller applies them as one undo step.

export type Arrange = 'auto' | 'row' | 'column' | 'grid' | 'wall' | 'around' | 'fill';
export type Side = 'north' | 'south' | 'east' | 'west' | 'northeast' | 'northwest' | 'southeast' | 'southwest' | 'centre';

export type Anchor =
  | { kind: 'item'; item: Item }
  | { kind: 'zone'; zone: Zone }
  | { kind: 'point'; at: Vec2 };

export interface ArrangeSpec {
  asset: AssetDef;
  count: number;
  arrange?: Arrange;
  anchor?: Anchor;
  side?: Side;
  /** Degrees; when unset each arrangement picks one (facing into the hall, matching the neighbour). */
  rotation?: number;
  /** Gap between the new items, metres. */
  spacing?: number;
  /** Stay inside the anchor zone ("in storage") rather than near it. */
  within?: boolean;
  /** Along a wall: a second row in front of the first, past its access, when the wall line is full. */
  deep?: boolean;
}

export interface ArrangeResult {
  items: Item[];
  /** How the items ended up, for the reasoning line ("row east of M4"). */
  how: string;
  /** Why fewer than asked were placed. */
  short?: string;
  /** Layout score with the new items, and before them. */
  score?: number;
  scoreBefore?: number;
}

export const MAX_COUNT = 24;

interface Box { x0: number; y0: number; x1: number; y1: number }
interface Block { poly: Vec2[]; bb: Box }
interface World {
  W: number; D: number;
  hard: Block[];
  rooms: (Block & { id: string })[];
  feet: Block[];
  access: Block[];
  allowRoom?: string;
}
interface Cand { x: number; y: number; rot: number }

const OVERHEAD = 2.1;
const OPENING_DEPTH: Record<string, number> = { door: 1.2, emergency: 1.5, gate: 2.2 };
const STEP = 0.25;
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const block = (poly: Vec2[]): Block => ({ poly, bb: bounds(poly) });
const touch = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
const centroid = (pts: Vec2[]): Vec2 => ({ x: pts.reduce((s, p) => s + p.x, 0) / pts.length, y: pts.reduce((s, p) => s + p.y, 0) / pts.length });
const norm360 = (d: number) => ((Math.round(d) % 360) + 360) % 360;

function wallRect(a: Vec2, b: Vec2, t: number): Vec2[] {
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const nx = (-(b.y - a.y) / len) * (t / 2), ny = ((b.x - a.x) / len) * (t / 2);
  return [{ x: a.x + nx, y: a.y + ny }, { x: b.x + nx, y: b.y + ny }, { x: b.x - nx, y: b.y - ny }, { x: a.x - nx, y: a.y - ny }];
}

/** Clipped area: zones may be concave, footprints are convex. */
const intrudes = (zone: Vec2[], fp: Vec2[]) => { const c = clipConvex(zone, fp); return c.length >= 3 && polygonArea(c) > 1e-3; };

function world(p: Project): World {
  const { width: W, depth: D } = p.hall;
  const hard: Block[] = [];
  for (const w of p.hall.walls) {
    const onEdge = (v: number, edge: number) => Math.abs(v - edge) < 0.05;
    const perimeter = (onEdge(w.a.x, 0) && onEdge(w.b.x, 0)) || (onEdge(w.a.x, W) && onEdge(w.b.x, W)) || (onEdge(w.a.y, 0) && onEdge(w.b.y, 0)) || (onEdge(w.a.y, D) && onEdge(w.b.y, D));
    if (!perimeter) hard.push(block(wallRect(w.a, w.b, Math.max(0.2, w.thickness))));
  }
  for (const o of p.hall.openings) hard.push(block(wallRect(o.a, o.b, (OPENING_DEPTH[o.kind] ?? 1.2) * 2)));
  for (const z of p.zones) if (z.kind === 'corridor' || z.kind === 'keepout' || z.hard) hard.push(block(z.polygon));
  const rooms = p.zones.filter(z => z.kind === 'room').map(z => ({ ...block(z.polygon), id: z.id }));
  const floor = p.items.filter(i => i.elevation < OVERHEAD);
  return {
    W, D, hard, rooms,
    feet: floor.map(i => block(footprint(i))),
    access: floor.map(i => block(clearanceZone(i, p.library))),
  };
}

const PREFIX: Record<Category, string> = { machine: 'M', bench: 'A', jig: 'J', robot: 'R', storage: 'H', cabinet: 'V', transport: 'P', utility: 'U', safety: 'K', generic: 'G', product: 'F' };

function labeller(p: Pick<Project, 'items'>, cat: Category) {
  const pre = PREFIX[cat] ?? 'G';
  const re = new RegExp(`^${pre}(\\d+)$`);
  let n = 0;
  for (const i of p.items) { const m = re.exec(i.label); if (m) n = Math.max(n, +m[1]); }
  return () => `${pre}${++n}`;
}

function protoItem(asset: AssetDef): Item {
  return {
    id: '', assetId: asset.id, label: '', name: asset.name, position: { x: 0, y: 0 }, rotation: 0, elevation: 0,
    size: { ...asset.size }, color: asset.color, props: {}, provenance: { ...asset.provenance },
  };
}

interface Placed { fp: Block; acc: Block; spaced: Block; c: Cand }

/**
 * Greedy: walk the ordered candidates, keep each spot that is clear of the world, of everyone's access zone and of the
 * items kept so far. `strict` also keeps the new item's own access clear (otherwise it may come out Tight itself).
 */
function greedy(wd: World, proto: Item, lib: AssetDef[], cands: Cand[], n: number, gap: number, strict: boolean): Placed[] {
  const out: Placed[] = [];
  const m = 0.02;
  for (const c of cands) {
    if (out.length >= n) break;
    const it = { ...proto, position: { x: c.x, y: c.y }, rotation: c.rot };
    const fpPoly = footprint(it);
    const fp = block(fpPoly);
    if (fp.bb.x0 < m || fp.bb.y0 < m || fp.bb.x1 > wd.W - m || fp.bb.y1 > wd.D - m) continue;
    let ok = true;
    for (const h of wd.hard) if (touch(fp.bb, h.bb) && intrudes(h.poly, fpPoly)) { ok = false; break; }
    if (!ok) continue;
    for (const r of wd.rooms) if (r.id !== wd.allowRoom && touch(fp.bb, r.bb) && intrudes(r.poly, fpPoly)) { ok = false; break; }
    if (!ok) continue;
    for (const f of wd.feet) if (touch(fp.bb, f.bb) && polysOverlap(fpPoly, f.poly)) { ok = false; break; }
    if (!ok) continue;
    const acc = block(clearanceZone(it, lib));
    for (const a of wd.access) if (touch(fp.bb, a.bb) && polysOverlap(fpPoly, a.poly)) { ok = false; break; }
    if (!ok) continue;
    if (strict) {
      for (const f of wd.feet) if (touch(acc.bb, f.bb) && polysOverlap(acc.poly, f.poly)) { ok = false; break; }
      if (!ok) continue;
      // The new item's access must stay inside the hall too (benches against a wall face away from it).
      if (acc.bb.x0 < -1e-3 || acc.bb.y0 < -1e-3 || acc.bb.x1 > wd.W + 1e-3 || acc.bb.y1 > wd.D + 1e-3) continue;
    }
    const spaced = block(footprint(it, gap / 2));
    for (const q of out) {
      if (touch(spaced.bb, q.spaced.bb) && polysOverlap(spaced.poly, q.spaced.poly)) { ok = false; break; }
      if ((touch(fp.bb, q.acc.bb) && polysOverlap(fpPoly, q.acc.poly)) || (touch(acc.bb, q.fp.bb) && polysOverlap(acc.poly, q.fp.poly))) { ok = false; break; }
    }
    if (!ok) continue;
    out.push({ fp, acc, spaced, c });
  }
  return out;
}

/** Footprint extent along x and y for an item turned by `rot`. */
function extent(proto: Item, rot: number) {
  const b = bounds(footprint({ ...proto, position: { x: 0, y: 0 }, rotation: rot }));
  return { w: b.x1 - b.x0, d: b.y1 - b.y0 };
}

function range(a: number, b: number, step: number): number[] {
  const out: number[] = [];
  for (let v = a; v <= b + 1e-9; v += step) out.push(r3(v));
  return out;
}

/** Faces into the hall from a wall: front (local +y) points away from it. */
const FACE_IN: Record<'north' | 'south' | 'east' | 'west', number> = { north: 0, south: 180, west: 90, east: 270 };

function anchorBox(a: Anchor | undefined, wd: World): Box & { c: Vec2 } {
  if (!a) return { x0: wd.W / 2, y0: wd.D / 2, x1: wd.W / 2, y1: wd.D / 2, c: { x: wd.W / 2, y: wd.D / 2 } };
  if (a.kind === 'point') return { x0: a.at.x, y0: a.at.y, x1: a.at.x, y1: a.at.y, c: { ...a.at } };
  const poly = a.kind === 'item' ? footprint(a.item) : a.zone.polygon;
  const b = bounds(poly);
  return { ...b, c: a.kind === 'item' ? { ...a.item.position } : centroid(poly) };
}

/** Region for a hall side or corner: about 40% of the hall towards it. */
function sideRegion(side: Side, wd: Pick<World, 'W' | 'D'>): Vec2[] {
  const fx = 0.45, fy = 0.45;
  const x0 = side.includes('east') ? wd.W * (1 - fx) : side.includes('west') ? 0 : wd.W * 0.25;
  const x1 = side.includes('east') ? wd.W : side.includes('west') ? wd.W * fx : wd.W * 0.75;
  const y0 = side.includes('south') ? wd.D * (1 - fy) : side.includes('north') ? 0 : wd.D * 0.25;
  const y1 = side.includes('south') ? wd.D : side.includes('north') ? wd.D * fy : wd.D * 0.75;
  if (side === 'north' || side === 'south') return rect(0, y0, wd.W, y1);
  if (side === 'east' || side === 'west') return rect(x0, 0, x1, wd.D);
  return rect(x0, y0, x1, y1);
}

function sideCorner(side: Side, wd: Pick<World, 'W' | 'D'>): Vec2 {
  return { x: side.includes('east') ? wd.W : side.includes('west') ? 0 : wd.W / 2, y: side.includes('south') ? wd.D : side.includes('north') ? 0 : wd.D / 2 };
}

/** The part of a hall towards a side or corner, and the point at that side's middle or that corner. */
export function hallSide(side: Side, hall: Pick<Hall, 'width' | 'depth'>): { region: Vec2[]; corner: Vec2 } {
  const wd = { W: hall.width, D: hall.depth };
  return { region: sideRegion(side, wd), corner: sideCorner(side, wd) };
}

const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);

interface Variant { cands: Cand[]; how: string; bias: number }

/** Along a wall, facing in: rows at growing distance from the wall, spots ordered outwards from the middle (or the anchor). */
function wallVariants(proto: Item, wd: World, side: 'north' | 'south' | 'east' | 'west', rot: number, focus?: Vec2, deep = false): Variant[] {
  const e = extent(proto, rot);
  const horizontal = side === 'north' || side === 'south';
  const second = secondRow(proto, rot, horizontal);
  const along = horizontal ? range(e.w / 2, wd.W - e.w / 2, STEP) : range(e.d / 2, wd.D - e.d / 2, STEP);
  const mid = focus ? (horizontal ? focus.x : focus.y) : (horizontal ? wd.W : wd.D) / 2;
  along.sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid));
  const line = (off: number): Cand[] => along.map(v => {
    if (side === 'north') return { x: v, y: off + e.d / 2, rot };
    if (side === 'south') return { x: v, y: wd.D - off - e.d / 2, rot };
    if (side === 'west') return { x: off + e.w / 2, y: v, rot };
    return { x: wd.W - off - e.w / 2, y: v, rot };
  });
  const out: Variant[] = [];
  for (let off = 0.1; off <= WALL_REACH + 0.01; off += 0.25) {
    // A second row stands the same distance further out, past the first row's access.
    out.push({ cands: deep ? [...line(off), ...line(off - 0.1 + second)] : line(off), how: `along the ${side} wall`, bias: off * 3 });
  }
  return out;
}

/** Distance from the wall to the back of a second row: the first row with its access kept clear. */
function secondRow(proto: Item, rot: number, horizontal: boolean): number {
  const acc = bounds(clearanceZone({ ...proto, position: { x: 0, y: 0 }, rotation: rot }));
  return r3((horizontal ? acc.y1 - acc.y0 : acc.x1 - acc.x0) + 0.1);
}

/** A line through or beside the anchor, growing away from it on one side or both. */
function lineVariants(proto: Item, wd: World, box: Box & { c: Vec2 }, axis: 'x' | 'y', rot: number, gap: number): Variant[] {
  const e = extent(proto, rot);
  const out: Variant[] = [];
  const offsets = axis === 'x'
    ? [box.c.y, box.y1 + e.d / 2 + gap + 0.6, box.y0 - e.d / 2 - gap - 0.6, box.y1 + e.d / 2 + 2, box.y0 - e.d / 2 - 2]
    : [box.c.x, box.x1 + e.w / 2 + gap + 0.6, box.x0 - e.w / 2 - gap - 0.6, box.x1 + e.w / 2 + 2, box.x0 - e.w / 2 - 2];
  const len = axis === 'x' ? wd.W : wd.D;
  const half = axis === 'x' ? e.w / 2 : e.d / 2;
  const cc = axis === 'x' ? box.c.x : box.c.y;
  const lo = axis === 'x' ? box.x0 : box.y0, hi = axis === 'x' ? box.x1 : box.y1;
  const spots = range(half, len - half, STEP);
  offsets.forEach((o, k) => {
    const mk = (v: number): Cand => (axis === 'x' ? { x: v, y: r3(o), rot } : { x: r3(o), y: v, rot });
    const name = axis === 'x' ? (k === 0 ? 'in line' : k % 2 ? 'south' : 'north') : (k === 0 ? 'in line' : k % 2 ? 'east' : 'west');
    const pos = spots.filter(v => v >= (k === 0 ? hi : lo)).sort((a, b) => a - b);
    const neg = spots.filter(v => v <= (k === 0 ? lo : hi)).sort((a, b) => b - a);
    const both = [...spots].sort((a, b) => Math.abs(a - cc) - Math.abs(b - cc));
    const bias = k === 0 ? 0 : k <= 2 ? 1 : 3;
    out.push({ cands: pos.map(mk), how: `${axis === 'x' ? 'row' : 'column'} ${k === 0 ? (axis === 'x' ? 'east' : 'south') : name}`, bias });
    out.push({ cands: neg.map(mk), how: `${axis === 'x' ? 'row' : 'column'} ${k === 0 ? (axis === 'x' ? 'west' : 'north') : name}`, bias });
    out.push({ cands: both.map(mk), how: `${axis === 'x' ? 'row' : 'column'} ${name}`, bias: bias + 0.5 });
  });
  return out;
}

/** A lattice with one pitch: cells inside `region`, ordered by distance from `from`. Several lattice offsets. */
function latticeVariants(proto: Item, wd: World, region: Vec2[] | null, from: Vec2, rot: number, gap: number, cols?: number): Variant[] {
  const e = extent(proto, rot);
  const acc = bounds(clearanceZone({ ...proto, position: { x: 0, y: 0 }, rotation: rot }));
  const px = e.w + Math.max(gap, 0.2);
  const py = Math.max(e.d + Math.max(gap, 0.2), acc.y1 - acc.y0 + 0.1);
  const rb = region ? bounds(region) : { x0: 0, y0: 0, x1: wd.W, y1: wd.D };
  const out: Variant[] = [];
  for (const [ox, oy] of [[0, 0], [0.5, 0], [0, 0.5], [0.5, 0.5]]) {
    const cands: Cand[] = [];
    for (let y = rb.y0 + e.d / 2 + oy * py * 0.5; y <= rb.y1 - e.d / 2 + 1e-9; y += py) {
      for (let x = rb.x0 + e.w / 2 + ox * px * 0.5; x <= rb.x1 - e.w / 2 + 1e-9; x += px) {
        if (region && !pointInPoly({ x, y }, region)) continue;
        cands.push({ x: r3(x), y: r3(y), rot });
      }
    }
    cands.sort((a, b) => dist(a, from) - dist(b, from));
    out.push({ cands, how: cols ? 'grid' : 'packed', bias: 0 });
  }
  return out;
}

/** Compact grid of about sqrt(n) columns, the block nearest the anchor that fits whole. */
function gridVariants(proto: Item, wd: World, from: Vec2, n: number, rot: number, gap: number): Variant[] {
  const e = extent(proto, rot);
  const acc = bounds(clearanceZone({ ...proto, position: { x: 0, y: 0 }, rotation: rot }));
  const cols = Math.ceil(Math.sqrt(n)), rows = Math.ceil(n / cols);
  const px = e.w + Math.max(gap, 0.3);
  const py = Math.max(e.d + Math.max(gap, 0.3), acc.y1 - acc.y0 + 0.1);
  const bw = (cols - 1) * px, bh = (rows - 1) * py;
  const origins: Vec2[] = [];
  for (let x = e.w / 2; x + bw <= wd.W - e.w / 2 + 1e-9; x += 0.5) for (let y = e.d / 2; y + bh <= wd.D - e.d / 2 + 1e-9; y += 0.5) origins.push({ x, y });
  origins.sort((a, b) => dist({ x: a.x + bw / 2, y: a.y + bh / 2 }, from) - dist({ x: b.x + bw / 2, y: b.y + bh / 2 }, from));
  return origins.slice(0, 400).map(o => {
    const cands: Cand[] = [];
    for (let k = 0; k < cols * rows; k++) cands.push({ x: r3(o.x + (k % cols) * px), y: r3(o.y + Math.floor(k / cols) * py), rot });
    return { cands, how: 'grid', bias: dist({ x: o.x + bw / 2, y: o.y + bh / 2 }, from) * 0.1 };
  });
}

/** Ring around the anchor, each item turned to face it. */
function ringVariants(proto: Item, box: Box & { c: Vec2 }, n: number): Variant[] {
  const out: Variant[] = [];
  const base = Math.hypot(box.x1 - box.x0, box.y1 - box.y0) / 2 + Math.max(proto.size.w, proto.size.d) / 2 + 0.6;
  for (let r = base; r <= base + 5; r += 0.5) {
    for (const phase of [0, 180 / n, 90 / n]) {
      const cands: Cand[] = [];
      for (let k = 0; k < n; k++) {
        const th = ((phase + (360 * k) / n) * Math.PI) / 180;
        const x = box.c.x + r * Math.cos(th), y = box.c.y + r * Math.sin(th);
        const rot = norm360((Math.atan2(-Math.cos(th), -Math.sin(th)) * 180) / Math.PI);
        cands.push({ x: r3(x), y: r3(y), rot });
      }
      out.push({ cands, how: 'ring', bias: r - base });
    }
  }
  return out;
}

function nearestWall(c: Vec2, wd: World): 'north' | 'south' | 'east' | 'west' {
  const d = { north: c.y, south: wd.D - c.y, west: c.x, east: wd.W - c.x };
  return (Object.keys(d) as (keyof typeof d)[]).sort((a, b) => d[a] - d[b])[0];
}

/** Lay out `count` copies of an asset. Never throws; returns as many as fit (possibly none) and why. */
export function arrangeItems(p: Project, spec: ArrangeSpec): ArrangeResult {
  const n = Math.max(1, Math.min(MAX_COUNT, Math.round(spec.count || 1)));
  const wd = world(p);
  const proto = protoItem(spec.asset);
  const lib = p.library;
  const gap = Math.max(0, Math.min(5, spec.spacing ?? 0.3));
  const a = spec.anchor;
  const within = a?.kind === 'zone' && (spec.within || spec.arrange === 'fill');
  if (within && a?.kind === 'zone' && a.zone.kind === 'room') wd.allowRoom = a.zone.id;
  const box = anchorBox(a, wd);
  const neighbourRot = a?.kind === 'item' ? norm360(Math.round(a.item.rotation / 90) * 90) : 0;
  let mode: Arrange = spec.arrange ?? 'auto';
  const side = spec.side;
  const wallSide = side === 'north' || side === 'south' || side === 'east' || side === 'west' ? side : undefined;
  if (mode === 'auto') {
    if (wallSide && !a) mode = 'wall';
    else if (side && side !== 'centre' && !a) mode = 'fill';
    else if (within) mode = 'fill';
    else if (a) mode = n >= 6 ? 'grid' : 'row';
    else mode = n >= 6 ? 'grid' : 'row';
  }

  const resolvedWall = wallSide ?? (a ? nearestWall(box.c, wd) : 'north');
  const defRot = spec.rotation !== undefined ? norm360(spec.rotation) : mode === 'wall' ? FACE_IN[resolvedWall] : mode === 'fill' ? 0 : neighbourRot;
  const variants = (rot: number): Variant[] => {
    switch (mode) {
      case 'wall': return wallVariants(proto, wd, resolvedWall, rot, a ? box.c : undefined, spec.deep);
      case 'row': case 'column': {
        if (!a && side && side !== 'centre') {
          // "A row in the north-east corner": a line through the middle of that region.
          const reg = bounds(sideRegion(side, wd));
          const c = { x: (reg.x0 + reg.x1) / 2, y: (reg.y0 + reg.y1) / 2 };
          return lineVariants(proto, wd, { x0: c.x, y0: c.y, x1: c.x, y1: c.y, c }, mode === 'row' ? 'x' : 'y', rot, gap);
        }
        return lineVariants(proto, wd, box, mode === 'row' ? 'x' : 'y', rot, gap);
      }
      case 'grid': return gridVariants(proto, wd, !a && side ? sideCorner(side, wd) : box.c, n, rot, gap);
      case 'around': return ringVariants(proto, a ? box : anchorBox(undefined, wd), n);
      case 'fill': {
        const region = a?.kind === 'zone' ? a.zone.polygon : side ? sideRegion(side, wd) : null;
        const from = a?.kind === 'zone' ? box.c : side ? sideCorner(side, wd) : box.c;
        return latticeVariants(proto, wd, region, from, rot, gap);
      }
      default: return [];
    }
  };

  let best: { placed: Placed[]; how: string; score: number } | null = null;
  const whole = () => !!best && best.placed.length === n;
  const consider = (vs: Variant[], strict: boolean) => {
    for (const v of vs) {
      const placed = greedy(wd, proto, lib, v.cands, n, gap, strict);
      if (!placed.length) continue;
      // Whole sets first, then the least spread and nearest to the anchor.
      const spread = placed.reduce((s, q) => s + dist({ x: q.c.x, y: q.c.y }, box.c), 0) / placed.length;
      const score = placed.length * 1000 - v.bias * 10 - (a || mode === 'grid' ? spread : 0) - (strict ? 0 : 50);
      if (!best || score > best.score) best = { placed, how: v.how, score };
      // Grid and wall variants come in order of preference: the first whole fit wins.
      if (placed.length === n && (mode === 'grid' || mode === 'wall')) return;
    }
  };
  // Every spot is checked by the views' own conflict checker. A spot may add no error and never stand in anyone's
  // access zone, so nothing already there turns Tight or Blocked. Spots that leave the new item's own access clear
  // come first; only when those run out may the new item itself come out Tight. Spots are taken in rank order and
  // blocked ones skipped, so a set comes up short only when the room runs out.
  const before = new Set(findConflicts(p).map(c => c.id));
  const accept = (poses: Cand[]): Item[] => {
    const label = labeller(p, spec.asset.category);
    const items: Item[] = [];
    const left = poses.map(c => ({ c, used: false }));
    for (const strict of [true, false]) {
      for (const pose of left) {
        if (items.length >= n) return items;
        if (pose.used) continue;
        const { c } = pose;
        const it: Item = { ...proto, id: `it_${Math.random().toString(36).slice(2, 9)}`, label: label(), position: { x: r3(c.x), y: r3(c.y) }, rotation: norm360(c.rot) };
        const clash = findConflicts({ ...p, items: [...p.items, ...items, it] }).some(x => x.ids.includes(it.id) && !before.has(x.id)
          && (x.severity === 'error' || (x.kind === 'clearance' && (strict || x.ids[1] === it.id))));
        if (!clash) { items.push(it); pose.used = true; }
      }
    }
    return items;
  };
  // The scene ontology's ranked spots come first (it knows what each kind is for: racks near loading, benches back to
  // a wall, machines in line); this layout's own search runs only when they fall short (or for rings, columns and
  // packed areas, which the ontology does not lay out). The most items, then the best layout score, wins.
  const keep = where(spec, mode, resolvedWall, wd, box);
  const sets = ontologyPoses(p, spec, n, mode, resolvedWall, wd).map(set => ({ items: accept(set.poses.filter(keep)), how: set.how }));
  if (!sets.some(set => set.items.length === n)) {
    const rots = spec.rotation !== undefined || mode === 'around' || mode === 'wall' ? [defRot] : [defRot, norm360(defRot + 90)];
    for (const strict of [true, false]) {
      for (const r of rots) { consider(variants(r), strict); if (whole()) break; }
      if (whole()) break;
    }
    // Region modes may fall back to near the zone when nothing fits inside it.
    if (!whole() && mode === 'fill' && a?.kind === 'zone') {
      mode = 'row';
      for (const strict of [true, false]) consider(variants(neighbourRot), strict);
    }
    const chosen = best as { placed: Placed[]; how: string; score: number } | null;
    if (chosen) sets.push({ items: accept(chosen.placed.map(q => q.c).filter(keep)), how: chosen.how });
  }
  const scoreBefore = layoutScore(p).score;
  let pick: { items: Item[]; how: string; score: number } | null = null;
  for (const set of sets) {
    if (!set.items.length) continue;
    const score = layoutScore({ ...p, items: [...p.items, ...set.items] }).score;
    if (!pick || set.items.length > pick.items.length || (set.items.length === pick.items.length && score > pick.score)) pick = { ...set, score };
  }
  const won = pick as { items: Item[]; how: string; score: number } | null;
  if (!won) return { items: [], how: mode, short: 'No free floor for it here.' };
  // Labels in placement order, after the filter.
  const relabel = labeller(p, spec.asset.category);
  const items = won.items.map(i => ({ ...i, label: relabel() }));
  const short = items.length < n ? `Room for ${items.length} of ${n}.` : undefined;
  // The wall line is full: a second row in front of it, past the first row's access, before saying so.
  if (items.length < n && mode === 'wall' && !spec.deep) {
    const two = arrangeItems(p, { ...spec, deep: true });
    if (two.items.length > items.length) return { ...two, how: `${two.how}, two rows` };
  }
  return { items, how: won.how, short, score: won.score, scoreBefore };
}

/** Back of a wall row: at most this far from the wall, metres. */
const WALL_REACH = 1;

/** Spots must honour what was asked: against the named wall and facing in, in the named corner, or near the anchor. */
function where(spec: ArrangeSpec, mode: Arrange, wall: 'north' | 'south' | 'east' | 'west', wd: World, box: Box & { c: Vec2 }): (c: Cand) => boolean {
  if (mode === 'wall') {
    const face = spec.rotation !== undefined ? norm360(spec.rotation) : FACE_IN[wall];
    const e = extent(protoItem(spec.asset), face);
    const horizontal = wall === 'north' || wall === 'south';
    const reach = (horizontal ? e.d : e.w) / 2 + WALL_REACH + (spec.deep ? secondRow(protoItem(spec.asset), face, horizontal) : 0);
    return c => norm360(c.rot) === face
      && (wall === 'north' ? c.y <= reach : wall === 'south' ? c.y >= wd.D - reach : wall === 'west' ? c.x <= reach : c.x >= wd.W - reach);
  }
  if (!spec.anchor && spec.side && spec.side !== 'centre') {
    const b = bounds(sideRegion(spec.side, wd));
    return c => c.x >= b.x0 - 1 && c.x <= b.x1 + 1 && c.y >= b.y0 - 1 && c.y <= b.y1 + 1;
  }
  if (spec.anchor?.kind === 'zone' && (spec.within || mode === 'fill')) return c => pointInPoly({ x: c.x, y: c.y }, spec.anchor!.kind === 'zone' ? (spec.anchor as { zone: Zone }).zone.polygon : []);
  if (spec.anchor) {
    const r = Math.max(14, Math.hypot(box.x1 - box.x0, box.y1 - box.y0) / 2 + 10);
    return c => dist({ x: c.x, y: c.y }, box.c) <= r;
  }
  return () => true;
}

const PATTERN: Partial<Record<Arrange, Pattern>> = { auto: 'auto', row: 'row', grid: 'grid', wall: 'wall' };

/** The ontology's ranked spots for patterns it knows; none for rings, columns and packed areas, or when it finds nothing. */
function ontologyPoses(p: Project, spec: ArrangeSpec, n: number, mode: Arrange, wall: 'north' | 'south' | 'east' | 'west', wd: World): { poses: Cand[]; how: string }[] {
  const pattern = PATTERN[spec.arrange ?? 'auto'] ?? (mode === 'wall' ? 'wall' : undefined);
  if (!pattern) return [];
  const a = spec.anchor;
  let near: string | Vec2 | undefined;
  let zone: string | undefined;
  if (a?.kind === 'item') near = a.item.label || a.item.name;
  else if (a?.kind === 'zone') { if (mode === 'fill' || spec.within) zone = a.zone.id; else near = a.zone.name; }
  else if (a?.kind === 'point') near = a.at;
  else if (mode === 'wall') near = wall === 'north' ? { x: wd.W / 2, y: 0.5 } : wall === 'south' ? { x: wd.W / 2, y: wd.D - 0.5 } : wall === 'west' ? { x: 0.5, y: wd.D / 2 } : { x: wd.W - 0.5, y: wd.D / 2 };
  else if (spec.side) near = sideCorner(spec.side, wd);
  try {
    return suggestSpots(p, spec.asset, n, { near, zone, pattern: mode === 'wall' ? 'wall' : pattern, rotation: spec.rotation, gap: spec.spacing, limit: 2 })
      .filter(s => s.poses.length)
      .map(s => ({ poses: s.poses.map(q => ({ x: q.x, y: q.y, rot: q.rotation })), how: s.why || s.pattern }));
  } catch {
    return [];
  }
}

// ================================================================ bulk packing

// Hundreds or thousands of copies in one go: rows over a hall, a zone or a part of it, on one deck or several, each
// spot checked against walls, doorways, hard zones, rooms and the footprints and access zones of what already stands
// on that deck. A coarse grid finds the neighbours, so the work grows with the spots, not with their square.

export type Pack = 'fill' | 'grid' | 'row' | 'column' | 'wall' | 'around';
/** A building's content: the open one (the project itself) or another building's doc with the library. */
export type Floor = Pick<Project, 'hall' | 'zones' | 'items' | 'library'>;

export interface PackSpec {
  asset: AssetDef;
  /** How many; Infinity counts every free spot. */
  count: number;
  pattern?: Pack;
  /** Stay inside this outline (a zone or a part of the hall). */
  region?: Vec2[];
  /** A room the copies may stand in; other rooms stay clear. */
  room?: string;
  /** Decks to use, filled in this order; default every deck from the ground up. */
  decks?: number[];
  rotation?: number;
  /** Gap between copies, metres. */
  spacing?: number;
  /** Lines for the row and column patterns. */
  rows?: number;
  /** Wall for the wall pattern. */
  side?: 'north' | 'south' | 'east' | 'west';
  /** Rows grow from here; rings go around it. */
  from?: Vec2;
  /** Radius kept clear around `from` by rings. */
  inner?: number;
  /** Ready-made spots that carry their own access (parking bays), used instead of a pattern: only footprints and kept-clear zones are checked. */
  spots?: { x: number; y: number; rot: number }[];
}

export interface DeckFill { deck: number; placed: number; room: number }

export interface PackResult {
  items: Item[];
  /** Per deck used, in fill order: copies placed, and the free spots it had. */
  decks: DeckFill[];
  how: string;
  /** Why fewer than asked were placed. */
  short?: string;
}

const EDGE_GAP = 0.15;
const CELL = 4;

interface Ob { bb: Box; poly: Vec2[]; seen: number }

/** Outlines bucketed on a coarse grid over the hall, for neighbour queries. */
function spatial(W: number, D: number) {
  const nx = Math.max(1, Math.ceil(W / CELL)), ny = Math.max(1, Math.ceil(D / CELL));
  const cells: Ob[][] = Array.from({ length: nx * ny }, () => []);
  const ix = (v: number, n: number) => Math.max(0, Math.min(n - 1, Math.floor(v / CELL)));
  let stamp = 0;
  return {
    add(poly: Vec2[]) {
      const o: Ob = { bb: bounds(poly), poly, seen: 0 };
      for (let j = ix(o.bb.y0, ny); j <= ix(o.bb.y1, ny); j++) for (let i = ix(o.bb.x0, nx); i <= ix(o.bb.x1, nx); i++) cells[j * nx + i].push(o);
    },
    /** Whether an outline near `bb` passes `test`. */
    any(bb: Box, test: (o: Ob) => boolean): boolean {
      stamp++;
      for (let j = ix(bb.y0, ny); j <= ix(bb.y1, ny); j++) {
        for (let i = ix(bb.x0, nx); i <= ix(bb.x1, nx); i++) {
          for (const o of cells[j * nx + i]) {
            if (o.seen === stamp) continue;
            o.seen = stamp;
            if (touch(bb, o.bb) && test(o)) return true;
          }
        }
      }
      return false;
    },
  };
}

/** Access kept around each copy: the analysis' own zone, widened to the catalogue's where that asks for more. */
function packClearance(proto: Item, asset: AssetDef, lib: AssetDef[]): Clearance {
  const a = defaultClearance(proto, lib), b = asset.clearance;
  return { front: Math.max(a.front, b?.front ?? 0), back: Math.max(a.back, b?.back ?? 0), left: Math.max(a.left, b?.left ?? 0), right: Math.max(a.right, b?.right ?? 0) };
}

function zoneWith(it: Pick<Item, 'position' | 'rotation' | 'size'>, c: Clearance): Vec2[] {
  const hw = it.size.w / 2, hd = it.size.d / 2;
  return [toPlan(it, -hw - c.left, -hd - c.back), toPlan(it, hw + c.right, -hd - c.back), toPlan(it, hw + c.right, hd + c.front), toPlan(it, -hw - c.left, hd + c.front)];
}

interface Spot { x: number; y: number; rot: number }

/** Candidate spots for a pattern, in the order they are taken. Rows along x face south and north, along y east and west. */
function spotsFor(spec: PackSpec, proto: Item, c: Clearance, gap: number, R: Box, axis: 'x' | 'y'): { spots: Spot[]; how: string } {
  const pattern = spec.pattern ?? 'fill';
  const fixed = spec.rotation !== undefined ? norm360(spec.rotation) : undefined;
  const { w, d } = proto.size;
  const along = axis === 'x';
  // A quarter turn lays the item's width along y. Half extents along a line and across it:
  const wAlongX = (fixed ?? (along ? 0 : 90)) % 180 === 0;
  const ex = (wAlongX ? w : d) / 2, ey = (wAlongX ? d : w) / 2;
  const ha = along ? ex : ey, hb = along ? ey : ex;
  const sideGap = Math.max(gap, c.left, c.right);
  const pa = 2 * ha + sideGap;
  const aisle = Math.max(gap, c.front), backGap = Math.max(gap, c.back), even = Math.max(gap, c.front, c.back);
  const a0 = along ? R.x0 : R.y0, a1 = along ? R.x1 : R.y1, b0 = along ? R.y0 : R.x0, b1 = along ? R.y1 : R.x1;
  const fwd = fixed ?? (along ? 0 : 90), rev = fixed ?? (along ? 180 : 270);
  const at = (a: number, b: number, rot: number): Spot => (along ? { x: r3(a), y: r3(b), rot } : { x: r3(b), y: r3(a), rot });
  const centreA = spec.from ? (along ? spec.from.x : spec.from.y) : (a0 + a1) / 2;
  /** Positions along one line, centred in the free length. */
  const line = () => {
    const len = a1 - a0 - 2 * EDGE_GAP;
    const n = Math.floor((len + sideGap) / pa + 1e-9);
    if (n <= 0) return [];
    const start = a0 + EDGE_GAP + (len - (n * pa - sideGap)) / 2 + ha;
    return Array.from({ length: n }, (_, k) => start + k * pa);
  };
  const lo = b0 + EDGE_GAP + hb, hi = b1 - EDGE_GAP - hb;

  if (pattern === 'around') {
    const from = spec.from ?? { x: (R.x0 + R.x1) / 2, y: (R.y0 + R.y1) / 2 };
    const reach = Math.hypot(w, d) / 2;
    const spots: Spot[] = [];
    for (let r = (spec.inner ?? 0) + reach + Math.max(gap, c.front); r <= Math.hypot(R.x1 - R.x0, R.y1 - R.y0); r += 2 * reach + even) {
      const n = Math.max(3, Math.floor((2 * Math.PI * r) / (Math.min(w, d) + sideGap)));
      for (let k = 0; k < n; k++) {
        const th = (2 * Math.PI * k) / n;
        const face = norm360((Math.atan2(-Math.cos(th), -Math.sin(th)) * 180) / Math.PI);
        spots.push({ x: r3(from.x + r * Math.cos(th)), y: r3(from.y + r * Math.sin(th)), rot: fixed ?? face });
      }
    }
    return { spots, how: 'ring' };
  }
  if (hi < lo - 1e-9 || !line().length) return { spots: [], how: pattern };

  if (pattern === 'wall') {
    // Lines from the wall outwards, every copy with its back to the wall.
    const wall = spec.side ?? 'north';
    const far = wall === 'south' || wall === 'east';
    const rot = fixed ?? { north: 0, south: 180, west: 90, east: 270 }[wall];
    const spots: Spot[] = [];
    for (let b = far ? hi : lo; far ? b >= lo - 1e-9 : b <= hi + 1e-9; b += (far ? -1 : 1) * (2 * hb + even)) {
      for (const a of line().sort((p, q) => Math.abs(p - centreA) - Math.abs(q - centreA))) spots.push(at(a, b, rot));
    }
    return { spots, how: `along the ${wall} wall` };
  }

  if (pattern === 'row' || pattern === 'column') {
    // Asked-for lines as one block centred on the start point and kept inside; otherwise a line through the start
    // point, then more alternately on either side. Asked-for lines share the copies evenly.
    const pitch = 2 * hb + even;
    const cb = Math.max(lo, Math.min(hi, spec.from ? (along ? spec.from.y : spec.from.x) : (b0 + b1) / 2));
    const offs: number[] = [];
    if (spec.rows) {
      const n = Math.max(1, Math.min(spec.rows, Math.floor((hi - lo) / pitch + 1e-9) + 1));
      const start = Math.max(lo, Math.min(hi - (n - 1) * pitch, cb - ((n - 1) * pitch) / 2));
      for (let k = 0; k < n; k++) offs.push(start + k * pitch);
    } else {
      for (let k = 0; ; k++) {
        const o = k === 0 ? 0 : (k % 2 ? 1 : -1) * Math.ceil(k / 2) * pitch;
        if (Math.abs(o) > hi - lo + pitch) break;
        if (cb + o >= lo - 1e-9 && cb + o <= hi + 1e-9) offs.push(cb + o);
      }
    }
    const pos = line().sort((p, q) => Math.abs(p - centreA) - Math.abs(q - centreA));
    const spots: Spot[] = [];
    if (spec.rows) pos.forEach(a => offs.forEach(b => spots.push(at(a, b, fwd))));
    else offs.forEach(b => pos.forEach(a => spots.push(at(a, b, fwd))));
    return { spots, how: `${offs.length > 1 && spec.rows ? `${Math.min(offs.length, spec.rows)} ` : ''}${pattern === 'row' ? 'row' : 'column'}${offs.length > 1 && spec.rows ? 's' : ''}` };
  }

  // Fill and grid: lines across the region. Fill turns every other line so pairs face a shared aisle and stand back to back.
  const flip = pattern === 'fill' && fixed === undefined;
  const lines: { b: number; rot: number }[] = [];
  for (let b = lo, k = 0; b <= hi + 1e-9; k++) {
    const facesNext = !flip || k % 2 === 0;
    lines.push({ b, rot: flip && k % 2 ? rev : fwd });
    b += 2 * hb + (!flip ? even : facesNext ? aisle : backGap);
  }
  const slack = hi - lines[lines.length - 1].b;
  const pos = line();
  const spots: Spot[] = [];
  for (const l of lines) for (const a of pos) spots.push(at(a, l.b + slack / 2, l.rot));
  if (spec.from) { const f = spec.from; spots.sort((p, q) => Math.hypot(p.x - f.x, p.y - f.y) - Math.hypot(q.x - f.x, q.y - f.y)); }
  return { spots, how: pattern === 'grid' ? 'grid' : 'packed rows' };
}

/** Copies of an asset over the decks of a hall. Pure and never throws; returns what fits and why the rest did not. */
export function packFloor(doc: Floor, spec: PackSpec): PackResult {
  const { hall } = doc;
  const W = hall.width, D = hall.depth;
  const decks = decksOf(hall);
  const order = (spec.decks?.length ? spec.decks : Array.from({ length: decks.count }, (_, k) => k)).filter(k => k >= 0 && k < decks.count);
  const want = spec.count === Infinity ? Infinity : Math.max(0, Math.floor(spec.count));
  const proto = protoItem(spec.asset);
  const c = packClearance(proto, spec.asset, doc.library);
  const gap = Math.max(0, Math.min(10, spec.spacing ?? Math.min(2, Math.max(0.3, 0.1 * Math.min(proto.size.w, proto.size.d)))));
  const rb = spec.region ? bounds(spec.region) : { x0: 0, y0: 0, x1: W, y1: D };
  const R = { x0: Math.max(0, rb.x0), y0: Math.max(0, rb.y0), x1: Math.min(W, rb.x1), y1: Math.min(D, rb.y1) };
  const pattern = spec.pattern ?? 'fill';
  const fixed = spec.rotation !== undefined ? norm360(spec.rotation) : undefined;
  const axes: ('x' | 'y')[] = pattern === 'wall' ? [spec.side === 'east' || spec.side === 'west' ? 'y' : 'x']
    : pattern === 'row' ? ['x'] : pattern === 'column' ? ['y']
    : pattern === 'around' || fixed !== undefined ? [fixed !== undefined && fixed % 180 !== 0 ? 'y' : 'x'] : ['x', 'y'];

  const perimeter = (a: Vec2, b: Vec2) => {
    const on = (v: number, e: number) => Math.abs(v - e) < 0.05;
    return (on(a.x, 0) && on(b.x, 0)) || (on(a.x, W) && on(b.x, W)) || (on(a.y, 0) && on(b.y, 0)) || (on(a.y, D) && on(b.y, D));
  };
  const zones = doc.zones.filter(z => z.kind === 'corridor' || z.kind === 'keepout' || z.hard || (z.kind === 'room' && z.id !== spec.room)).map(z => z.polygon);
  const doors = hall.openings.map(o => wallRect(o.a, o.b, (OPENING_DEPTH[o.kind] ?? 1.2) * 2));
  const deckItems = new Map<number, Item[]>();
  for (const it of doc.items) {
    const k = decks.of(it);
    if (it.elevation - decks.floor(k) >= OVERHEAD) continue;
    const list = deckItems.get(k);
    if (list) list.push(it); else deckItems.set(k, [it]);
  }
  const index = (k: number) => {
    const hard = spatial(W, D), feet = spatial(W, D), access = spatial(W, D);
    for (const wl of hall.walls) if (!perimeter(wl.a, wl.b) && wl.height > decks.floor(k) + 0.1) hard.add(wallRect(wl.a, wl.b, Math.max(0.2, wl.thickness)));
    zones.forEach(z => hard.add(z));
    if (k === 0) doors.forEach(o => hard.add(o));
    for (const it of deckItems.get(k) ?? []) { feet.add(footprint(it)); access.add(clearanceZone(it, doc.library)); }
    return { hard, feet, access };
  };
  const inset = (fp: Vec2[], it: Spot) => fp.map(v => ({ x: v.x + (it.x - v.x) * 0.01, y: v.y + (it.y - v.y) * 0.01 }));
  const fits = (s: Spot, ix: ReturnType<typeof index>): Vec2[][] | null => {
    const it = { position: { x: s.x, y: s.y }, rotation: s.rot, size: proto.size };
    const fp = footprint(it);
    const bb = bounds(fp);
    if (bb.x0 < 0.02 || bb.y0 < 0.02 || bb.x1 > W - 0.02 || bb.y1 > D - 0.02) return null;
    if (spec.region && !inset(fp, s).every(v => pointInPoly(v, spec.region!))) return null;
    if (ix.hard.any(bb, o => intrudes(o.poly, fp))) return null;
    if (ix.feet.any(bb, o => polysOverlap(fp, o.poly))) return null;
    if (spec.spots) return [fp, fp];
    const reach = toPlan(it, 0, proto.size.d / 2 + c.front);
    if (reach.x < -1e-3 || reach.y < -1e-3 || reach.x > W + 1e-3 || reach.y > D + 1e-3) return null;
    if (ix.access.any(bb, o => polysOverlap(fp, o.poly))) return null;
    const cl = zoneWith(it, c);
    if (ix.feet.any(bounds(cl), o => polysOverlap(cl, o.poly))) return null;
    return [fp, cl];
  };

  // The orientation that holds more on the first deck, then every deck in order.
  let best: { spots: Spot[]; how: string; n: number } | null = spec.spots ? { spots: spec.spots, how: 'in the bays', n: 0 } : null;
  for (const axis of spec.spots ? [] : axes) {
    const lay = spotsFor({ ...spec, pattern }, proto, c, gap, R, axis);
    const ix = index(order[0] ?? 0);
    let n = 0;
    for (const s of lay.spots) { const ok = fits(s, ix); if (ok) { n++; ix.feet.add(ok[0]); ix.access.add(ok[1]); } }
    if (!best || n > best.n) best = { ...lay, n };
  }
  const label = labeller(doc, spec.asset.category);
  const items: Item[] = [];
  const fills: DeckFill[] = [];
  // Empty upper decks under the same walls hold the same spots: work them out once (a 12-deck hall in one pass).
  const same = new Map<string, Spot[]>();
  for (const k of order) {
    // Enough placed: later decks are not searched (the decks used still report their room).
    if (items.length >= want) break;
    const key = k > 0 && !deckItems.get(k)?.length
      ? hall.walls.filter(wl => !perimeter(wl.a, wl.b) && wl.height > decks.floor(k) + 0.1).map(wl => wl.id).join(',') : null;
    const known = key === null ? undefined : same.get(key);
    const free: Spot[] = [];
    if (known) free.push(...known);
    else {
      const ix = index(k);
      for (const s of best?.spots ?? []) {
        const ok = fits(s, ix);
        if (!ok) continue;
        free.push(s);
        ix.feet.add(ok[0]);
        ix.access.add(ok[1]);
      }
      if (key !== null) same.set(key, free);
    }
    const elevation = decks.floor(k);
    let placed = 0;
    for (const s of free) {
      if (items.length >= want) break;
      items.push({ ...proto, id: `it_${Math.random().toString(36).slice(2, 9)}`, label: label(), position: { x: s.x, y: s.y }, rotation: norm360(s.rot), elevation });
      placed++;
    }
    fills.push({ deck: k, placed, room: free.length });
  }
  const how = best?.how ?? pattern;
  if (items.length >= want) return { items, decks: fills, how };
  const fitsAtAll = Math.max(proto.size.w, proto.size.d) <= Math.max(R.x1 - R.x0, R.y1 - R.y0) - 2 * EDGE_GAP
    && Math.min(proto.size.w, proto.size.d) <= Math.min(R.x1 - R.x0, R.y1 - R.y0) - 2 * EDGE_GAP;
  const short = !fitsAtAll ? `too big: ${r1(proto.size.w)} x ${r1(proto.size.d)} m in ${r1(R.x1 - R.x0)} x ${r1(R.y1 - R.y0)} m`
    : !items.length ? 'no free floor' : `full: ${fills.map(f => f.room).join('+')} spots`;
  return { items, decks: fills, how, short };
}

const r1 = (v: number) => (Math.round(v * 10) / 10).toFixed(1).replace(/\.0$/, '');
