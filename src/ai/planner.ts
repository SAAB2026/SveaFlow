import type { AssetDef, Category, Clearance, Id, Item, Project, Vec2, Zone } from '../core/types';
import { applyOp, type Op } from '../core/store';
import { bounds, dist, footprint, pointInPoly, polygonArea, polysOverlap, rect, toPlan } from '../core/geometry';
import { clipConvex, corridorWidth, defaultClearance } from '../analysis/checks';
import { portPoint, routeFlows } from '../analysis/route';
import { getAsset } from '../catalog/catalog';
import { duplicateAction, lineUpAction } from '../core/actions';
import { knownAssets, type Intent, type TargetRef } from './parse';
import { isSiteIntent, proposeSite, type SiteOptions } from './sitePlanner';

// Spatial constraint planner. Every candidate is checked by geometry against the current model:
// hard constraints decide feasibility, soft ones only change the score.

export type CheckStatus = 'pass' | 'fail' | 'warn' | 'info';
export interface Check { text: string; status: CheckStatus }

export interface PlanProposal {
  id: string;
  title: string;
  ops: Op[];
  ghostItems: Item[];
  /** 0–100, higher is better. */
  score: number;
  facts: string[];
  checks: Check[];
  /** False when a hard constraint fails; such a proposal must not be applied. */
  feasible: boolean;
  /** Existing items the proposal is about, for selection. */
  focusIds: Id[];
  /** Site proposals change buildings; they preview by applying their ops, not as item ghosts. */
  scale?: 'site';
  /** The building a site proposal adds, moves or turns. */
  buildingId?: Id;
  /** Panel to open once the proposal is applied. */
  openPanel?: 'flow';
}

export interface PlanResult {
  proposals: PlanProposal[];
  infeasible?: { reason: string; suggestions: string[] };
  /** Answer to a site-scale request: the reason is already one short line. */
  site?: boolean;
}

// ---------------------------------------------------------------- constants

const STEP = 0.25;          // grid search resolution, m
const NEAR = 8;             // "near" means within this gap of the target, m
const DIVERSE = 1.5;        // proposals at least this far apart, m
const OVERHEAD = 2.1;       // items mounted this high leave the floor free
const OPENING_DEPTH: Record<string, number> = { door: 1.0, emergency: 1.5, gate: 2.0 };
const ROTS = [0, 90, 180, 270];

const m = (v: number) => `${v.toFixed(2)} m`;
const m1 = (v: number) => v.toFixed(1);
const tag = (i: Item) => i.label || i.name;
const norm360 = (r: number) => ((Math.round(r) % 360) + 360) % 360;

type Box = { x0: number; y0: number; x1: number; y1: number };
const touch = (a: Box, b: Box) => a.x0 < b.x1 - 1e-9 && b.x0 < a.x1 - 1e-9 && a.y0 < b.y1 - 1e-9 && b.y0 < a.y1 - 1e-9;
const area = (a: Vec2[], convexB: Vec2[]) => { const c = clipConvex(a, convexB); return c.length >= 3 ? polygonArea(c) : 0; };

function segPointDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Clear gap between two convex polygons (0 when they touch or overlap). */
export function polyGap(a: Vec2[], b: Vec2[]): number {
  if (polysOverlap(a, b)) return 0;
  let best = Infinity;
  for (const [P, Q] of [[a, b], [b, a]]) {
    for (const p of P) for (let i = 0; i < Q.length; i++) best = Math.min(best, segPointDist(p, Q[i], Q[(i + 1) % Q.length]));
  }
  return best;
}

const centroid = (pts: Vec2[]): Vec2 => ({ x: pts.reduce((s, p) => s + p.x, 0) / pts.length, y: pts.reduce((s, p) => s + p.y, 0) / pts.length });

// ---------------------------------------------------------------- model context

interface Obstacle { item: Item; fp: Vec2[]; bb: Box; cl: Vec2[]; clb: Box }
interface Region { name: string; poly: Vec2[]; bb: Box }
interface Ctx {
  p: Project;
  W: number; D: number;
  hall: Vec2[];
  walls: Region[];
  hard: (Region & { zone: Zone })[];
  openings: Region[];
  obs: Obstacle[];
  corridorBefore: Map<Id, number>;
}

/** Access zone per side, from the same rules the conflict checker uses, so planner and views agree. */
const plannerClearance = (item: Item, p: Project): Clearance => defaultClearance(item, p.library);

function zoneOf(item: Pick<Item, 'position' | 'rotation' | 'size'>, c: Clearance): Vec2[] {
  const hw = item.size.w / 2, hd = item.size.d / 2;
  return [toPlan(item, -hw - c.left, -hd - c.back), toPlan(item, hw + c.right, -hd - c.back), toPlan(item, hw + c.right, hd + c.front), toPlan(item, -hw - c.left, hd + c.front)];
}

function wallRect(a: Vec2, b: Vec2, t: number): Vec2[] {
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const nx = (-(b.y - a.y) / len) * (t / 2), ny = ((b.x - a.x) / len) * (t / 2);
  return [{ x: a.x + nx, y: a.y + ny }, { x: b.x + nx, y: b.y + ny }, { x: b.x - nx, y: b.y - ny }, { x: a.x - nx, y: a.y - ny }];
}

function obstacle(item: Item, p: Project): Obstacle {
  const fp = footprint(item);
  const cl = zoneOf(item, defaultClearance(item, p.library));
  return { item, fp, bb: bounds(fp), cl, clb: bounds(cl) };
}

function buildCtx(p: Project): Ctx {
  const { width: W, depth: D } = p.hall;
  const walls = p.hall.walls.map(w => { const poly = wallRect(w.a, w.b, w.thickness); return { name: 'a wall', poly, bb: bounds(poly) }; });
  const hard = p.zones.filter(z => z.kind === 'corridor' || z.kind === 'keepout' || z.hard).map(z => ({ name: z.name, poly: z.polygon, bb: bounds(z.polygon), zone: z }));
  const openings = p.hall.openings.map(o => {
    const depth = OPENING_DEPTH[o.kind] ?? 1;
    const poly = wallRect(o.a, o.b, depth * 2);
    return { name: o.name, poly, bb: bounds(poly) };
  });
  const obs = p.items.filter(i => i.elevation < OVERHEAD).map(i => obstacle(i, p));
  const corridorBefore = new Map<Id, number>();
  for (const z of p.zones) if (z.kind === 'corridor') corridorBefore.set(z.id, corridorWidth(p, z).min);
  return { p, W, D, hall: rect(0, 0, W, D), walls, hard, openings, obs, corridorBefore };
}

// ---------------------------------------------------------------- evaluation

interface Eval { fail: string | null; fp: Vec2[]; cl: Vec2[]; penalty: number; hits: string[] }

function evaluate(ctx: Ctx, cand: Item, exclude: Set<Id>, extra: Obstacle[] = []): Eval {
  const fp = footprint(cand);
  const b = bounds(fp);
  const res: Eval = { fail: null, fp, cl: fp, penalty: 0, hits: [] };
  if (b.x0 < -1e-6 || b.y0 < -1e-6 || b.x1 > ctx.W + 1e-6 || b.y1 > ctx.D + 1e-6) { res.fail = 'Sticks out of the hall'; return res; }
  for (const w of ctx.walls) if (touch(b, w.bb) && polysOverlap(fp, w.poly)) { res.fail = 'Crosses a wall'; return res; }
  const others = exclude.size || extra.length ? ctx.obs.filter(o => !exclude.has(o.item.id)).concat(extra) : ctx.obs;
  for (const o of others) {
    if (touch(b, o.bb) && polysOverlap(fp, o.fp)) { res.fail = `Overlaps ${tag(o.item)}`; return res; }
  }
  for (const o of ctx.openings) if (touch(b, o.bb) && polysOverlap(fp, o.poly)) { res.fail = `Blocks ${o.name}`; return res; }
  const cl = zoneOf(cand, plannerClearance(cand, ctx.p));
  res.cl = cl;
  const cb = bounds(cl);
  for (const z of ctx.hard) {
    if (!touch(cb, z.bb)) continue;
    if (polysOverlap(fp, z.poly)) { res.fail = `Stands in ${z.name}`; return res; }
    if (polysOverlap(cl, z.poly)) { res.fail = `Access zone reaches into ${z.name}`; return res; }
  }
  // Soft: access zones that overlap equipment or walls.
  for (const o of others) {
    let a = 0;
    if (touch(cb, o.bb)) a += area(o.fp, cl);
    if (touch(b, o.clb)) a += area(fp, o.cl);
    if (a > 1e-3) { res.penalty += a; res.hits.push(tag(o.item)); }
  }
  const outside = polygonArea(cl) - area(cl, ctx.hall);
  let wallA = Math.max(0, outside);
  for (const w of ctx.walls) if (touch(cb, w.bb)) wallA += area(cl, w.poly);
  if (wallA > 1e-3) { res.penalty += wallA; res.hits.push('a wall'); }
  return res;
}

function corridorCheck(ctx: Ctx, after: Project, minReq?: number): { ok: boolean; min: number | null; required: number } {
  let ok = true, min: number | null = null, required = 0;
  for (const z of after.zones) {
    if (z.kind !== 'corridor') continue;
    const req = Math.max(z.minClearWidth ?? 0, minReq ?? 0);
    const before = ctx.corridorBefore.get(z.id) ?? req;
    const w = corridorWidth(after, z).min;
    if (w < Math.min(req, before) - 1e-6) ok = false;
    if (min === null || w < min) { min = w; required = req; }
  }
  return { ok, min, required };
}

const run = (p: Project, ops: Op[]) => ops.reduce(applyOp, p);

// ---------------------------------------------------------------- targets

interface TargetGeom { name: string; poly: Vec2[]; centre: Vec2; zone?: Zone }

function targetGeom(p: Project, t: TargetRef | undefined): TargetGeom | undefined {
  if (!t) return undefined;
  if (t.kind === 'item') {
    const it = p.items.find(i => i.id === t.id);
    if (!it) return undefined;
    return { name: tag(it), poly: footprint(it), centre: it.position };
  }
  if (t.kind === 'zone') {
    const z = p.zones.find(z => z.id === t.id);
    if (!z) return undefined;
    return { name: z.name, poly: z.polygon, centre: centroid(z.polygon), zone: z };
  }
  const o = p.hall.openings.find(o => o.id === t.id);
  if (!o) return undefined;
  const poly = wallRect(o.a, o.b, 0.2);
  return { name: o.name, poly, centre: centroid(poly) };
}

function zoneAt(p: Project, pt: Vec2): Zone | undefined {
  const hits = p.zones.filter(z => pointInPoly(pt, z.polygon));
  return hits.sort((a, b) => polygonArea(a.polygon) - polygonArea(b.polygon))[0];
}

// ---------------------------------------------------------------- grid search

interface Cand { item: Item; ev: Eval; cost: number; gap: number }
interface SearchOpts {
  base: Item;
  exclude: Set<Id>;
  rotations: number[];
  box?: Box;
  accept?: (c: Item, ev: Eval) => boolean;
  cost: (c: Item, ev: Eval) => { cost: number; gap: number } | null;
  first?: boolean;
}

function search(ctx: Ctx, o: SearchOpts): Cand[] {
  const out: Cand[] = [];
  const box = o.box ?? { x0: 0, y0: 0, x1: ctx.W, y1: ctx.D };
  const x0 = Math.max(STEP, Math.ceil(box.x0 / STEP) * STEP), y0 = Math.max(STEP, Math.ceil(box.y0 / STEP) * STEP);
  const x1 = Math.min(ctx.W, box.x1), y1 = Math.min(ctx.D, box.y1);
  for (const rot of o.rotations) {
    const quarter = norm360(rot) % 180 === 90;
    const hx = (quarter ? o.base.size.d : o.base.size.w) / 2, hy = (quarter ? o.base.size.w : o.base.size.d) / 2;
    for (let x = x0; x <= x1 + 1e-9; x += STEP) {
      if (x - hx < 0 || x + hx > ctx.W) continue;
      for (let y = y0; y <= y1 + 1e-9; y += STEP) {
        if (y - hy < 0 || y + hy > ctx.D) continue;
        const item: Item = { ...o.base, position: { x: +x.toFixed(3), y: +y.toFixed(3) }, rotation: norm360(rot) };
        const ev = evaluate(ctx, item, o.exclude);
        if (ev.fail) continue;
        if (o.accept && !o.accept(item, ev)) continue;
        const c = o.cost(item, ev);
        if (!c) continue;
        out.push({ item, ev, cost: c.cost, gap: c.gap });
        if (o.first) return out;
      }
    }
  }
  return out.sort((a, b) => a.cost - b.cost);
}

/** Best candidates that pass the corridor check and sit at least DIVERSE metres apart. */
function pickDiverse(ctx: Ctx, cands: Cand[], opsFor: (c: Cand) => Op[], n = 3, minReq?: number) {
  const picked: { c: Cand; ops: Op[]; after: Project; corridor: ReturnType<typeof corridorCheck> }[] = [];
  for (const c of cands) {
    if (picked.length >= n) break;
    if (picked.some(q => dist(q.c.item.position, c.item.position) < DIVERSE)) continue;
    const ops = opsFor(c);
    const after = run(ctx.p, ops);
    const corridor = corridorCheck(ctx, after, minReq);
    if (!corridor.ok) continue;
    picked.push({ c, ops, after, corridor });
  }
  return picked;
}

// ---------------------------------------------------------------- facts

function nearestNeighbour(ctx: Ctx, fp: Vec2[], exclude: Set<Id>): { gap: number; label: string } | null {
  let best: { gap: number; label: string } | null = null;
  const b = bounds(fp);
  for (const o of ctx.obs) {
    if (exclude.has(o.item.id)) continue;
    if (o.bb.x0 > b.x1 + 8 || o.bb.x1 < b.x0 - 8 || o.bb.y0 > b.y1 + 8 || o.bb.y1 < b.y0 - 8) continue;
    const g = polyGap(fp, o.fp);
    if (!best || g < best.gap) best = { gap: g, label: tag(o.item) };
  }
  return best;
}

function commonChecks(ctx: Ctx, ev: Eval, corridor: ReturnType<typeof corridorCheck>, exclude: Set<Id>): Check[] {
  const out: Check[] = [];
  if (corridor.min !== null) out.push({ status: 'pass', text: `Corridor stays ${m(corridor.min)}` });
  out.push(ev.hits.length
    ? { status: 'warn', text: `Access zone overlaps ${ev.hits.slice(0, 3).join(', ')}` }
    : { status: 'pass', text: 'Access zone clear' });
  const nn = nearestNeighbour(ctx, ev.fp, exclude);
  if (nn) out.push({ status: 'info', text: `Nearest neighbour ${m(nn.gap)} (${nn.label})` });
  return out;
}

const scoreOf = (cost: number) => Math.max(1, Math.min(100, Math.round(100 / (1 + Math.max(0, cost) / 4))));

let seq = 0;
const pid = () => `pp_${Date.now().toString(36)}_${(seq++).toString(36)}`;
const newItemId = () => `it_${Math.random().toString(36).slice(2, 9)}`;

function proposal(title: string, ops: Op[], ghostItems: Item[], cost: number, checks: Check[], focusIds: Id[]): PlanProposal {
  const feasible = !checks.some(c => c.status === 'fail');
  return { id: pid(), title, ops, ghostItems, score: feasible ? scoreOf(cost) : 0, facts: checks.map(c => c.text), checks, feasible, focusIds };
}

// ---------------------------------------------------------------- flow estimate

/** Straight-line travel between pick-up points, metres per day. Used to rank; routes confirm. */
function flowEstimate(p: Project, flowIds: Set<Id>, override?: Map<Id, Item>): number {
  const byId = new Map(p.items.map(i => [i.id, override?.get(i.id) ?? i]));
  let total = 0;
  for (const f of p.flows) {
    if (!flowIds.has(f.id)) continue;
    const steps = f.steps.map(s => byId.get(s.itemId)).filter((x): x is Item => !!x);
    let len = 0;
    for (let i = 1; i < steps.length; i++) {
      const a = portPoint(steps[i - 1]), b = portPoint(steps[i]);
      len += Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
    }
    total += len * f.batchesPerDay;
  }
  return total;
}

function routedPerDay(p: Project, flowIds: Set<Id>): { perDay: number; blocked: number } {
  let perDay = 0, blocked = 0;
  for (const r of routeFlows(p)) if (flowIds.has(r.flowId)) { perDay += r.perDay; blocked += r.blockedCount; }
  return { perDay, blocked };
}

const flowsUsing = (p: Project, id: Id) => p.flows.filter(f => f.steps.some(s => s.itemId === id));

// ---------------------------------------------------------------- placement

const PREFIX: Record<Category, string> = { machine: 'M', bench: 'A', jig: 'J', robot: 'R', storage: 'H', cabinet: 'V', transport: 'P', utility: 'U', safety: 'K', generic: 'G', product: 'F' };

function nextLabel(p: Project, cat: Category): string {
  const pre = PREFIX[cat] ?? 'G';
  let n = 0;
  for (const i of p.items) { const mm = new RegExp(`^${pre}(\\d+)$`).exec(i.label); if (mm) n = Math.max(n, +mm[1]); }
  return `${pre}${n + 1}`;
}

function accessText(c: Clearance): string {
  const v = [c.front, c.back, c.left, c.right];
  const max = Math.max(...v);
  if (max <= 0) return 'no access space';
  if (v.every(x => Math.abs(x - max) < 1e-6)) return `${m1(max)} m access all round`;
  if (c.back === 0 && c.left === 0 && c.right === 0) return `${m1(c.front)} m front access`;
  return `up to ${m1(max)} m access`;
}

/** Largest axis-aligned free rectangle (cells of STEP) whose cells pass `inRegion`. */
function largestFree(ctx: Ctx, inRegion: (pt: Vec2) => boolean): { w: number; h: number } {
  const nx = Math.floor(ctx.W / STEP), ny = Math.floor(ctx.D / STEP);
  const blockers = [...ctx.obs.map(o => ({ poly: o.fp, bb: o.bb })), ...ctx.walls, ...ctx.hard, ...ctx.openings];
  const heights: number[] = Array.from({ length: nx }, () => 0);
  let best = { w: 0, h: 0, a: 0 };
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const pt = { x: (i + 0.5) * STEP, y: (j + 0.5) * STEP };
      let free = inRegion(pt);
      if (free) for (const bl of blockers) {
        if (pt.x < bl.bb.x0 || pt.x > bl.bb.x1 || pt.y < bl.bb.y0 || pt.y > bl.bb.y1) continue;
        if (pointInPoly(pt, bl.poly)) { free = false; break; }
      }
      heights[i] = free ? heights[i] + 1 : 0;
    }
    // Largest rectangle in histogram.
    const stack: number[] = [];
    for (let i = 0; i <= nx; i++) {
      const h = i === nx ? 0 : heights[i];
      while (stack.length && heights[stack[stack.length - 1]] >= h) {
        const top = stack.pop()!;
        const width = stack.length ? i - stack[stack.length - 1] - 1 : i;
        const a = heights[top] * width;
        if (a > best.a) best = { w: width * STEP, h: heights[top] * STEP, a };
      }
      stack.push(i);
    }
  }
  return best.w >= best.h ? { w: best.w, h: best.h } : { w: best.h, h: best.w };
}

interface PlaceSpec { asset: AssetDef; size: { w: number; d: number }; target?: TargetGeom; within: boolean; exclude: Set<Id>; minCorridor?: number }

function placementBase(p: Project, spec: PlaceSpec): Item {
  const overridden = spec.size.w !== spec.asset.size.w || spec.size.d !== spec.asset.size.d;
  return {
    id: newItemId(), assetId: spec.asset.id, label: nextLabel(p, spec.asset.category), name: spec.asset.name,
    position: { x: 0, y: 0 }, rotation: 0, elevation: 0,
    size: { w: spec.size.w, d: spec.size.d, h: spec.asset.size.h }, color: spec.asset.color, props: {},
    provenance: overridden ? { source: 'user', note: 'Size from assistant request' } : { ...spec.asset.provenance },
  };
}

function placementSearch(ctx: Ctx, spec: PlaceSpec, base: Item, first = false): Cand[] {
  const t = spec.target;
  return search(ctx, {
    base, exclude: spec.exclude, rotations: ROTS, first,
    accept: spec.within && t ? (_c, ev) => area(ev.fp, t.poly) >= polygonArea(ev.fp) - 1e-3 : undefined,
    cost: (c, ev) => {
      const rotPen = c.rotation === 0 ? 0 : 0.15;
      const z = zoneAt(ctx.p, c.position);
      // Separate rooms (office, plant room) are a poor home for production equipment unless asked for.
      const roomPen = z?.kind === 'room' && z.id !== t?.zone?.id ? 2 : 0;
      if (t) {
        const gap = polyGap(ev.fp, t.poly);
        if (!spec.within && gap > NEAR) return null;
        return { cost: gap + 3 * ev.penalty + rotPen + roomPen + 0.05 * dist(c.position, t.centre), gap };
      }
      return { cost: 3 * ev.penalty + (z?.kind === 'work' ? 0 : 1.5) + rotPen + roomPen + 0.02 * dist(c.position, { x: ctx.W / 2, y: ctx.D / 2 }), gap: 0 };
    },
  });
}

/** Part of the hall a point is in, for telling apart options in the same zone: "north-west", "centre". */
function hallPart(at: Vec2, p: Project): string {
  const ns = at.y < p.hall.depth / 3 ? 'north' : at.y > (2 * p.hall.depth) / 3 ? 'south' : '';
  const ew = at.x < p.hall.width / 3 ? 'west' : at.x > (2 * p.hall.width) / 3 ? 'east' : '';
  return ns && ew ? `${ns}-${ew}` : ns || ew || 'centre';
}

/**
 * Alternatives a user can tell apart: one that matches another in title and checks and stands within a metre of it
 * is dropped; titles that still collide get the part of the hall, and letters only when even that collides.
 */
function distinct(list: PlanProposal[], p: Project): PlanProposal[] {
  const at = (pr: PlanProposal) => pr.ghostItems[0]?.position;
  const sameChecks = (a: PlanProposal, b: PlanProposal) => a.checks.map(c => `${c.status}:${c.text}`).join('|') === b.checks.map(c => `${c.status}:${c.text}`).join('|');
  const kept: PlanProposal[] = [];
  for (const pr of list) {
    const twin = kept.find(k => k.title === pr.title && sameChecks(k, pr) && (!at(k) || !at(pr) || Math.hypot(at(k)!.x - at(pr)!.x, at(k)!.y - at(pr)!.y) < 1));
    if (!twin) kept.push(pr);
  }
  const clash = (xs: PlanProposal[]) => new Set(xs.map(x => x.title)).size < xs.length;
  if (!clash(kept)) return kept;
  const placed = kept.map(pr => (kept.filter(k => k.title === pr.title).length > 1 && at(pr) ? { ...pr, title: `${pr.title}, ${hallPart(at(pr)!, p)}` } : pr));
  return clash(placed) ? placed.map((pr, k) => ({ ...pr, title: `${'ABCDEF'[k]} · ${pr.title}` })) : placed;
}

function proposePlace(p: Project, intent: Extract<Intent, { kind: 'place' }>): PlanResult {
  const ctx = buildCtx(p);
  const asset = knownAssets(p).find(a => a.id === intent.assetId) ?? getAsset(intent.assetId, p.library);
  if (!asset) return { proposals: [], infeasible: { reason: 'That equipment is not in the catalog.', suggestions: [] } };
  const size = intent.size ?? { w: asset.size.w, d: asset.size.d };
  const target = targetGeom(p, intent.target);
  const spec: PlaceSpec = { asset, size, target, within: !!intent.within, exclude: new Set(), minCorridor: intent.minCorridor };
  const base = placementBase(p, spec);
  const cands = placementSearch(ctx, spec, base);
  const picked = pickDiverse(ctx, cands, c => [{ t: 'addItems', items: [c.item] }], 3, intent.minCorridor);

  if (picked.length) {
    const options = picked.map(({ c, ops, corridor }) => {
      const z = zoneAt(p, c.item.position);
      const checks = commonChecks(ctx, c.ev, corridor, new Set());
      if (target) checks.splice(2, 0, { status: 'info', text: c.gap < 1e-3 && target.zone ? `Inside ${target.name}` : `${m(c.gap)} from ${target.name}` });
      const turned = c.item.rotation ? `, turned ${c.item.rotation}°` : '';
      return proposal(`${z ? z.name : 'Open floor'}${turned}`, ops, [c.item], c.cost, checks, intent.target?.kind === 'item' ? [intent.target.id] : []);
    });
    return { proposals: distinct(options, p) };
  }

  // Nothing fits: explain with measured free space and offer concrete alternatives.
  const cl = plannerClearance(base, p);
  const region = target
    ? (pt: Vec2) => (spec.within ? pointInPoly(pt, target.poly) : polyGap([pt, { x: pt.x + 1e-3, y: pt.y }, { x: pt.x, y: pt.y + 1e-3 }], target.poly) <= NEAR)
    : () => true;
  const free = largestFree(ctx, region);
  const where = target ? `${spec.within ? 'in' : 'near'} ${target.name}` : 'in the hall';
  const what = asset.name.toLowerCase();
  const reason = `Largest free area ${where} is ${m1(free.w)} × ${m1(free.h)} m; the ${what} needs ${m1(size.w)} × ${m1(size.d)} m plus ${accessText(cl)}.`;
  const suggestions: string[] = [];
  const whereCmd = target ? ` ${spec.within ? 'in' : 'near'} ${target.name}` : '';

  // 1. A smaller asset of the same kind that fits here.
  const smaller = knownAssets(p)
    .filter(a => a.category === asset.category && a.id !== asset.id && a.size.w * a.size.d < size.w * size.d)
    .sort((a, b) => b.size.w * b.size.d - a.size.w * a.size.d);
  for (const a of smaller) {
    const s2: PlaceSpec = { ...spec, asset: a, size: { w: a.size.w, d: a.size.d } };
    if (placementSearch(ctx, s2, placementBase(p, s2), true).length) suggestions.push(`Fit a ${a.name.toLowerCase()}${whereCmd}`);
    if (suggestions.length >= 2) break;
  }
  if (intent.size && (intent.size.w !== asset.size.w || intent.size.d !== asset.size.d) && asset.size.w * asset.size.d < size.w * size.d) {
    const s2: PlaceSpec = { ...spec, size: { w: asset.size.w, d: asset.size.d } };
    if (placementSearch(ctx, s2, placementBase(p, s2), true).length) suggestions.unshift(`Fit a ${what}${whereCmd}`);
  }
  // 2. Somewhere else in the hall.
  if (target) {
    const anywhere = placementSearch(ctx, { ...spec, target: undefined, within: false }, base);
    const z = anywhere[0] && zoneAt(p, anywhere[0].item.position);
    if (z) suggestions.push(`Fit a ${intent.size ? `${m1(size.w)} x ${m1(size.d)} m ` : ''}${what} in ${z.name}`);
  }
  // 3. One item that, moved away, frees enough room.
  if (target && suggestions.length < 3) {
    const near = ctx.obs
      .filter(o => !o.item.locked && polyGap(o.fp, target.poly) <= NEAR)
      .sort((a, b) => polyGap(a.fp, target.poly) - polyGap(b.fp, target.poly))
      .slice(0, 6);
    for (const o of near) {
      const ctx2 = buildCtx({ ...p, items: p.items.filter(i => i.id !== o.item.id) });
      if (placementSearch(ctx2, spec, base, true).length) { suggestions.push(`Move ${tag(o.item)}`); break; }
    }
  }
  return { proposals: [], infeasible: { reason, suggestions } };
}

// ---------------------------------------------------------------- move / relocate

/** Compass side of `p` seen from `from` (plan y grows southwards). */
function sideOf(p: Vec2, from: Vec2): string {
  const dx = p.x - from.x, dy = p.y - from.y;
  return Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 'east' : 'west') : (dy >= 0 ? 'south' : 'north');
}

function proposeMove(p: Project, item: Item, targetRef: TargetRef | undefined, titleFor?: (c: Cand, t?: TargetGeom) => string, avoid?: Region): PlanResult {
  if (item.locked) return { proposals: [], infeasible: { reason: `${tag(item)} is locked.`, suggestions: [] } };
  const ctx = buildCtx(p);
  const target = targetGeom(p, targetRef);
  const exclude = new Set([item.id]);
  const flowIds = new Set(flowsUsing(p, item.id).map(f => f.id));
  const before = flowIds.size ? flowEstimate(p, flowIds) : 0;
  const cands = search(ctx, {
    base: item, exclude, rotations: [item.rotation, item.rotation + 90, item.rotation + 180, item.rotation + 270],
    accept: avoid ? (_c, ev) => !polysOverlap(ev.cl, avoid.poly) : undefined,
    cost: (c, ev) => {
      const moved = dist(c.position, item.position);
      if (moved < 0.3 && c.rotation === norm360(item.rotation)) return null;
      const rotPen = c.rotation === norm360(item.rotation) ? 0 : 0.3;
      const flow = flowIds.size ? (flowEstimate(p, flowIds, new Map([[item.id, c]])) - before) / 100 : 0;
      if (target) {
        const gap = polyGap(ev.fp, target.poly);
        if (gap > NEAR) return null;
        return { cost: gap + 3 * ev.penalty + rotPen + flow + 0.05 * dist(c.position, target.centre), gap };
      }
      if (!avoid && moved < DIVERSE) return null;
      return { cost: 0.5 * moved + 3 * ev.penalty + rotPen + flow, gap: 0 };
    },
  });
  const picked = pickDiverse(ctx, cands, c => [{ t: 'updateItems', patches: [{ id: item.id, patch: { position: c.item.position, rotation: c.item.rotation } }] }], 6);
  if (!picked.length) {
    const reason = target
      ? `No free spot within ${NEAR} m of ${target.name} fits ${tag(item)} (${m1(item.size.w)} × ${m1(item.size.d)} m) with its access zone.`
      : `No free spot fits ${tag(item)} (${m1(item.size.w)} × ${m1(item.size.d)} m) without breaking a constraint.`;
    return { proposals: [], infeasible: { reason, suggestions: ['What blocks the corridor?'] } };
  }
  const routedBefore = flowIds.size ? routedPerDay(p, flowIds) : null;
  return {
    proposals: picked.map(({ c, ops, after, corridor }) => {
      const checks = commonChecks(ctx, c.ev, corridor, exclude);
      checks.splice(2, 0, { status: 'info', text: `Moves ${m(dist(c.item.position, item.position))}` });
      if (target) checks.splice(2, 0, { status: 'info', text: `${m(c.gap)} from ${target.name}` });
      if (routedBefore) {
        const r = routedPerDay(after, flowIds);
        const diff = r.perDay - routedBefore.perDay;
        checks.push({ status: r.blocked > routedBefore.blocked ? 'fail' : diff <= 0.5 ? 'pass' : 'warn', text: r.blocked > routedBefore.blocked ? 'Blocks a material route' : `Flow travel ${Math.round(routedBefore.perDay)} → ${Math.round(r.perDay)} m/day` });
      }
      const z = zoneAt(p, c.item.position);
      const turned = c.item.rotation !== norm360(item.rotation) ? `, turned ${c.item.rotation}°` : '';
      const title = titleFor ? titleFor(c, target) : target ? `${tag(item)} ${sideOf(c.item.position, target.centre)} of ${target.name}${turned}` : `Move ${tag(item)} to ${z ? z.name : 'open floor'}${turned}`;
      return proposal(title, ops, [c.item], c.cost, checks, [item.id]);
    }).filter((pr, _k, all) => pr.feasible || !all.some(x => x.feasible)).slice(0, 3),
  };
}

// ---------------------------------------------------------------- rotate

function proposeRotate(p: Project, item: Item, angle: number): PlanResult {
  if (item.locked) return { proposals: [], infeasible: { reason: `${tag(item)} is locked.`, suggestions: [] } };
  const ctx = buildCtx(p);
  const rot = norm360(item.rotation + angle);
  const exclude = new Set([item.id]);
  const cand: Item = { ...item, rotation: rot };
  const ev = evaluate(ctx, cand, exclude);
  const ops: Op[] = [{ t: 'updateItems', patches: [{ id: item.id, patch: { rotation: rot } }] }];
  const out: PlanProposal[] = [];
  if (!ev.fail) {
    const corridor = corridorCheck(ctx, run(p, ops));
    if (corridor.ok) return { proposals: [proposal(`Rotate ${tag(item)} to ${rot}°`, ops, [cand], 3 * ev.penalty, commonChecks(ctx, ev, corridor, exclude), [item.id])] };
  }
  out.push(proposal(`Rotate ${tag(item)} in place`, ops, [cand], 99, [{ status: 'fail', text: ev.fail ?? 'Corridor too narrow' }], [item.id]));
  // Nudge: the same rotation with the smallest shift that passes every hard constraint.
  const cands = search(ctx, {
    base: item, exclude, rotations: [rot],
    box: { x0: item.position.x - 2, y0: item.position.y - 2, x1: item.position.x + 2, y1: item.position.y + 2 },
    cost: (c, e) => ({ cost: dist(c.position, item.position) + 3 * e.penalty, gap: 0 }),
  });
  const picked = pickDiverse(ctx, cands, c => [{ t: 'updateItems', patches: [{ id: item.id, patch: { position: c.item.position, rotation: rot } }] }], 2);
  for (const { c, ops: o2, corridor } of picked) {
    const checks = commonChecks(ctx, c.ev, corridor, exclude);
    out.push(proposal(`Rotate ${tag(item)} and shift ${m(dist(c.item.position, item.position))}`, o2, [c.item], c.cost, checks, [item.id]));
  }
  return { proposals: out };
}

// ---------------------------------------------------------------- align

function proposeAlign(p: Project, ids: Id[]): PlanResult {
  const items = ids.map(id => p.items.find(i => i.id === id)).filter((x): x is Item => !!x);
  if (items.length < 2) return { proposals: [], infeasible: { reason: 'Name at least two items to align.', suggestions: [] } };
  const locked = items.find(i => i.locked);
  if (locked) return { proposals: [], infeasible: { reason: `${tag(locked)} is locked.`, suggestions: [] } };
  const ctx = buildCtx(p);
  const xs = items.map(i => i.position.x), ys = items.map(i => i.position.y);
  const horizontalRow = Math.max(...xs) - Math.min(...xs) >= Math.max(...ys) - Math.min(...ys);
  const anchor = items[0];
  const ab = bounds(footprint(anchor));
  const axis = horizontalRow ? 'y' : 'x';
  const half = (i: Item) => { const b = bounds(footprint(i)); return axis === 'y' ? (b.y1 - b.y0) / 2 : (b.x1 - b.x0) / 2; };
  const modes: { title: string; at: (i: Item) => number }[] = horizontalRow
    ? [
        { title: `Centre line of ${tag(anchor)}`, at: () => anchor.position.y },
        { title: `Top edges with ${tag(anchor)}`, at: i => ab.y0 + half(i) },
        { title: `Bottom edges with ${tag(anchor)}`, at: i => ab.y1 - half(i) },
      ]
    : [
        { title: `Centre line of ${tag(anchor)}`, at: () => anchor.position.x },
        { title: `Left edges with ${tag(anchor)}`, at: i => ab.x0 + half(i) },
        { title: `Right edges with ${tag(anchor)}`, at: i => ab.x1 - half(i) },
      ];
  const moved = new Set(items.map(i => i.id));
  const out: PlanProposal[] = [];
  for (const mode of modes) {
    const next = items.map(i => ({ ...i, position: axis === 'y' ? { x: i.position.x, y: +mode.at(i).toFixed(3) } : { x: +mode.at(i).toFixed(3), y: i.position.y } }));
    const changed = next.filter((n, k) => dist(n.position, items[k].position) > 1e-3);
    if (!changed.length) continue;
    const checks: Check[] = [];
    let penalty = 0;
    const hits: string[] = [];
    next.forEach((n, k) => {
      const others = next.filter((_, j) => j !== k).map(o => obstacle(o, p));
      const ev = evaluate(ctx, n, moved, others);
      if (ev.fail) checks.push({ status: 'fail', text: `${tag(n)}: ${ev.fail}` });
      penalty += ev.penalty;
      hits.push(...ev.hits);
    });
    const ops: Op[] = [{ t: 'updateItems', patches: changed.map(n => ({ id: n.id, patch: { position: n.position } })) }];
    const corridor = corridorCheck(ctx, run(p, ops));
    if (!corridor.ok) checks.push({ status: 'fail', text: 'Corridor too narrow' });
    if (!checks.length) {
      if (corridor.min !== null) checks.push({ status: 'pass', text: `Corridor stays ${m(corridor.min)}` });
      checks.push(hits.length ? { status: 'warn', text: `Access zone overlaps ${[...new Set(hits)].slice(0, 3).join(', ')}` } : { status: 'pass', text: 'Access zone clear' });
    }
    const shift = Math.max(...next.map((n, k) => dist(n.position, items[k].position)));
    checks.push({ status: 'info', text: `Largest shift ${m(shift)}` });
    out.push(proposal(mode.title, ops, changed, shift + 3 * penalty, checks, items.map(i => i.id)));
  }
  out.sort((a, b) => Number(b.feasible) - Number(a.feasible) || b.score - a.score);
  if (!out.length) return { proposals: [], infeasible: { reason: 'These items are already aligned.', suggestions: [] } };
  return { proposals: out };
}

// ---------------------------------------------------------------- delete

function proposeDelete(p: Project, ids: Id[]): PlanResult {
  const items = ids.map(id => p.items.find(i => i.id === id)).filter((x): x is Item => !!x);
  const set = new Set(items.map(i => i.id));
  const checks: Check[] = [];
  const freed = items.reduce((s, i) => s + i.size.w * i.size.d, 0);
  checks.push({ status: 'info', text: `Frees ${freed.toFixed(1)} m² of floor` });
  const ops: Op[] = [{ t: 'removeItems', ids: [...set] }];
  const touched = p.flows.filter(f => f.steps.some(s => set.has(s.itemId)));
  for (const f of touched) {
    const steps = f.steps.filter(s => set.has(s.itemId)).map(s => s.op.toLowerCase());
    checks.push({ status: 'warn', text: `Drops ${steps.join(', ')} from ${f.name}` });
  }
  if (touched.length) ops.push({ t: 'setFlows', flows: p.flows.map(f => (touched.includes(f) ? { ...f, steps: f.steps.filter(s => !set.has(s.itemId)) } : f)) });
  const locked = items.filter(i => i.locked);
  for (const l of locked) checks.push({ status: 'fail', text: `${tag(l)} is locked` });
  return { proposals: [proposal(`Remove ${items.map(tag).join(', ')}`, ops, [], 0, checks, items.map(i => i.id))] };
}

// ---------------------------------------------------------------- corridor report

function proposeCorridor(p: Project, zoneId?: Id): PlanResult {
  const zones = p.zones.filter(z => z.kind === 'corridor' && (!zoneId || z.id === zoneId));
  const out: PlanProposal[] = [];
  const ctx = buildCtx(p);
  for (const z of zones) {
    const w = corridorWidth(p, z);
    const zb = bounds(z.polygon);
    const checks: Check[] = [{ status: w.ok ? 'pass' : 'fail', text: `Narrowest point ${m(w.min)}${w.required ? ` (needs ${m(w.required)})` : ''}` }];
    const blockers: Item[] = [];
    const access: string[] = [];
    for (const o of ctx.obs) {
      if (touch(o.bb, zb) && area(z.polygon, o.fp) > 1e-3) { blockers.push(o.item); checks.push({ status: 'fail', text: `${tag(o.item)} blocks ${area(z.polygon, o.fp).toFixed(2)} m²` }); }
      else if (touch(o.clb, zb) && area(z.polygon, o.cl) > 1e-3) access.push(tag(o.item));
    }
    if (!blockers.length) checks.push({ status: 'pass', text: 'Unobstructed' });
    if (access.length) checks.push({ status: 'info', text: `Access zones of ${access.slice(0, 5).join(', ')}${access.length > 5 ? ` and ${access.length - 5} more` : ''} reach into it` });
    out.push({ ...proposal(z.name, [], [], 0, checks, blockers.map(b => b.id)), score: w.ok ? 100 : 0 });
    const region: Region = { name: z.name, poly: z.polygon, bb: zb };
    for (const b of blockers.slice(0, 3)) {
      const r = proposeMove(p, b, undefined, () => `Move ${tag(b)} out of ${z.name}`, region);
      if (r.proposals[0]) out.push(r.proposals[0]);
    }
  }
  return { proposals: out };
}

// ---------------------------------------------------------------- shorten flow

interface FlowMove { title: string; items: Item[]; est: number }

function proposeFlow(p: Project, flowId?: Id): PlanResult {
  const flows = p.flows.filter(f => !flowId || f.id === flowId);
  if (!flows.length) return { proposals: [], infeasible: { reason: 'This layout has no material flows.', suggestions: [] } };
  const ctx = buildCtx(p);
  const flowIds = new Set(flows.map(f => f.id));
  const before = flowEstimate(p, flowIds);
  const byId = new Map(p.items.map(i => [i.id, i]));
  const stations = [...new Set(flows.flatMap(f => f.steps.map(s => s.itemId)))].map(id => byId.get(id)).filter((x): x is Item => !!x && !x.locked);
  const moves: FlowMove[] = [];
  const fpArea = (i: Item) => i.size.w * i.size.d;

  // Pairwise swaps of stations of a similar size.
  for (let a = 0; a < stations.length; a++) for (let b = a + 1; b < stations.length; b++) {
    const A = stations[a], B = stations[b];
    if (Math.abs(fpArea(A) - fpArea(B)) / Math.max(fpArea(A), fpArea(B)) > 0.35) continue;
    const A2: Item = { ...A, position: B.position, rotation: B.rotation };
    const B2: Item = { ...B, position: A.position, rotation: A.rotation };
    const est = flowEstimate(p, flowIds, new Map([[A.id, A2], [B.id, B2]]));
    if (est >= before - 1) continue;
    const ex = new Set([A.id, B.id]);
    if (evaluate(ctx, A2, ex, [obstacle(B2, p)]).fail || evaluate(ctx, B2, ex, [obstacle(A2, p)]).fail) continue;
    moves.push({ title: `Swap ${tag(A)} and ${tag(B)}`, items: [A2, B2], est });
  }

  // Relocate one station towards the stations it exchanges material with.
  for (const s of stations) {
    let wx = 0, wy = 0, wsum = 0;
    for (const f of flows) f.steps.forEach((st, k) => {
      if (st.itemId !== s.id) return;
      for (const nb of [f.steps[k - 1], f.steps[k + 1]]) {
        const it = nb && byId.get(nb.itemId);
        if (!it || it.id === s.id) continue;
        wx += it.position.x * f.batchesPerDay; wy += it.position.y * f.batchesPerDay; wsum += f.batchesPerDay;
      }
    });
    if (!wsum) continue;
    const ideal = { x: wx / wsum, y: wy / wsum };
    const R = 4;
    const cands = search(ctx, {
      base: s, exclude: new Set([s.id]), rotations: [s.rotation, s.rotation + 90, s.rotation + 180, s.rotation + 270],
      box: { x0: ideal.x - R, y0: ideal.y - R, x1: ideal.x + R, y1: ideal.y + R },
      cost: (c, ev) => {
        if (dist(c.position, s.position) < 1) return null;
        const est = flowEstimate(p, flowIds, new Map([[s.id, c]]));
        if (est >= before - 1) return null;
        return { cost: est + 50 * ev.penalty, gap: est };
      },
    });
    const seen: Item[] = [];
    for (const c of cands) {
      if (seen.length >= 2) break;
      if (seen.some(q => dist(q.position, c.item.position) < DIVERSE)) continue;
      seen.push(c.item);
      let near: Item | undefined, nd = Infinity;
      for (const o of p.items) { if (o.id === s.id) continue; const d = dist(o.position, c.item.position); if (d < nd) { nd = d; near = o; } }
      moves.push({ title: `Move ${tag(s)}${near ? ` beside ${tag(near)}` : ''}`, items: [c.item], est: c.gap });
    }
  }

  moves.sort((a, b) => a.est - b.est);
  const routedBefore = routedPerDay(p, flowIds);
  const verified: { mv: FlowMove; ops: Op[]; after: Project; real: number; corridor: ReturnType<typeof corridorCheck> }[] = [];
  const usedKeys = new Set<string>();
  for (const mv of moves.slice(0, 10)) {
    const key = mv.items.map(i => i.id).sort().join('|');
    if (usedKeys.has(key)) continue;
    const ops: Op[] = [{ t: 'updateItems', patches: mv.items.map(i => ({ id: i.id, patch: { position: i.position, rotation: i.rotation } })) }];
    const after = run(p, ops);
    const corridor = corridorCheck(ctx, after);
    if (!corridor.ok) continue;
    const r = routedPerDay(after, flowIds);
    if (r.blocked > routedBefore.blocked || r.perDay >= routedBefore.perDay - 0.5) continue;
    usedKeys.add(key);
    verified.push({ mv, ops, after, real: r.perDay, corridor });
  }
  verified.sort((a, b) => a.real - b.real);
  const top = verified.slice(0, 3);
  if (!top.length) {
    return { proposals: [], infeasible: { reason: 'No swap or move shortens the flow within constraints.', suggestions: ['What blocks the corridor?'] } };
  }
  return {
    proposals: top.map(({ mv, ops, real, corridor }) => {
      const pct = routedBefore.perDay > 0 ? ((routedBefore.perDay - real) / routedBefore.perDay) * 100 : 0;
      const checks: Check[] = [{ status: 'pass', text: `Flow travel ${Math.round(routedBefore.perDay)} → ${Math.round(real)} m/day (−${pct.toFixed(0)}%)` }];
      const moved = new Set(mv.items.map(i => i.id));
      let hits: string[] = [];
      for (const it of mv.items) {
        const others = mv.items.filter(o => o !== it).map(o => obstacle(o, p));
        hits = hits.concat(evaluate(ctx, it, moved, others).hits);
      }
      if (corridor.min !== null) checks.push({ status: 'pass', text: `Corridor stays ${m(corridor.min)}` });
      checks.push(hits.length ? { status: 'warn', text: `Access zone overlaps ${[...new Set(hits)].slice(0, 3).join(', ')}` } : { status: 'pass', text: 'Access zone clear' });
      const pctCost = Math.max(0, 25 - pct);
      return proposal(mv.title, ops, mv.items, pctCost / 2 + hits.length, checks, mv.items.map(i => i.id));
    }),
  };
}

// ---------------------------------------------------------------- entry point

/** Checks for items an action moves, turns or adds: hard constraints fail, the corridor and access zones are reported. */
function checkChanged(p: Project, ctx: Ctx, next: Item[], ops: Op[], exclude: Set<Id>): { checks: Check[]; penalty: number } {
  const checks: Check[] = [];
  let penalty = 0;
  const hits: string[] = [];
  next.forEach((n, k) => {
    const others = next.filter((_, j) => j !== k).map(o => obstacle(o, p));
    const ev = evaluate(ctx, n, exclude, others);
    if (ev.fail) checks.push({ status: 'fail', text: `${tag(n)}: ${ev.fail}` });
    penalty += ev.penalty;
    hits.push(...ev.hits);
  });
  const corridor = corridorCheck(ctx, run(p, ops));
  if (!corridor.ok) checks.push({ status: 'fail', text: 'Corridor too narrow' });
  if (!checks.length) {
    if (corridor.min !== null) checks.push({ status: 'pass', text: `Corridor stays ${m(corridor.min)}` });
    checks.push(hits.length ? { status: 'warn', text: `Access zone overlaps ${[...new Set(hits)].slice(0, 3).join(', ')}` } : { status: 'pass', text: 'Access zone clear' });
  }
  return { checks, penalty };
}

// ---------------------------------------------------------------- duplicate

function proposeDuplicate(p: Project, ids: Id[]): PlanResult {
  const a = duplicateAction(p, ids);
  if (!a) return { proposals: [], infeasible: { reason: 'That item is no longer in the layout.', suggestions: [] } };
  const src = ids.map(id => p.items.find(i => i.id === id)).filter((x): x is Item => !!x);
  const { checks, penalty } = checkChanged(p, buildCtx(p), a.items, a.ops, new Set());
  return { proposals: [proposal(`Copy ${src.map(tag).join(', ')} as ${a.items.map(tag).join(', ')}`, a.ops, a.items, penalty, checks, src.map(i => i.id))] };
}

// ---------------------------------------------------------------- tidy

const MOUNTED = (i: Item) => (i.elevation ?? 0) >= OVERHEAD;

/** Closest point of a polygon's outline to p. */
function closestOnPoly(pt: Vec2, poly: Vec2[]): Vec2 {
  let best = poly[0], bd = Infinity;
  for (let k = 0; k < poly.length; k++) {
    const a = poly[k], b = poly[(k + 1) % poly.length];
    const dx = b.x - a.x, dy = b.y - a.y, len2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / len2));
    const q = { x: a.x + dx * t, y: a.y + dy * t }, d = dist(pt, q);
    if (d < bd) { bd = d; best = q; }
  }
  return best;
}

/** Which items a tidy request means: named ones, the selection, the room around a single selected item, or a named room. */
function tidyTargets(p: Project, intent: Extract<Intent, { kind: 'tidy' }>, selection: Id[]): { items: Item[]; where?: string } {
  const byIds = (ids: Id[]) => ids.map(id => p.items.find(i => i.id === id)).filter((x): x is Item => !!x);
  if (intent.itemIds && intent.itemIds.length >= 2) return { items: byIds(intent.itemIds) };
  const inZone = (z: Zone) => p.items.filter(i => pointInPoly(i.position, z.polygon));
  if (intent.zoneId) {
    const z = p.zones.find(x => x.id === intent.zoneId);
    if (z) return { items: inZone(z), where: z.name };
  }
  const sel = byIds(selection);
  if (sel.length >= 2) return { items: sel };
  if (sel.length === 1) {
    const z = p.zones.find(x => x.kind !== 'corridor' && x.polygon.length >= 3 && pointInPoly(sel[0].position, x.polygon));
    if (z) return { items: inZone(z), where: z.name };
  }
  return { items: [] };
}

function proposeTidy(p: Project, intent: Extract<Intent, { kind: 'tidy' }>, selection: Id[]): PlanResult {
  const { items: all, where } = tidyTargets(p, intent, selection);
  const items = all.filter(i => !i.locked && !MOUNTED(i));
  const rooms = p.zones.filter(z => z.kind !== 'corridor' && z.polygon.length >= 3 && p.items.some(i => pointInPoly(i.position, z.polygon)));
  if (items.length < 2) {
    return { proposals: [], infeasible: {
      reason: all.length >= 2 ? 'Those items are locked.' : 'Select two or more items, or name a room.',
      suggestions: rooms.slice(0, 3).map(z => `Tidy ${z.name}`),
    } };
  }
  const ids = items.map(i => i.id);
  const ctx = buildCtx(p);
  const exclude = new Set(ids);
  const xs = items.map(i => i.position.x), ys = items.map(i => i.position.y);
  const alongX = Math.max(...xs) - Math.min(...xs) >= Math.max(...ys) - Math.min(...ys);
  const c = { x: xs.reduce((s, v) => s + v, 0) / xs.length, y: ys.reduce((s, v) => s + v, 0) / ys.length };

  // Face the nearest aisle: the front of an item (+y at 0°) turns towards the corridor side of the row.
  let face: number | null = null, aisle = '';
  let bestD = Infinity;
  for (const z of p.zones.filter(z => z.kind === 'corridor' && z.polygon.length >= 3)) {
    const q = closestOnPoly(c, z.polygon), d = dist(c, q);
    if (d >= bestD) continue;
    bestD = d; aisle = z.name;
    const side = alongX ? q.y - c.y : q.x - c.x;
    face = alongX ? (side >= 0 ? 0 : 180) : (side >= 0 ? 90 : 270);
  }

  const variant = (turn: number | null) => {
    const turned = turn === null ? p : { ...p, items: p.items.map(i => (exclude.has(i.id) ? { ...i, rotation: turn } : i)) };
    const lined = lineUpAction(turned, ids);
    const pos = new Map<Id, Vec2>();
    for (const op of lined?.ops ?? []) if (op.t === 'updateItems') for (const x of op.patches) if (x.patch.position) pos.set(x.id, x.patch.position);
    const patches: { id: Id; patch: Partial<Item> }[] = [];
    for (const i of items) {
      const patch: Partial<Item> = {};
      if (turn !== null && norm360(i.rotation) !== turn) patch.rotation = turn;
      const at = pos.get(i.id);
      if (at) patch.position = at;
      if (Object.keys(patch).length) patches.push({ id: i.id, patch });
    }
    return patches;
  };

  const out: PlanProposal[] = [];
  const seen = new Set<string>();
  const options: { title: string; turn: number | null }[] = [
    ...(face !== null ? [{ title: `Line up facing ${aisle || 'the aisle'}`, turn: face }] : []),
    { title: 'Line up, keep rotation', turn: null },
  ];
  for (const o of options) {
    const patches = variant(o.turn);
    const key = JSON.stringify(patches);
    if (!patches.length || seen.has(key)) continue;
    seen.add(key);
    const ops: Op[] = [{ t: 'updateItems', patches }];
    const next = items.map(i => { const x = patches.find(q => q.id === i.id); return x ? { ...i, ...x.patch } : i; });
    const changed = next.filter(n => patches.some(q => q.id === n.id));
    const { checks, penalty } = checkChanged(p, ctx, next, ops, exclude);
    const shift = Math.max(...next.map((n, k) => dist(n.position, items[k].position)));
    checks.push({ status: 'info', text: `${items.length} items${where ? ` in ${where}` : ''}, largest shift ${m(shift)}` });
    out.push(proposal(o.title, ops, changed, shift + 3 * penalty, checks, ids));
  }
  if (!out.length) return { proposals: [], infeasible: { reason: 'Already tidy.', suggestions: [] } };
  out.sort((a, b) => Number(b.feasible) - Number(a.feasible));
  return { proposals: out };
}

/** Planner options: the site climate for building proposals and the selection for "tidy this". */
export type PlanOptions = SiteOptions & { selection?: Id[] };

export function propose(intent: Intent, project: Project, opts: PlanOptions = {}): PlanResult {
  if (isSiteIntent(intent)) return proposeSite(intent, project, opts);
  const item = (id: Id) => project.items.find(i => i.id === id);
  switch (intent.kind) {
    case 'place': return proposePlace(project, intent);
    case 'move': {
      const it = item(intent.itemId);
      return it ? proposeMove(project, it, intent.target) : { proposals: [], infeasible: { reason: 'That item is no longer in the layout.', suggestions: [] } };
    }
    case 'rotate': {
      const it = item(intent.itemId);
      return it ? proposeRotate(project, it, intent.angle) : { proposals: [], infeasible: { reason: 'That item is no longer in the layout.', suggestions: [] } };
    }
    case 'align': return proposeAlign(project, intent.itemIds);
    case 'delete': return proposeDelete(project, intent.itemIds);
    case 'duplicate': return proposeDuplicate(project, intent.itemIds);
    case 'tidy': return proposeTidy(project, intent, opts.selection ?? []);
    case 'optimiseFlow': return proposeFlow(project, intent.flowId);
    case 'checkCorridor': return proposeCorridor(project, intent.zoneId);
    case 'unknown': return { proposals: [], infeasible: { reason: intent.reason, suggestions: intent.suggestions }, site: intent.site };
    default: return { proposals: [] };
  }
}
