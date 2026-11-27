import type { AssetDef, Clearance, Item, Project, Vec2, Wall, Zone } from '../core/types';
import { bounds, footprint, polygonArea, polysOverlap, rad, rect, toPlan } from '../core/geometry';

// Layout checks. Pure functions of the project so every view and the planner agree.

export type Conflict = {
  id: string;
  kind: 'overlap' | 'outside' | 'corridor' | 'keepout' | 'clearance';
  ids: string[];
  message: string;
  at: Vec2;
  severity: 'error' | 'warn';
};

export type Gap = { dir: 'n' | 'e' | 's' | 'w'; distance: number; from: Vec2; to: Vec2; toLabel: string };

/** Items mounted at or above this height do not block floor space, corridors or access zones. */
const OVERHEAD = 2.1;
/** Smallest intrusion that counts, in m². Keeps touching edges from being reported. */
const MIN_AREA = 1e-3;
const BIG = 1e5;

// ---------------------------------------------------------------- clearance

const C = (front: number, back = 0, left = 0, right = 0): Clearance => ({ front, back, left, right });

// Service and operator access per side, matched on the asset id (then the item name).
// Order matters: "cabinet" contains "bin" and "compressor" contains "press".
const RULES: [RegExp, Clearance][] = [
  [/pallet|agv|forklift|\bcart\b/, C(0)],
  [/drill/, C(0.8, 0.3, 0.3, 0.3)],
  [/rack|shel/, C(1.0)],
  [/cabinet|locker|trolley|switchboard/, C(0.6)],
  [/bench|table|desk|jig|station/, C(0.8)],
  [/compressor/, C(1.0, 0.3)],
  [/tank|receiver/, C(0.6)],
  [/welder/, C(0.5)],
  [/bin|container|skip/, C(0.5)],
  [/robot/, C(0.5, 0.5, 0.5, 0.5)],
  [/cnc|mill|lathe|saw|press|brake|washer|grinder|laser|router|machine|cutter|bender/, C(1.0, 0.5, 0.3, 0.3)],
];
const FALLBACK = C(0.5);

/** Access zone per side in metres. Front is local +y, left is local -x. A library asset's clearance wins. */
export function defaultClearance(item: Item, library: AssetDef[] = []): Clearance {
  const lib = library.find(a => a.id === item.assetId);
  if (lib?.clearance) return lib.clearance;
  for (const key of [item.assetId.toLowerCase(), item.name.toLowerCase()]) {
    for (const [re, c] of RULES) if (re.test(key)) return c;
  }
  return FALLBACK;
}

const hasClearance = (c: Clearance) => c.front > 0 || c.back > 0 || c.left > 0 || c.right > 0;

/** Footprint grown by the clearance on each side, in plan coordinates. */
export function clearanceZone(item: Item, library: AssetDef[] = []): Vec2[] {
  const c = defaultClearance(item, library);
  const hw = item.size.w / 2, hd = item.size.d / 2;
  return [
    toPlan(item, -hw - c.left, -hd - c.back),
    toPlan(item, hw + c.right, -hd - c.back),
    toPlan(item, hw + c.right, hd + c.front),
    toPlan(item, -hw - c.left, hd + c.front),
  ];
}

// ---------------------------------------------------------------- polygon helpers

function signedArea(pts: Vec2[]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; s += p.x * q.y - q.x * p.y; }
  return s / 2;
}

/** Sutherland–Hodgman: subject (any simple polygon) clipped by a convex polygon. */
export function clipConvex(subject: Vec2[], clip: Vec2[]): Vec2[] {
  const sgn = signedArea(clip) >= 0 ? 1 : -1;
  let out = subject;
  for (let i = 0; i < clip.length && out.length; i++) {
    const a = clip[i], b = clip[(i + 1) % clip.length];
    const side = (p: Vec2) => sgn * ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x));
    const input = out;
    out = [];
    for (let j = 0; j < input.length; j++) {
      const p = input[j], q = input[(j + 1) % input.length];
      const sp = side(p), sq = side(q);
      if (sp >= 0) out.push(p);
      if ((sp >= 0) !== (sq >= 0)) {
        const t = sp / (sp - sq);
        out.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
      }
    }
  }
  return out;
}

const centroid = (pts: Vec2[]): Vec2 => {
  let x = 0, y = 0;
  for (const p of pts) { x += p.x; y += p.y; }
  return { x: x / pts.length, y: y / pts.length };
};

type Box = { x0: number; y0: number; x1: number; y1: number };
const boxesTouch = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

function toLocal(item: Item, p: Vec2): Vec2 {
  const t = rad(item.rotation), c = Math.cos(t), s = Math.sin(t);
  const dx = p.x - item.position.x, dy = p.y - item.position.y;
  return { x: dx * c - dy * s, y: dx * s + dy * c };
}

function wallRect(w: Wall): Vec2[] {
  const len = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
  const nx = (-(w.b.y - w.a.y) / len) * (w.thickness / 2), ny = ((w.b.x - w.a.x) / len) * (w.thickness / 2);
  return [
    { x: w.a.x + nx, y: w.a.y + ny }, { x: w.b.x + nx, y: w.b.y + ny },
    { x: w.b.x - nx, y: w.b.y - ny }, { x: w.a.x - nx, y: w.a.y - ny },
  ];
}

/** Walls on the hall outline are covered by the outside-hall check. */
function isPerimeter(w: Wall, width: number, depth: number, e = 1e-3): boolean {
  const on = (v: number, t: number) => Math.abs(v - t) < e;
  return (on(w.a.x, 0) && on(w.b.x, 0)) || (on(w.a.x, width) && on(w.b.x, width))
    || (on(w.a.y, 0) && on(w.b.y, 0)) || (on(w.a.y, depth) && on(w.b.y, depth));
}

const m = (v: number) => `${v.toFixed(2)} m`;
const m2 = (v: number) => `${v.toFixed(2)} m²`;
const tag = (i: Item) => i.label || i.name;

// ---------------------------------------------------------------- corridor width

/** Rotate into a frame whose x axis follows the polygon's longest edge. */
function longAxis(poly: Vec2[]) {
  let best = -1, ux = 1, uy = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    const len = Math.hypot(q.x - p.x, q.y - p.y);
    if (len > best + 1e-9) { best = len; ux = (q.x - p.x) / len; uy = (q.y - p.y) / len; }
  }
  if (ux < -1e-9 || (Math.abs(ux) < 1e-9 && uy < 0)) { ux = -ux; uy = -uy; }
  return {
    to: (p: Vec2): Vec2 => ({ x: p.x * ux + p.y * uy, y: -p.x * uy + p.y * ux }),
    from: (p: Vec2): Vec2 => ({ x: p.x * ux - p.y * uy, y: p.x * uy + p.y * ux }),
  };
}

/** Sorted v-values where the line u = s crosses the polygon edges. */
function crossings(poly: Vec2[], s: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    if ((p.x <= s) !== (q.x <= s)) out.push(p.y + ((s - p.x) * (q.y - p.y)) / (q.x - p.x));
  }
  return out.sort((a, b) => a - b);
}

function widthWith(zone: Zone, items: Item[]) {
  const required = zone.minClearWidth ?? 0;
  const f = longAxis(zone.polygon);
  const zp = zone.polygon.map(f.to);
  const zb = bounds(zone.polygon);
  const zu = bounds(zp);
  const blockers = items
    .filter(i => i.elevation < OVERHEAD)
    .map(i => footprint(i))
    .filter(fp => boxesTouch(bounds(fp), zb))
    .map(fp => fp.map(f.to));

  const len = zu.x1 - zu.x0;
  const n = Math.max(1, Math.ceil(len / 0.1 - 1e-9));
  let min = Infinity, at: Vec2 = centroid(zone.polygon);
  for (let k = 0; k <= n; k++) {
    const s = zu.x0 + Math.min(Math.max((k * len) / n, 1e-4), len - 1e-4);
    const zc = crossings(zp, s);
    if (zc.length < 2) continue;
    const blocked: [number, number][] = [];
    for (const b of blockers) {
      const c = crossings(b, s);
      if (c.length >= 2) blocked.push([c[0], c[c.length - 1]]);
    }
    blocked.sort((a, b) => a[0] - b[0]);
    let best = 0, bestMid = (zc[0] + zc[1]) / 2;
    for (let i = 0; i + 1 < zc.length; i += 2) {
      let cur = zc[i];
      const end = zc[i + 1];
      for (const [b0, b1] of blocked) {
        if (b1 <= cur) continue;
        if (b0 >= end) break;
        if (b0 - cur > best) { best = b0 - cur; bestMid = (cur + b0) / 2; }
        cur = Math.max(cur, b1);
        if (cur >= end) break;
      }
      if (end - cur > best) { best = end - cur; bestMid = (cur + end) / 2; }
    }
    if (best < min) { min = best; at = f.from({ x: s, y: bestMid }); }
  }
  if (!Number.isFinite(min)) min = 0;
  return { min, at, required, ok: min >= required - 1e-6 };
}

/** Narrowest free width across a corridor band, sampled every 0.1 m along its long axis. */
export function corridorWidth(p: Project, zone: Zone): { min: number; at: Vec2; required: number; ok: boolean } {
  return widthWith(zone, p.items);
}

// ---------------------------------------------------------------- conflicts

const SIDE_WORDS = { front: 'in front of', back: 'behind', left: 'left of', right: 'right of' } as const;

/** How far `other` cuts into `item`'s access zone, on the worst side, or null if it stays clear. */
function clearanceHit(item: Item, c: Clearance, other: Vec2[]) {
  const hw = item.size.w / 2, hd = item.size.d / 2;
  const local = other.map(p => toLocal(item, p));
  const bands = [
    { side: 'front' as const, need: c.front, r: rect(-hw - c.left, hd, hw + c.right, hd + c.front), gap: (q: Vec2[]) => Math.min(...q.map(v => v.y)) - hd },
    { side: 'back' as const, need: c.back, r: rect(-hw - c.left, -hd - c.back, hw + c.right, -hd), gap: (q: Vec2[]) => -hd - Math.max(...q.map(v => v.y)) },
    { side: 'left' as const, need: c.left, r: rect(-hw - c.left, -hd, -hw, hd), gap: (q: Vec2[]) => -hw - Math.max(...q.map(v => v.x)) },
    { side: 'right' as const, need: c.right, r: rect(hw, -hd, hw + c.right, hd), gap: (q: Vec2[]) => Math.min(...q.map(v => v.x)) - hw },
  ];
  let worst: { side: keyof typeof SIDE_WORDS; need: number; gap: number; at: Vec2 } | null = null;
  for (const b of bands) {
    if (b.need <= 0) continue;
    const q = clipConvex(local, b.r);
    if (q.length < 3 || polygonArea(q) < MIN_AREA) continue;
    const gap = Math.max(0, b.gap(q));
    if (!worst || b.need - gap > worst.need - worst.gap) {
      const mid = centroid(q);
      worst = { side: b.side, need: b.need, gap, at: toPlan(item, mid.x, mid.y) };
    }
  }
  return worst;
}

export function findConflicts(p: Project): Conflict[] {
  const out: Conflict[] = [];
  const { width: W, depth: D } = p.hall;
  const items = p.items;
  const fps = items.map(i => footprint(i));
  const boxes = fps.map(bounds);
  const overlapping = new Set<string>();

  // Footprint overlaps (only when the items share height, so stacked parts are fine).
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i], b = items[j];
      if (!boxesTouch(boxes[i], boxes[j])) continue;
      if (a.elevation >= b.elevation + b.size.h - 1e-6 || b.elevation >= a.elevation + a.size.h - 1e-6) continue;
      if (!polysOverlap(fps[i], fps[j])) continue;
      const clip = clipConvex(fps[i], fps[j]);
      const area = clip.length >= 3 ? polygonArea(clip) : 0;
      if (area < MIN_AREA) continue;
      overlapping.add(`${a.id}|${b.id}`).add(`${b.id}|${a.id}`);
      out.push({
        id: `overlap:${a.id}:${b.id}`, kind: 'overlap', ids: [a.id, b.id], severity: 'error',
        message: `${tag(a)} overlaps ${tag(b)} by ${m2(area)}`, at: centroid(clip),
      });
    }
  }

  // Outside the hall, or across an inner wall.
  const inner = p.hall.walls.filter(w => !isPerimeter(w, W, D));
  items.forEach((it, i) => {
    const b = boxes[i];
    const excess = Math.max(-b.x0, -b.y0, b.x1 - W, b.y1 - D);
    if (excess > 1e-3) {
      const fully = b.x0 >= W || b.y0 >= D || b.x1 <= 0 || b.y1 <= 0;
      out.push({
        id: `outside:${it.id}`, kind: 'outside', ids: [it.id], severity: 'error', at: it.position,
        message: fully ? `${tag(it)} is outside the hall` : `${tag(it)} sticks ${m(excess)} outside the hall`,
      });
      return;
    }
    for (const w of inner) {
      if (it.elevation >= w.height) continue;
      if (polysOverlap(fps[i], wallRect(w))) {
        out.push({
          id: `outside:${it.id}:${w.id}`, kind: 'outside', ids: [it.id], severity: 'error', at: it.position,
          message: `${tag(it)} crosses a wall`,
        });
        break;
      }
    }
  });

  // Corridors, keep-out areas and hard zones.
  for (const z of p.zones) {
    const corridor = z.kind === 'corridor';
    if (!corridor && z.kind !== 'keepout' && !z.hard) continue;
    const zb = bounds(z.polygon);
    items.forEach((it, i) => {
      if (it.elevation >= OVERHEAD || !boxesTouch(boxes[i], zb)) return;
      const clip = clipConvex(z.polygon, fps[i]);
      const area = clip.length >= 3 ? polygonArea(clip) : 0;
      if (area < MIN_AREA) return;
      let message = `${tag(it)} is in ${z.name} (${m2(area)})`;
      if (corridor && (z.minClearWidth ?? 0) > 0) {
        const w = widthWith(z, [it]);
        if (!w.ok) message = `${tag(it)} narrows ${z.name} to ${m(w.min)} (needs ${m(w.required)})`;
      }
      out.push({
        id: `${corridor ? 'corridor' : 'keepout'}:${it.id}:${z.id}`, kind: corridor ? 'corridor' : 'keepout',
        ids: [it.id], severity: 'error', message, at: centroid(clip),
      });
    });
  }

  // Something standing in another item's service or operator access zone.
  items.forEach((a, i) => {
    const c = defaultClearance(a, p.library);
    if (!hasClearance(c)) return;
    const zb = bounds(clearanceZone(a, p.library));
    items.forEach((b, j) => {
      if (i === j || b.elevation >= OVERHEAD || overlapping.has(`${a.id}|${b.id}`)) return;
      if (!boxesTouch(zb, boxes[j])) return;
      const hit = clearanceHit(a, c, fps[j]);
      if (!hit || hit.need - hit.gap < 1e-3) return;
      out.push({
        id: `clearance:${a.id}:${b.id}`, kind: 'clearance', ids: [a.id, b.id], severity: 'warn', at: hit.at,
        message: `${tag(b)} leaves ${m(hit.gap)} ${SIDE_WORDS[hit.side]} ${tag(a)} (needs ${m(hit.need)})`,
      });
    });
  });

  // Errors first; otherwise keep the order above so results are stable.
  return out.filter(c => c.severity === 'error').concat(out.filter(c => c.severity !== 'error'));
}

// ---------------------------------------------------------------- live dimensions

/** Clear distance from the item's bounding box to the nearest footprint or wall in each direction. */
export function nearestGaps(p: Project, itemId: string): Gap[] {
  const item = p.items.find(i => i.id === itemId);
  if (!item) return [];
  const fp = footprint(item);
  const b = bounds(fp);
  const { width: W, depth: D } = p.hall;
  const E = 1e-6;

  const targets: { poly: Vec2[]; label: string }[] = [];
  for (const o of p.items) {
    if (o.id === itemId) continue;
    const ofp = footprint(o);
    if (polysOverlap(fp, ofp)) continue;
    targets.push({ poly: ofp, label: tag(o) });
  }
  for (const w of p.hall.walls) if (!isPerimeter(w, W, D)) targets.push({ poly: wallRect(w), label: 'Wall' });

  const dirs = [
    { dir: 'n' as const, band: rect(b.x0, -BIG, b.x1, b.y0 + E), axis: 'y' as const, edge: b.y0, sign: -1, hall: 0 },
    { dir: 'e' as const, band: rect(b.x1 - E, b.y0, BIG, b.y1), axis: 'x' as const, edge: b.x1, sign: 1, hall: W },
    { dir: 's' as const, band: rect(b.x0, b.y1 - E, b.x1, BIG), axis: 'y' as const, edge: b.y1, sign: 1, hall: D },
    { dir: 'w' as const, band: rect(-BIG, b.y0, b.x0 + E, b.y1), axis: 'x' as const, edge: b.x0, sign: -1, hall: 0 },
  ];

  const out: Gap[] = [];
  for (const d of dirs) {
    const cross = d.axis === 'x' ? 'y' : 'x';
    const c0 = d.axis === 'x' ? b.y0 : b.x0, c1 = d.axis === 'x' ? b.y1 : b.x1;
    let best = { distance: (d.hall - d.edge) * d.sign, mid: (c0 + c1) / 2, label: 'Wall' };
    if (best.distance < -E) best = { distance: Infinity, mid: best.mid, label: '' };
    for (const t of targets) {
      const q = clipConvex(t.poly, d.band);
      if (q.length < 3 || polygonArea(q) < 1e-6) continue;
      const along = q.map(v => v[d.axis]);
      const near = d.sign > 0 ? Math.min(...along) : Math.max(...along);
      const dist = Math.max(0, (near - d.edge) * d.sign);
      if (dist < best.distance) {
        const across = q.map(v => v[cross]);
        best = { distance: dist, mid: (Math.max(c0, Math.min(...across)) + Math.min(c1, Math.max(...across))) / 2, label: t.label };
      }
    }
    if (!Number.isFinite(best.distance)) continue;
    const pt = (a: number): Vec2 => (d.axis === 'x' ? { x: a, y: best.mid } : { x: best.mid, y: a });
    out.push({ dir: d.dir, distance: best.distance, from: pt(d.edge), to: pt(d.edge + d.sign * best.distance), toLabel: best.label });
  }
  return out;
}
