import { create } from 'zustand';
import type { Id, Item, Project, Vec2 } from '../../core/types';
import { getAsset } from '../../catalog/catalog';
import { footprint, pointInPoly, polysOverlap, toPlan } from '../../core/geometry';
import { placementIssues, nextLabel } from '../../core/snap';
import { uid } from '../../core/store';
import { stationLoad, taktMinutes } from '../../analysis/station';

// Jig focus: the work done inside one assembly jig, read from the current model.
// Shared by the in-canvas layer and the side panel.

/** Arm's reach for tools and parts, metres from the jig's footprint. */
export const REACH = 1.2;
/** People this close to the jig's footprint count as its crew, metres. */
export const CREW_RANGE = 4;
/** Standing distance of an operator from the jig's edge, metres. */
const STAND = 0.55;

interface JigState { id: Id | null; enter: (id: Id) => void; exit: () => void }
export const useJig = create<JigState>(set => ({
  id: null,
  enter: id => set({ id }),
  exit: () => set({ id: null }),
}));

/** Jigs and any station used by a flow can be focused. */
export function isFocusable(p: Project, item: Item): boolean {
  if (item.assetId.toLowerCase().includes('jig')) return true;
  if (getAsset(item.assetId, p.library)?.category === 'jig') return true;
  return p.flows.some(f => f.steps.some(s => s.itemId === item.id));
}

type Kind = 'person' | 'tool' | 'parts' | null;
function kindOf(p: Project, it: Item): Kind {
  const a = getAsset(it.assetId, p.library);
  const shape = a?.model.kind === 'procedural' ? a.model.shape : '';
  if (it.assetId === 'person' || shape === 'person') return 'person';
  if (/tool|trolley/i.test(it.assetId) || shape === 'trolley' || /\btool/i.test(it.name)) return 'tool';
  if (a?.category === 'storage' || /parts|rack|bin|shelf/i.test(it.assetId) || /parts|fastener/i.test(it.name)) return 'parts';
  return null;
}

function segDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

/** Shortest distance from a point to a convex polygon's outline (0 inside). */
function pointGap(p: Vec2, poly: Vec2[]): number {
  if (pointInPoly(p, poly)) return 0;
  let m = Infinity;
  for (let i = 0; i < poly.length; i++) m = Math.min(m, segDist(p, poly[i], poly[(i + 1) % poly.length]));
  return m;
}

/** Clear distance between two convex footprints (0 when they touch or overlap). */
export function polyGap(a: Vec2[], b: Vec2[]): number {
  if (polysOverlap(a, b)) return 0;
  let m = Infinity;
  for (const v of a) for (let i = 0; i < b.length; i++) m = Math.min(m, segDist(v, b[i], b[(i + 1) % b.length]));
  for (const v of b) for (let i = 0; i < a.length; i++) m = Math.min(m, segDist(v, a[i], a[(i + 1) % a.length]));
  return m;
}

export type Duration = 'short' | 'medium' | 'long';
export type TaktFit = 'fits' | 'tight' | 'over';
export interface JigOp { flowId: Id; flowName: string; color: string; op: string; minutes: number; duration: Duration }
export interface CrewSpot { pos: Vec2; personId?: Id }
export interface Supply { id: Id; gap: number }

export interface JigInfo {
  ops: JigOp[];
  takt: number;
  /** Minutes of work one batch needs here, before sharing it across the crew. */
  perBatch: number;
  /** perBatch shared across the crew. */
  perBatchCrew: number;
  fit: TaktFit | null;
  crew: number;
  spots: CrewSpot[];
  tools: Supply[];
  parts: Supply[];
  /** Nearest tool cart or parts rack outside reach, for the numbers. */
  nearestTool: number | null;
  nearestParts: number | null;
  ringR: number;
  clearR: number;
}

function duration(minutes: number, takt: number): Duration {
  if (takt > 0) return minutes < 0.25 * takt ? 'short' : minutes < 0.75 * takt ? 'medium' : 'long';
  return minutes < 30 ? 'short' : minutes < 120 ? 'medium' : 'long';
}

/** Standing spots around the jig for operators with no person placed yet. */
function ghostSpots(p: Project, item: Item, taken: Vec2[], n: number): Vec2[] {
  const hw = item.size.w / 2, hd = item.size.d / 2;
  const f = hd + STAND, s = hw + STAND;
  const local: [number, number][] = [
    [0, f], [-0.3 * item.size.w, f], [0.3 * item.size.w, f], [0, -f], [-0.3 * item.size.w, -f], [0.3 * item.size.w, -f],
    [-s, 0], [s, 0], [-0.45 * item.size.w, f], [0.45 * item.size.w, f], [-s, 0.3 * item.size.d], [s, -0.3 * item.size.d],
  ];
  const near = p.items
    .filter(o => o.id !== item.id && o.elevation < 2.1)
    .map(o => footprint(o))
    .filter(fp => polyGap(fp, footprint(item)) < STAND + 1);
  const out: Vec2[] = [];
  const used = [...taken];
  for (const [lx, ly] of local) {
    if (out.length >= n) break;
    const q = toPlan(item, lx, ly);
    if (q.x < 0.3 || q.y < 0.3 || q.x > p.hall.width - 0.3 || q.y > p.hall.depth - 0.3) continue;
    if (near.some(fp => pointGap(q, fp) < 0.3)) continue;
    if (used.some(u => Math.hypot(u.x - q.x, u.y - q.y) < 0.9)) continue;
    out.push(q); used.push(q);
  }
  // Crowded: fall back to the preferred spots in order, so every operator still shows.
  for (const [lx, ly] of local) {
    if (out.length >= n) break;
    const q = toPlan(item, lx, ly);
    if (!used.some(u => Math.hypot(u.x - q.x, u.y - q.y) < 0.5)) { out.push(q); used.push(q); }
  }
  return out;
}

export function jigInfo(p: Project, item: Item): JigInfo {
  const takt = taktMinutes(p);
  const load = stationLoad(p, item.id);
  const crew = Math.max(1, item.props.operators ?? 1);
  const color = new Map(p.flows.map(f => [f.id, f.color]));
  const ops: JigOp[] = (load?.ops ?? []).map(o => ({
    flowId: o.flowId, flowName: o.flowName, color: color.get(o.flowId) ?? '#0b5fff', op: o.op, minutes: o.minutes, duration: duration(o.minutes, takt),
  }));
  const flowIds = new Set(ops.map(o => o.flowId));
  const batches = p.flows.filter(f => flowIds.has(f.id)).reduce((a, f) => a + f.batchesPerDay, 0);
  const perBatch = load && batches > 0 ? load.minutesPerDay / batches : ops.reduce((a, o) => a + o.minutes, 0);
  const perBatchCrew = perBatch / crew;
  const fit: TaktFit | null = !ops.length || takt <= 0 ? null : perBatchCrew <= 0.85 * takt ? 'fits' : perBatchCrew <= takt ? 'tight' : 'over';

  const fp = footprint(item);
  const people: { id: Id; pos: Vec2; gap: number }[] = [];
  const tools: Supply[] = [], parts: Supply[] = [];
  let nearestTool: number | null = null, nearestParts: number | null = null;
  for (const o of p.items) {
    if (o.id === item.id) continue;
    const k = kindOf(p, o);
    if (!k) continue;
    if (k === 'person') {
      const g = pointGap(o.position, fp);
      if (g <= CREW_RANGE) people.push({ id: o.id, pos: o.position, gap: g });
      continue;
    }
    const g = polyGap(fp, footprint(o));
    if (k === 'tool') { if (g <= REACH) tools.push({ id: o.id, gap: g }); nearestTool = nearestTool === null ? g : Math.min(nearestTool, g); }
    else { if (g <= REACH) parts.push({ id: o.id, gap: g }); nearestParts = nearestParts === null ? g : Math.min(nearestParts, g); }
  }
  people.sort((a, b) => a.gap - b.gap);
  const real: CrewSpot[] = people.slice(0, crew).map(x => ({ pos: x.pos, personId: x.id }));
  const ghosts = ghostSpots(p, item, real.map(r => r.pos), crew - real.length).map(pos => ({ pos }));
  const spots = [...real, ...ghosts];

  const half = Math.hypot(item.size.w, item.size.d) / 2;
  const ringR = half + 0.75;
  const far = spots.reduce((m, s) => Math.max(m, Math.hypot(s.pos.x - item.position.x, s.pos.y - item.position.y)), 0);
  const clearR = Math.max(ringR + 0.6, far + 0.8, half + REACH + 0.4);
  return { ops, takt, perBatch, perBatchCrew, fit, crew, spots, tools, parts, nearestTool, nearestParts, ringR, clearR };
}

/** The nearest free spot within reach of the jig for a tool cart, clear of other equipment and the crew. */
export function toolCartSpot(p: Project, item: Item, spots: Vec2[]): { position: Vec2; rotation: number } | null {
  const asset = getAsset('tool-cart', p.library);
  if (!asset) return null;
  const { w: cw, d: cd } = asset.size;
  const hw = item.size.w / 2, hd = item.size.d / 2;
  const cands: { lx: number; ly: number; rot: number; gap: number }[] = [];
  for (const gap of [0.9, 0.6, 1.1]) {
    for (const sgn of [1, -1]) {
      for (let t = -(hw + gap); t <= hw + gap + 1e-6; t += 0.25) cands.push({ lx: t, ly: sgn * (hd + gap + cd / 2), rot: 0, gap });
      for (let t = -(hd + gap); t <= hd + gap + 1e-6; t += 0.25) cands.push({ lx: sgn * (hw + gap + cd / 2), ly: t, rot: 90, gap });
    }
  }
  const fp = footprint(item);
  let best: { position: Vec2; rotation: number; score: number } | null = null;
  for (const c of cands) {
    const position = toPlan(item, c.lx, c.ly);
    const rotation = (((item.rotation + c.rot) % 360) + 360) % 360;
    const cart = { position, rotation, size: asset.size, elevation: 0 };
    const cfp = footprint(cart);
    if (polyGap(fp, cfp) > REACH) continue;
    if (spots.some(s => pointGap(s, cfp) < 0.45)) continue;
    const iss = placementIssues(p, [{ ...cart, size: { ...asset.size, w: cw + 0.2, d: cd + 0.2 } }]);
    if (iss.overlap || iss.outside || iss.zone) continue;
    const toCrew = spots.length ? Math.min(...spots.map(s => Math.hypot(s.x - position.x, s.y - position.y))) : 0;
    const score = toCrew + (c.gap === 0.9 ? 0 : 0.6);
    if (!best || score < best.score) best = { position, rotation, score };
  }
  return best && { position: best.position, rotation: best.rotation };
}

/** A new tool cart item at the given spot. */
export function toolCartItem(p: Project, position: Vec2, rotation: number): Item | null {
  const asset = getAsset('tool-cart', p.library);
  if (!asset) return null;
  return {
    id: uid('it'), assetId: asset.id, label: nextLabel(p.items, 'TC'), name: asset.name,
    position: { x: Math.round(position.x * 100) / 100, y: Math.round(position.y * 100) / 100 }, rotation, elevation: 0,
    size: { ...asset.size }, props: {}, provenance: { ...asset.provenance },
  };
}
