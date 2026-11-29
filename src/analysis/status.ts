import type { icons } from 'lucide-react';
import type { Item, Opening, Project, Size3, Vec2 } from '../core/types';
import { bounds, footprint, polygonArea, rad, rect, toPlan } from '../core/geometry';
import { levelCount, levelOf } from '../core/levels';
import { clipConvex, corridorWidth, defaultClearance, findConflicts, itemIndex, type Conflict } from './checks';

// Categorical status: every item, corridor and hall is ok, tight or blocked. No numbers.

export type Status = 'ok' | 'tight' | 'blocked';
export type Reason = 'overlap' | 'outside' | 'corridor' | 'access' | 'door';
export type SizeClass = 'S' | 'M' | 'L' | 'XL';
export type IconName = keyof typeof icons;
export interface ItemStatus { status: Status; reasons: Reason[] }

export const STATUS_COLOR: Record<Status, string> = { ok: '#16a34a', tight: '#f59e0b', blocked: '#e11d48' };
export const STATUS_LABEL: Record<Status, string> = { ok: 'OK', tight: 'Tight', blocked: 'Blocked' };
export const STATUS_ICON: Record<Status, IconName> = { ok: 'CircleCheck', tight: 'CircleExclamationPoint', blocked: 'CircleX' };

export const REASON_LABEL: Record<Reason, string> = {
  overlap: 'Overlap', outside: 'Outside', corridor: 'Corridor', access: 'Access', door: 'Doorway',
};
export const REASON_ICON = {
  overlap: 'Layers', outside: 'SquareDashed', corridor: 'MoveHorizontal', access: 'Hand', door: 'DoorOpen',
} as const satisfies Record<Reason, IconName>;
export const REASON_STATUS: Record<Reason, Status> = {
  overlap: 'blocked', outside: 'blocked', corridor: 'blocked', access: 'tight', door: 'tight',
};

const RANK: Record<Status, number> = { ok: 0, tight: 1, blocked: 2 };
export const worst = (a: Status, b: Status): Status => (RANK[b] > RANK[a] ? b : a);

/** Items mounted at or above this height (over their deck floor) leave the floor, corridors and doorways free (same rule as the checks). */
const OVERHEAD = 2.1;
const MIN_AREA = 1e-3;
/** Clear landing kept on both sides of an opening, in metres. */
const LANDING: Record<Opening['kind'], number> = { door: 0.9, emergency: 1.2, gate: 1.5 };
/** An access side with less than this left is treated as blocked rather than tight. */
const FLUSH = 0.05;

// ---------------------------------------------------------------- size class

/** Tooltip for a size class chip. */
export const SIZE_HINT: Record<SizeClass, string> = {
  S: 'Size: footprint under 1 m²', M: 'Size: footprint 1 to 4 m²', L: 'Size: footprint 4 to 12 m²', XL: 'Size: footprint 12 m² or more',
};

/** S under 1 m², M under 4 m², L under 12 m², XL from 12 m², by footprint. */
export function sizeClass(x: Item | Size3 | Pick<Size3, 'w' | 'd'>): SizeClass {
  const s = 'size' in x ? x.size : x;
  const a = s.w * s.d;
  return a < 1 ? 'S' : a < 4 ? 'M' : a < 12 ? 'L' : 'XL';
}

// ---------------------------------------------------------------- doorways

/** Landing in front of and behind every opening, clipped to the hall. */
export function doorZones(p: Project): { opening: Opening; poly: Vec2[] }[] {
  const hall = rect(0, 0, p.hall.width, p.hall.depth);
  const out: { opening: Opening; poly: Vec2[] }[] = [];
  for (const o of p.hall.openings) {
    const len = Math.hypot(o.b.x - o.a.x, o.b.y - o.a.y);
    if (len < 1e-6) continue;
    const d = LANDING[o.kind] ?? 0.9;
    const nx = (-(o.b.y - o.a.y) / len) * d, ny = ((o.b.x - o.a.x) / len) * d;
    const poly = clipConvex([
      { x: o.a.x - nx, y: o.a.y - ny }, { x: o.b.x - nx, y: o.b.y - ny },
      { x: o.b.x + nx, y: o.b.y + ny }, { x: o.a.x + nx, y: o.a.y + ny },
    ], hall);
    if (poly.length >= 3) out.push({ opening: o, poly });
  }
  return out;
}

const intrudes = (zone: Vec2[], fp: Vec2[]) => {
  const q = clipConvex(zone, fp);
  return q.length >= 3 && polygonArea(q) >= MIN_AREA;
};

type Box = { x0: number; y0: number; x1: number; y1: number };
const touch = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

// ---------------------------------------------------------------- items

function reasonOf(c: Conflict): Reason {
  switch (c.kind) {
    case 'overlap': return 'overlap';
    case 'corridor': return 'corridor';
    case 'clearance': return 'access';
    default: return 'outside'; // outside the hall, across a wall, or inside a keep-out area
  }
}

/** Status and reasons for every item. Pass the project's conflicts when you already have them. */
export function allStatuses(p: Project, conflicts: Conflict[] = findConflicts(p)): Map<string, ItemStatus> {
  const reasons = new Map<string, Set<Reason>>();
  const add = (id: string, r: Reason) => {
    let s = reasons.get(id);
    if (!s) reasons.set(id, (s = new Set()));
    s.add(r);
  };
  for (const c of conflicts) {
    const r = reasonOf(c);
    // Access is about the item whose working space is cut into (ids[0]), not the one standing there.
    if (r === 'access') add(c.ids[0], r);
    else for (const id of c.ids) add(id, r);
  }

  const doors = doorZones(p).map(z => ({ poly: z.poly, box: bounds(z.poly) }));
  if (doors.length) {
    for (const it of p.items) {
      if (it.elevation >= OVERHEAD) continue;
      const fp = footprint(it), b = bounds(fp);
      if (doors.some(z => touch(z.box, b) && intrudes(z.poly, fp))) add(it.id, 'door');
    }
  }

  const order = Object.keys(REASON_LABEL) as Reason[];
  const out = new Map<string, ItemStatus>();
  for (const it of p.items) {
    const set = reasons.get(it.id);
    const list = set ? order.filter(r => set.has(r)) : [];
    out.set(it.id, { status: list.reduce<Status>((s, r) => worst(s, REASON_STATUS[r]), 'ok'), reasons: list });
  }
  return out;
}

export function itemStatus(p: Project, id: string): ItemStatus {
  return allStatuses(p).get(id) ?? { status: 'ok', reasons: [] };
}

/** Overall hall state plus how many items sit in each state. */
export function hallStatus(p: Project, statuses: Map<string, ItemStatus> = allStatuses(p)): { status: Status; counts: Record<Status, number>; total: number } {
  const counts: Record<Status, number> = { ok: 0, tight: 0, blocked: 0 };
  for (const s of statuses.values()) counts[s.status]++;
  let status: Status = counts.blocked ? 'blocked' : counts.tight ? 'tight' : 'ok';
  for (const z of p.zones) if (z.kind === 'corridor' && !corridorWidth(p, z).ok) status = 'blocked';
  return { status, counts, total: statuses.size };
}

// ---------------------------------------------------------------- access sides

/** The item's access zone split into its four sides, each ok (free), tight (cut into) or blocked (no room left). */
export function clearanceSides(p: Project, item: Item): { poly: Vec2[]; status: Status }[] {
  const c = defaultClearance(item, p.library);
  const hw = item.size.w / 2, hd = item.size.d / 2;
  const sides = [
    { need: c.front, r: rect(-hw - c.left, hd, hw + c.right, hd + c.front), gap: (q: Vec2[]) => Math.min(...q.map(v => v.y)) - hd },
    { need: c.back, r: rect(-hw - c.left, -hd - c.back, hw + c.right, -hd), gap: (q: Vec2[]) => -hd - Math.max(...q.map(v => v.y)) },
    { need: c.left, r: rect(-hw - c.left, -hd, -hw, hd), gap: (q: Vec2[]) => -hw - Math.max(...q.map(v => v.x)) },
    { need: c.right, r: rect(hw, -hd, hw + c.right, hd), gap: (q: Vec2[]) => Math.min(...q.map(v => v.x)) - hw },
  ].filter(s => s.need > 0);
  if (!sides.length) return [];

  const t = rad(item.rotation), cs = Math.cos(t), sn = Math.sin(t);
  const toLocal = (v: Vec2): Vec2 => {
    const dx = v.x - item.position.x, dy = v.y - item.position.y;
    return { x: dx * cs - dy * sn, y: dx * sn + dy * cs };
  };
  const zoneBox = bounds(sides.flatMap(s => s.r.map(v => toPlan(item, v.x, v.y))));
  // Only equipment on the item's own deck can stand in its way.
  const { fps, level, rel, near } = itemIndex(p);
  const deck = levelCount(p.hall) > 1 ? levelOf(item, p.hall) : 0;
  const others = near(zoneBox)
    .filter(j => p.items[j].id !== item.id && level[j] === deck && rel[j] < OVERHEAD)
    .map(j => fps[j].map(toLocal));

  return sides.map(s => {
    let status: Status = 'ok';
    for (const o of others) {
      const q = clipConvex(o, s.r);
      if (q.length < 3 || polygonArea(q) < MIN_AREA) continue;
      status = worst(status, s.gap(q) < FLUSH ? 'blocked' : 'tight');
      if (status === 'blocked') break;
    }
    return { poly: s.r.map(v => toPlan(item, v.x, v.y)), status };
  });
}

// ---------------------------------------------------------------- corridors

/** Unit vector along the polygon's longest edge. */
function longAxis(poly: Vec2[]): Vec2 {
  let best = -1, u = { x: 1, y: 0 };
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len > best + 1e-9) { best = len; u = { x: (b.x - a.x) / len, y: (b.y - a.y) / len }; }
  }
  return u;
}

/**
 * Stretches of each corridor where equipment stands in it, with the same status the corridor reason gives
 * the item, so the floor and the item never disagree.
 */
export function corridorStretches(p: Project): { zoneId: string; poly: Vec2[]; status: Status }[] {
  const out: { zoneId: string; poly: Vec2[]; status: Status }[] = [];
  const { fps, rel, near } = itemIndex(p);
  for (const z of p.zones) {
    if (z.kind !== 'corridor') continue;
    const u = longAxis(z.polygon), v = { x: -u.y, y: u.x };
    const along = (q: Vec2) => q.x * u.x + q.y * u.y;
    const spans: { s0: number; s1: number }[] = [];
    // Corridors are marked on the plan, so equipment on any deck narrows them there.
    for (const i of near(bounds(z.polygon))) {
      if (rel[i] >= OVERHEAD) continue;
      const q = clipConvex(z.polygon, fps[i]);
      if (q.length < 3 || polygonArea(q) < MIN_AREA) continue;
      const s = q.map(along);
      spans.push({ s0: Math.min(...s), s1: Math.max(...s) });
    }
    spans.sort((a, b) => a.s0 - b.s0);
    const merged: typeof spans = [];
    for (const s of spans) {
      const last = merged[merged.length - 1];
      if (last && s.s0 <= last.s1 + 1e-6) last.s1 = Math.max(last.s1, s.s1);
      else merged.push({ ...s });
    }
    for (const m of merged) {
      const BIG = 1e4;
      const band = [
        { x: u.x * m.s0 - v.x * BIG, y: u.y * m.s0 - v.y * BIG }, { x: u.x * m.s1 - v.x * BIG, y: u.y * m.s1 - v.y * BIG },
        { x: u.x * m.s1 + v.x * BIG, y: u.y * m.s1 + v.y * BIG }, { x: u.x * m.s0 + v.x * BIG, y: u.y * m.s0 + v.y * BIG },
      ];
      const poly = clipConvex(z.polygon, band);
      if (poly.length < 3) continue;
      out.push({ zoneId: z.id, poly, status: REASON_STATUS.corridor });
    }
  }
  return out;
}
