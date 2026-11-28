import type { AssetDef, Category, Item, Project, Vec2, Zone } from '../../core/types';
import { bounds, footprint, pointInPoly, polygonArea, polysOverlap, rect } from '../../core/geometry';
import { clearanceZone, clipConvex, findConflicts } from '../../analysis/checks';
import { suggestSpots, type Pattern } from '../ontology';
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

function labeller(p: Project, cat: Category) {
  const pre = PREFIX[cat] ?? 'G';
  let n = 0;
  for (const i of p.items) { const m = new RegExp(`^${pre}(\\d+)$`).exec(i.label); if (m) n = Math.max(n, +m[1]); }
  return () => `${pre}${++n}`;
}

function protoItem(asset: AssetDef): Item {
  return {
    id: '', assetId: asset.id, label: '', name: asset.name, position: { x: 0, y: 0 }, rotation: 0, elevation: 0,
    size: { ...asset.size }, color: asset.color, props: {}, provenance: { ...asset.provenance },
  };
}

interface Placed { fp: Block; acc: Block; spaced: Block; c: Cand }

/** Greedy: walk the ordered candidates, keep each spot that is clear of the world and of the items kept so far. */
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
    if (strict) {
      for (const a of wd.access) if (touch(fp.bb, a.bb) && polysOverlap(fpPoly, a.poly)) { ok = false; break; }
      if (!ok) continue;
      for (const f of wd.feet) if (touch(acc.bb, f.bb) && polysOverlap(acc.poly, f.poly)) { ok = false; break; }
      if (!ok) continue;
      // The new item's access must stay inside the hall too (benches against a wall face away from it).
      if (acc.bb.x0 < -1e-3 || acc.bb.y0 < -1e-3 || acc.bb.x1 > wd.W + 1e-3 || acc.bb.y1 > wd.D + 1e-3) continue;
    }
    const spaced = block(footprint(it, gap / 2));
    for (const q of out) {
      if (touch(spaced.bb, q.spaced.bb) && polysOverlap(spaced.poly, q.spaced.poly)) { ok = false; break; }
      if (strict && ((touch(fp.bb, q.acc.bb) && polysOverlap(fpPoly, q.acc.poly)) || (touch(acc.bb, q.fp.bb) && polysOverlap(acc.poly, q.fp.poly)))) { ok = false; break; }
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
function sideRegion(side: Side, wd: World): Vec2[] {
  const fx = 0.45, fy = 0.45;
  const x0 = side.includes('east') ? wd.W * (1 - fx) : side.includes('west') ? 0 : wd.W * 0.25;
  const x1 = side.includes('east') ? wd.W : side.includes('west') ? wd.W * fx : wd.W * 0.75;
  const y0 = side.includes('south') ? wd.D * (1 - fy) : side.includes('north') ? 0 : wd.D * 0.25;
  const y1 = side.includes('south') ? wd.D : side.includes('north') ? wd.D * fy : wd.D * 0.75;
  if (side === 'north' || side === 'south') return rect(0, y0, wd.W, y1);
  if (side === 'east' || side === 'west') return rect(x0, 0, x1, wd.D);
  return rect(x0, y0, x1, y1);
}

function sideCorner(side: Side, wd: World): Vec2 {
  return { x: side.includes('east') ? wd.W : side.includes('west') ? 0 : wd.W / 2, y: side.includes('south') ? wd.D : side.includes('north') ? 0 : wd.D / 2 };
}

const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);

interface Variant { cands: Cand[]; how: string; bias: number }

/** Along a wall, facing in: rows at growing distance from the wall, spots ordered outwards from the middle (or the anchor). */
function wallVariants(proto: Item, wd: World, side: 'north' | 'south' | 'east' | 'west', rot: number, focus?: Vec2): Variant[] {
  const e = extent(proto, rot);
  const horizontal = side === 'north' || side === 'south';
  const along = horizontal ? range(e.w / 2, wd.W - e.w / 2, STEP) : range(e.d / 2, wd.D - e.d / 2, STEP);
  const mid = focus ? (horizontal ? focus.x : focus.y) : (horizontal ? wd.W : wd.D) / 2;
  along.sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid));
  const out: Variant[] = [];
  for (let off = 0.1; off <= 6.01; off += 0.25) {
    const cands: Cand[] = along.map(v => {
      if (side === 'north') return { x: v, y: off + e.d / 2, rot };
      if (side === 'south') return { x: v, y: wd.D - off - e.d / 2, rot };
      if (side === 'west') return { x: off + e.w / 2, y: v, rot };
      return { x: wd.W - off - e.w / 2, y: v, rot };
    });
    out.push({ cands, how: `along the ${side} wall`, bias: off * 3 });
  }
  return out;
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
      case 'wall': return wallVariants(proto, wd, resolvedWall, rot, a ? box.c : undefined);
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
  // The scene ontology's ranked spots come first; this layout's own search runs only when they fall short
  // (or for rings, columns and packed areas, which the ontology does not lay out).
  const keep = where(spec, mode, resolvedWall, wd, box);
  const known = ontologyPoses(p, spec, n, mode, resolvedWall, wd).map(set => ({ ...set, poses: set.poses.filter(keep).slice(0, n) })).filter(set => set.poses.length);
  if (!known.some(set => set.poses.length === n)) {
    const rots = spec.rotation !== undefined || mode === 'around' ? [defRot] : [defRot, norm360(defRot + 90)];
    for (const strict of [true, false]) {
      for (const r of rots) { consider(variants(r), strict); if (whole()) break; }
      if (whole()) break;
    }
    // Region modes may fall back to near the zone when nothing fits inside it.
    if (!whole() && mode === 'fill' && a?.kind === 'zone') {
      mode = 'row';
      for (const strict of [true, false]) consider(variants(neighbourRot), strict);
    }
  }

  const chosen = best as { placed: Placed[]; how: string; score: number } | null;
  // Candidates: the scene ontology's ranked spots (it knows what each kind is for: racks near loading, benches back
  // to a wall, machines in line) and this layout's own pick. Each is checked by the views' own conflict checker and
  // scored like the layout score badge; the most items, then the best score, wins. Placement never takes a worse
  // spot when a legal better one was found.
  const sets: { poses: Cand[]; how: string }[] = [...known];
  if (chosen) sets.push({ poses: chosen.placed.map(q => q.c), how: chosen.how });
  const before = new Set(findConflicts(p).filter(c => c.severity === 'error').map(c => c.id));
  const scoreBefore = layoutScore(p).score;
  let pick: { items: Item[]; how: string; score: number; k: number } | null = null;
  sets.forEach((set, k) => {
    const poses = set.poses.filter(keep).slice(0, n);
    if (!poses.length) return;
    const label = labeller(p, spec.asset.category);
    let items: Item[] = poses.map(c => ({
      ...proto, id: `it_${Math.random().toString(36).slice(2, 9)}`, label: label(), position: { x: r3(c.x), y: r3(c.y) }, rotation: norm360(c.rot),
    }));
    // Drop any item that adds an error the checker would show.
    let conflicts = findConflicts({ ...p, items: [...p.items, ...items] });
    for (let guard = 0; guard < 4 && items.length; guard++) {
      const bad = new Set(conflicts.filter(c => c.severity === 'error' && !before.has(c.id)).flatMap(c => c.ids).filter(id => items.some(i => i.id === id)));
      if (!bad.size) break;
      items = items.filter(i => !bad.has(i.id));
      conflicts = findConflicts({ ...p, items: [...p.items, ...items] });
    }
    if (!items.length) return;
    const score = layoutScore({ ...p, items: [...p.items, ...items] }, conflicts).score;
    if (!pick || items.length > pick.items.length || (items.length === pick.items.length && score > pick.score)) pick = { items, how: set.how, score, k };
  });
  const won = pick as { items: Item[]; how: string; score: number; k: number } | null;
  if (!won) return { items: [], how: mode, short: 'No free floor for it here.' };
  // Labels in placement order, after the filter.
  const relabel = labeller(p, spec.asset.category);
  const items = won.items.map(i => ({ ...i, label: relabel() }));
  const short = items.length < n ? `Room for ${items.length} of ${n}.` : undefined;
  return { items, how: won.how, short, score: won.score, scoreBefore };
}

/** Spots must honour what was asked: the named wall or corner, or near the anchor. */
function where(spec: ArrangeSpec, mode: Arrange, wall: 'north' | 'south' | 'east' | 'west', wd: World, box: Box & { c: Vec2 }): (c: Cand) => boolean {
  if (mode === 'wall') {
    const reach = 6.5;
    return c => (wall === 'north' ? c.y <= reach + 2 : wall === 'south' ? c.y >= wd.D - reach - 2 : wall === 'west' ? c.x <= reach + 2 : c.x >= wd.W - reach - 2);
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
