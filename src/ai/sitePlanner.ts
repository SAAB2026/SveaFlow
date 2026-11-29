import type { Building, BuildingKind, ClimateSummary, Id, Opening, Project, SiteElement, SiteStop, Vec2, Wall } from '../core/types';
import { applyOp, type Op } from '../core/store';
import { bounds, dist, polysOverlap, rect } from '../core/geometry';
import { buildingFootprint, resolvedBuildings, toSite } from '../core/site';
import { routeSite, siteCrossings, STOP_OFFSET, type SiteLevel } from '../analysis/siteRoute';
import { gateExposure, openingNormal } from '../env/exposure';
import { buildingFromTemplate } from '../data/templates';
import { KIND_COLOR } from '../catalog/siteCatalog';
import type { Check, PlanProposal, PlanResult } from './planner';
import type { Intent, SiteTarget } from './parse';

// Site-scale planner. Building positions are searched on a 2 m grid in four rotations. Hard constraints come
// from geometry (inside the site, 4 m from other buildings, off roads, runways, paved areas and fences);
// the best candidates are then routed for real, and none may make a site route worse than it is today.

export interface SiteOptions { climate?: ClimateSummary | null }

const STEP = 2;          // grid step for building corners, m
const SPACING = 4;       // clear distance to other buildings, m
const NEAR = 30;         // "near" means within this gap, m
const EDGE = 1;          // keep off the site boundary, m
const MARGIN = 0.5;      // keep off road and paving edges, m
const DIVERSE = 8;       // proposals at least this far apart, m
const VERIFY = 10;       // candidates routed for real per request
const BAND: Record<string, number> = { road: 6, walkway: 2, runway: 45, taxiway: 18 };
const ROTS = [0, 90, 180, 270];
const RANK: Record<SiteLevel, number> = { ok: 0, tight: 1, blocked: 2 };

type Box = { x0: number; y0: number; x1: number; y1: number };

const norm360 = (r: number) => ((Math.round(r) % 360) + 360) % 360;
const r2 = (v: number) => Math.round(v * 100) / 100;
const boxGap = (a: Box, b: Box) => Math.hypot(Math.max(0, b.x0 - a.x1, a.x0 - b.x1), Math.max(0, b.y0 - a.y1, a.y0 - b.y1));
const ptBox = (p: Vec2, b: Box) => Math.hypot(Math.max(0, b.x0 - p.x, p.x - b.x1), Math.max(0, b.y0 - p.y, p.y - b.y1));
const inBox = (p: Vec2, b: Box) => p.x >= b.x0 && p.x <= b.x1 && p.y >= b.y0 && p.y <= b.y1;
const grow = (b: Box, d: number): Box => ({ x0: b.x0 - d, y0: b.y0 - d, x1: b.x1 + d, y1: b.y1 + d });
const centre = (b: Box): Vec2 => ({ x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 });
const boxPoly = (b: Box) => rect(b.x0, b.y0, b.x1, b.y1);

function segPt(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

const orient = (a: Vec2, b: Vec2, c: Vec2) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
function segSeg(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const o1 = orient(a, b, c), o2 = orient(a, b, d), o3 = orient(c, d, a), o4 = orient(c, d, b);
  return o1 !== o2 && o3 !== o4;
}

/** Distance from a segment to an axis-aligned box (0 when they touch). */
function segBox(a: Vec2, b: Vec2, box: Box): number {
  if (inBox(a, box) || inBox(b, box)) return 0;
  const c = [{ x: box.x0, y: box.y0 }, { x: box.x1, y: box.y0 }, { x: box.x1, y: box.y1 }, { x: box.x0, y: box.y1 }];
  for (let i = 0; i < 4; i++) if (segSeg(a, b, c[i], c[(i + 1) % 4])) return 0;
  return Math.min(ptBox(a, box), ptBox(b, box), ...c.map(q => segPt(q, a, b)));
}

const pathBox = (path: Vec2[], box: Box) => { let m = Infinity; for (let i = 1; i < path.length; i++) m = Math.min(m, segBox(path[i - 1], path[i], box)); return m; };
const pathPt = (path: Vec2[], p: Vec2) => { let m = Infinity; for (let i = 1; i < path.length; i++) m = Math.min(m, segPt(p, path[i - 1], path[i])); return m; };

function local(c: Vec2, deg: number) {
  const t = (deg * Math.PI) / 180, co = Math.cos(t), si = Math.sin(t);
  return (lx: number, ly: number): Vec2 => ({ x: c.x + lx * co + ly * si, y: c.y - lx * si + ly * co });
}

const KIND_NOUN: Partial<Record<BuildingKind, string>> = {
  paint: 'Paint shop', assembly: 'Assembly hall', warehouse: 'Warehouse', office: 'Office', workshop: 'Workshop', hangar: 'Hangar', composite: 'Composite shop',
};

/** Short name for titles: the kind ("Paint shop") when the full name is long and no other building shares the kind. */
function shortName(all: Building[], b: Building): string {
  const n = KIND_NOUN[b.kind];
  if (!n || b.name.length <= 14 || all.some(x => x.kind === b.kind && x.id !== b.id)) return b.name;
  return n;
}

const LETTERS = ['A', 'B', 'C'];
// Letters only when two titles would read the same.
const lettered = (list: PlanProposal[]) => (new Set(list.map(p => p.title)).size < list.length ? list.map((pr, k) => ({ ...pr, title: `${LETTERS[k]} · ${pr.title}` })) : list);

function sideOf(p: Vec2, from: Vec2): string {
  const dx = p.x - from.x, dy = p.y - from.y;
  return Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 'east' : 'west') : (dy >= 0 ? 'south' : 'north');
}

// ---------------------------------------------------------------- new buildings

function wall4(w: number, d: number, h: number): Wall[] {
  return [
    { id: 'w_n', a: { x: 0, y: 0 }, b: { x: w, y: 0 }, thickness: 0.25, height: h },
    { id: 'w_e', a: { x: w, y: 0 }, b: { x: w, y: d }, thickness: 0.25, height: h },
    { id: 'w_s', a: { x: w, y: d }, b: { x: 0, y: d }, thickness: 0.25, height: h },
    { id: 'w_w', a: { x: 0, y: d }, b: { x: 0, y: 0 }, thickness: 0.25, height: h },
  ];
}

/** A clear 40 × 32 m hangar with a 28 m door on its long side. */
function hangarBuilding(): Building {
  const W = 40, D = 32, H = 12;
  const base = buildingFromTemplate('blank', { x: 0, y: 0 });
  const openings: Opening[] = [
    { id: 'o_door', kind: 'gate', name: 'Hangar door 28 × 10 m', a: { x: 6, y: D }, b: { x: 34, y: D }, height: 10 },
    { id: 'o_staff', kind: 'door', name: 'Staff door', a: { x: 0, y: 4 }, b: { x: 0, y: 5 }, height: 2.1 },
  ];
  return {
    ...base, id: base.id.replace(/^b_blank/, 'b_hangar'), name: 'Hangar', kind: 'hangar', color: KIND_COLOR.hangar,
    doc: { hall: { width: W, depth: D, height: H, walls: wall4(W, D, H), openings }, zones: [], items: [], flows: [] },
  };
}

function newBuilding(p: Project, template: string): Building {
  const b = template === 'hangar' ? hangarBuilding() : buildingFromTemplate(template, { x: 0, y: 0 });
  const names = new Set(p.buildings.map(x => x.name));
  let name = b.name, n = 2;
  while (names.has(name)) name = `${b.name} ${n++}`;
  return { ...b, name };
}

// ---------------------------------------------------------------- context

interface Hard { id?: Id; bb: Box; hit: (b: Box) => boolean }
interface Ctx {
  p: Project;
  W: number; D: number;
  buildings: Building[];
  hards: Hard[];
  trees: SiteElement[];
  roads: { e: SiteElement; half: number }[];
  paved: { kind: SiteElement['kind']; near: (pt: Vec2) => number }[];
  climate: ClimateSummary | null;
  north: number;
  before: Summary;
}

function buildCtx(p: Project, opts: SiteOptions): Ctx {
  const hards: Hard[] = [];
  const trees: SiteElement[] = [];
  const roads: Ctx['roads'] = [];
  const paved: Ctx['paved'] = [];
  for (const e of p.site.elements) {
    if (e.kind in BAND && e.path?.length) {
      const half = (e.width ?? BAND[e.kind]) / 2;
      const path = e.path;
      hards.push({ bb: grow(bounds(path), half + MARGIN), hit: b => pathBox(path, b) < half + MARGIN });
      if (e.kind === 'road') roads.push({ e, half });
      if (e.kind !== 'walkway') paved.push({ kind: e.kind, near: pt => Math.max(0, pathPt(path, pt) - half) });
    } else if (e.kind === 'fence' && e.path?.length) {
      const path = e.path;
      hards.push({ bb: grow(bounds(path), 0.3), hit: b => pathBox(path, b) < 0.3 });
    } else if ((e.kind === 'parking' || e.kind === 'yard' || e.kind === 'apron') && e.polygon?.length) {
      const poly = e.polygon, bb = bounds(poly);
      hards.push({ bb, hit: b => polysOverlap(boxPoly(b), poly) });
      paved.push({ kind: e.kind, near: pt => ptBox(pt, bb) });
    } else if (e.position && (e.kind === 'gate' || e.kind === 'dock' || e.kind === 'compass')) {
      const r = e.kind === 'gate' ? (e.size?.w ?? 7) / 2 + MARGIN : e.kind === 'dock' ? Math.max(2, (e.size?.w ?? 4) / 2) : (e.size?.w ?? 30) / 2;
      const c = e.position;
      hards.push({ bb: grow({ x0: c.x, y0: c.y, x1: c.x, y1: c.y }, r), hit: b => ptBox(c, b) < r });
      if (e.kind === 'compass') paved.push({ kind: 'apron', near: pt => Math.max(0, dist(pt, c) - r) });
    } else if (e.position && (e.kind === 'container' || e.kind === 'pen')) {
      const w = e.size?.w ?? (e.kind === 'pen' ? 26 : 6.06), d = e.size?.d ?? (e.kind === 'pen' ? 32 : 2.44);
      const at = local(e.position, e.rotation ?? 0);
      const poly = e.kind === 'pen'
        ? [at(-w / 2 - 3, -d / 2 - 1), at(w / 2 + 3, -d / 2 - 1), at(w / 2 + 3, d / 2 + 8), at(-w / 2 - 3, d / 2 + 8)]
        : [at(-w / 2, -d / 2), at(w / 2, -d / 2), at(w / 2, d / 2), at(-w / 2, d / 2)];
      hards.push({ bb: bounds(poly), hit: b => polysOverlap(boxPoly(b), poly) });
    } else if (e.kind === 'tree' && e.position) trees.push(e);
  }
  const buildings = resolvedBuildings(p);
  for (const b of buildings) {
    const bb = bounds(buildingFootprint(b));
    hards.push({ id: b.id, bb: grow(bb, SPACING), hit: c => boxGap(c, bb) < SPACING - 1e-6 });
  }
  return {
    p, W: p.site.width, D: p.site.depth, buildings, hards, trees, roads, paved,
    climate: opts.climate ?? p.site.location?.climate ?? null,
    north: p.site.location?.northDeg ?? 0,
    before: summarise(p),
  };
}

/** First hard constraint the box breaks, ignoring one building. */
function blocked(ctx: Ctx, box: Box, exclude?: Id): boolean {
  if (box.x0 < EDGE - 1e-6 || box.y0 < EDGE - 1e-6 || box.x1 > ctx.W - EDGE + 1e-6 || box.y1 > ctx.D - EDGE + 1e-6) return true;
  for (const h of ctx.hards) {
    if (h.id && h.id === exclude) continue;
    if (h.bb.x0 >= box.x1 || box.x0 >= h.bb.x1 || h.bb.y0 >= box.y1 || box.y0 >= h.bb.y1) continue;
    if (h.hit(box)) return true;
  }
  return false;
}

const treesUnder = (ctx: Ctx, box: Box) => ctx.trees.filter(t => inBox(t.position!, grow(box, 1)));

// ---------------------------------------------------------------- routes

interface Summary { status: Map<Id, SiteLevel>; perDay: Map<Id, number>; vehicleM: number; crossings: number; level: SiteLevel }

function summarise(p: Project): Summary {
  const routes = routeSite(p);
  const status = new Map<Id, SiteLevel>(), perDay = new Map<Id, number>();
  let vehicleM = 0, level: SiteLevel = 'ok';
  for (const r of routes) {
    status.set(r.flowId, r.status);
    perDay.set(r.flowId, r.blocked ? Infinity : r.perDay);
    if (r.mover !== 'person' && !r.blocked) vehicleM += r.perDay;
    if (RANK[r.status] > RANK[level]) level = r.status;
  }
  return { status, perDay, vehicleM, crossings: siteCrossings(routes).length, level };
}

/** True when no route is worse than before (ok stays ok, tight never becomes blocked). */
const routesHold = (before: Summary, after: Summary) =>
  [...after.status].every(([id, s]) => RANK[s] <= RANK[before.status.get(id) ?? 'ok']);

// ---------------------------------------------------------------- building geometry

/** Box offsets of a building's footprint for each rotation, with its origin at (0,0). */
function offsets(b: Building, rot: number): Box {
  const bb = bounds(buildingFootprint({ ...b, origin: { x: 0, y: 0 }, rotation: rot }));
  return { x0: r2(bb.x0), y0: r2(bb.y0), x1: r2(bb.x1), y1: r2(bb.y1) };
}

const at = (b: Building, rot: number, box: Box): Building => {
  const off = offsets(b, rot);
  return { ...b, rotation: norm360(rot), origin: { x: r2(box.x0 - off.x0), y: r2(box.y0 - off.y0) } };
};

const boxOf = (b: Building): Box => { const bb = bounds(buildingFootprint(b)); return { x0: r2(bb.x0), y0: r2(bb.y0), x1: r2(bb.x1), y1: r2(bb.y1) }; };

function stopOf(b: Building, o: Opening): Vec2 {
  const n = openingNormal(o, b);
  const mid = { x: (o.a.x + o.b.x) / 2, y: (o.a.y + o.b.y) / 2 };
  return toSite(b, { x: mid.x + n.x * STOP_OFFSET, y: mid.y + n.y * STOP_OFFSET });
}

const width = (o: Opening) => Math.hypot(o.b.x - o.a.x, o.b.y - o.a.y);
const mainDoor = (b: Building): Opening | undefined =>
  [...b.doc.hall.openings].sort((x, y) => Number(y.kind === 'gate') - Number(x.kind === 'gate') || width(y) - width(x))[0];

/** Worst cold-wind class over the building's gates: 0 sheltered, 1 exposed, 2 blasted; null without climate. */
function exposure(ctx: Ctx, b: Building): number | null {
  if (!ctx.climate) return null;
  let worst = 0;
  for (const o of b.doc.hall.openings) {
    if (o.kind !== 'gate') continue;
    const e = gateExposure(o, b, ctx.climate, ctx.north);
    worst = Math.max(worst, e === 'blasted' ? 2 : e === 'exposed' ? 1 : 0);
  }
  return worst;
}

/** Distance from the main door's stop to the nearest paved ground (aircraft paving for hangars when there is any). */
function access(ctx: Ctx, b: Building): number {
  const o = mainDoor(b);
  if (!o) return 0;
  const s = stopOf(b, o);
  const air = b.kind === 'hangar' && ctx.paved.some(x => x.kind === 'taxiway' || x.kind === 'apron' || x.kind === 'runway');
  let best = Infinity;
  for (const pv of ctx.paved) {
    if (air && pv.kind !== 'taxiway' && pv.kind !== 'apron' && pv.kind !== 'runway') continue;
    best = Math.min(best, pv.near(s));
  }
  return Number.isFinite(best) ? best : 0;
}

/** Where a route stop sits, with one building swapped for a candidate. */
function stopPoint(ctx: Ctx, s: SiteStop, cand?: Building): Vec2 | null {
  if (s.buildingId) {
    const b = cand && cand.id === s.buildingId ? cand : ctx.buildings.find(x => x.id === s.buildingId);
    if (!b) return null;
    const o = s.openingId ? b.doc.hall.openings.find(x => x.id === s.openingId) : mainDoor(b);
    return o ? stopOf(b, o) : null;
  }
  if (s.elementId) {
    const e = ctx.p.site.elements.find(x => x.id === s.elementId);
    if (!e) return null;
    if (e.position) return e.position;
    if (e.polygon?.length) return centre(bounds(e.polygon));
    if (e.path?.length) return e.path[Math.floor(e.path.length / 2)];
    return null;
  }
  return s.point ?? null;
}

/** Straight-line metres per day of the given flows (ranks candidates; real routes confirm). */
function estimate(ctx: Ctx, flowIds: Set<Id> | null, cand?: Building): number {
  let total = 0;
  for (const f of ctx.p.site.flows) {
    if (flowIds ? !flowIds.has(f.id) : f.mover === 'person') continue;
    const pts = f.stops.map(s => stopPoint(ctx, s, cand));
    for (let i = 1; i < pts.length; i++) { const a = pts[i - 1], b = pts[i]; if (a && b) total += (Math.abs(a.x - b.x) + Math.abs(a.y - b.y)) * f.tripsPerDay * 2; }
  }
  return total;
}

/** Straight stop-to-stop crossings between vehicle and people flows (ranks candidates for "fix the crossings"). */
function crossProxy(ctx: Ctx, cand?: Building): number {
  const lines = (m: (x: string) => boolean) => ctx.p.site.flows.filter(f => m(f.mover)).map(f => f.stops.map(s => stopPoint(ctx, s, cand)).filter((x): x is Vec2 => !!x));
  const veh = lines(m => m !== 'person'), ppl = lines(m => m === 'person');
  let n = 0;
  for (const v of veh) for (const q of ppl) for (let i = 1; i < v.length; i++) for (let j = 1; j < q.length; j++) if (segSeg(v[i - 1], v[i], q[j - 1], q[j])) n++;
  return n;
}

// ---------------------------------------------------------------- targets

interface TargetGeom { name: string; gap: (b: Box) => number; centre: Vec2 }

function targetGeom(ctx: Ctx, t: SiteTarget | undefined, near?: Vec2): TargetGeom | undefined {
  if (!t) return undefined;
  if (t.kind === 'building') {
    const b = ctx.buildings.find(x => x.id === t.id);
    if (!b) return undefined;
    const bb = boxOf(b);
    return { name: shortName(ctx.buildings, b), gap: c => boxGap(c, bb), centre: centre(bb) };
  }
  if (t.kind === 'road') {
    if (!ctx.roads.length) return undefined;
    const gap = (c: Box) => Math.min(...ctx.roads.map(r => Math.max(0, pathBox(r.e.path!, c) - r.half)));
    const ref = near ?? { x: ctx.W / 2, y: ctx.D / 2 };
    const nearest = ctx.roads.reduce((a, r) => (pathPt(r.e.path!, ref) < pathPt(a.e.path!, ref) ? r : a));
    return { name: nearest.e.name ?? 'the road', gap, centre: ref };
  }
  const e = ctx.p.site.elements.find(x => x.id === t.id);
  if (!e) return undefined;
  const name = e.name ?? t.name;
  if (e.position) { const c = e.position; return { name, gap: b => ptBox(c, b), centre: c }; }
  if (e.polygon?.length) { const bb = bounds(e.polygon); return { name, gap: b => boxGap(b, bb), centre: centre(bb) }; }
  if (e.path?.length) {
    const path = e.path, half = (e.width ?? BAND[e.kind] ?? 0) / 2;
    return { name, gap: b => Math.max(0, pathBox(path, b) - half), centre: path[Math.floor(path.length / 2)] };
  }
  return undefined;
}

// ---------------------------------------------------------------- search and verification

interface Cand { b: Building; box: Box; cost: number; trees: SiteElement[]; exposure: number | null }

function search(ctx: Ctx, base: Building, o: { rotations: number[]; exclude?: Id; region?: Box; first?: boolean; cost: (b: Building, box: Box) => number | null }): Cand[] {
  const out: Cand[] = [];
  const reg = o.region ?? { x0: 0, y0: 0, x1: ctx.W, y1: ctx.D };
  for (const rot of [...new Set(o.rotations.map(norm360))]) {
    const off = offsets(base, rot);
    const bw = off.x1 - off.x0, bh = off.y1 - off.y0;
    const xs = Math.max(EDGE, Math.ceil(reg.x0 / STEP) * STEP), ys = Math.max(EDGE, Math.ceil(reg.y0 / STEP) * STEP);
    for (let x = xs; x + bw <= Math.min(ctx.W - EDGE, reg.x1 + bw) + 1e-9; x += STEP) {
      for (let y = ys; y + bh <= Math.min(ctx.D - EDGE, reg.y1 + bh) + 1e-9; y += STEP) {
        const box = { x0: x, y0: y, x1: x + bw, y1: y + bh };
        if (blocked(ctx, box, o.exclude)) continue;
        const b = at(base, rot, box);
        const c = o.cost(b, box);
        if (c === null) continue;
        out.push({ b, box, cost: c, trees: [], exposure: null });
        if (o.first) return out;
      }
    }
  }
  out.sort((a, b) => a.cost - b.cost);
  return out;
}

interface Verified { c: Cand; ops: Op[]; after: Summary; final: number }

function opsFor(ctx: Ctx, c: Cand, isNew: boolean): Op[] {
  const ops: Op[] = isNew
    ? [{ t: 'addBuilding', building: c.b }]
    : [{ t: 'updateBuilding', id: c.b.id, patch: { origin: c.b.origin, rotation: c.b.rotation } }];
  if (c.trees.length) {
    const gone = new Set(c.trees.map(t => t.id));
    ops.push({ t: 'setSite', site: { ...ctx.p.site, elements: ctx.p.site.elements.filter(e => !gone.has(e.id)) } });
  }
  return ops;
}

/** Route the best diverse candidates for real; keep those that leave every route at least as good as before. */
function verify(ctx: Ctx, cands: Cand[], isNew: boolean, extra: (v: { c: Cand; after: Summary }) => number | null, n = VERIFY): Verified[] {
  const tried: Cand[] = [];
  const out: Verified[] = [];
  for (const c of cands) {
    if (tried.length >= n) break;
    if (tried.some(t => dist(centre(t.box), centre(c.box)) < DIVERSE)) continue;
    tried.push(c);
    c.trees = treesUnder(ctx, c.box);
    c.exposure = exposure(ctx, c.b);
    const ops = opsFor(ctx, c, isNew);
    const after = summarise(ops.reduce(applyOp, ctx.p));
    if (!routesHold(ctx.before, after)) continue;
    const x = extra({ c, after });
    if (x === null) continue;
    out.push({ c, ops, after, final: c.cost + x });
  }
  return out.sort((a, b) => a.final - b.final);
}

/** Categorical chips for one verified candidate. */
function chips(ctx: Ctx, v: Verified, shorter?: { flowIds: Set<Id>; label: string }): Check[] {
  const out: Check[] = [];
  const { after } = v;
  out.push(after.level === 'ok' ? { status: 'pass', text: 'Routes ok' } : after.level === 'tight' ? { status: 'warn', text: 'Route tight' } : { status: 'fail', text: 'Route blocked' });
  if (shorter) {
    let b = 0, a = 0;
    for (const id of shorter.flowIds) { b += ctx.before.perDay.get(id) ?? 0; a += after.perDay.get(id) ?? 0; }
    if (a < b - 1) out.push({ status: 'pass', text: `Shorter ${shorter.label}` });
  } else {
    const d = after.vehicleM - ctx.before.vehicleM;
    if (d < -Math.max(5, ctx.before.vehicleM * 0.005)) out.push({ status: 'pass', text: 'Shorter routes' });
    else if (d > Math.max(10, ctx.before.vehicleM * 0.02)) out.push({ status: 'warn', text: 'Longer routes' });
  }
  if (v.c.exposure !== null && v.c.b.doc.hall.openings.some(o => o.kind === 'gate')) {
    out.push(v.c.exposure === 0 ? { status: 'pass', text: 'Gates sheltered' } : { status: 'warn', text: 'Gate exposed' });
  }
  if (after.crossings > ctx.before.crossings) out.push({ status: 'fail', text: 'Crossing added' });
  else if (after.crossings < ctx.before.crossings) out.push({ status: 'pass', text: after.crossings ? 'Fewer crossings' : 'No crossings' });
  if (v.c.trees.length) out.push({ status: 'warn', text: 'Clears trees' });
  return out;
}

let seq = 0;
function proposal(title: string, v: Verified, checks: Check[]): PlanProposal {
  const feasible = !checks.some(c => c.text === 'Route blocked');
  return {
    id: `sp_${Date.now().toString(36)}_${(seq++).toString(36)}`, title, ops: v.ops, ghostItems: [],
    score: feasible ? Math.max(1, Math.min(100, Math.round(100 / (1 + Math.max(0, v.final) / 20)))) : 0,
    facts: checks.map(c => c.text), checks, feasible, focusIds: [], scale: 'site', buildingId: v.c.b.id,
  };
}

const crossingCost = (ctx: Ctx, after: Summary) => 6 * Math.max(0, after.crossings - ctx.before.crossings) - 3 * Math.max(0, ctx.before.crossings - after.crossings);
const vehicleCost = (ctx: Ctx, after: Summary) => (after.vehicleM - ctx.before.vehicleM) / 100;
const fail = (reason: string, suggestions: string[] = []): PlanResult => ({ proposals: [], infeasible: { reason, suggestions }, site: true });
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const article = (w: string) => (/^[aeiou]/.test(w) ? `an ${w}` : `a ${w}`);

// ---------------------------------------------------------------- add a building

function placeCost(ctx: Ctx, target: TargetGeom | undefined, rotPen: (b: Building) => number) {
  return (b: Building, box: Box): number | null => {
    const ex = exposure(ctx, b) ?? 0;
    const acc = access(ctx, b);
    const base = 3 * ex + rotPen(b) + Math.min(acc, 40) * (target ? 0.3 : 1);
    if (target) {
      const gap = target.gap(box);
      if (gap > NEAR) return null;
      return base + gap + 0.02 * dist(centre(box), target.centre);
    }
    return base + 0.01 * dist(centre(box), { x: ctx.W / 2, y: ctx.D / 2 });
  };
}

const withTrees = (ctx: Ctx, cost: (b: Building, box: Box) => number | null) => (b: Building, box: Box) => {
  const c = cost(b, box);
  return c === null ? null : c + 1.5 * treesUnder(ctx, box).length;
};

function proposeSitePlace(p: Project, intent: Extract<Intent, { kind: 'sitePlace' }>, opts: SiteOptions): PlanResult {
  const ctx = buildCtx(p, opts);
  const base = newBuilding(p, intent.template);
  const target = targetGeom(ctx, intent.target);
  if (intent.target && !target) return fail(`No ${intent.target.name} on this site`);
  const cands = search(ctx, base, { rotations: ROTS, cost: withTrees(ctx, placeCost(ctx, target, b => (b.rotation ? 0.3 : 0))) });
  const verified = verify(ctx, cands, true, ({ after }) => vehicleCost(ctx, after) + crossingCost(ctx, after));
  const short = KIND_NOUN[base.kind] ?? base.name.replace(/ \d+$/, '');
  if (!verified.length) {
    const where = target ? `by ${intent.target?.kind === 'road' ? 'the road' : target.name}` : '';
    const suggestions: string[] = [];
    for (const [tpl, noun] of [['office', 'office'], ['blank', 'empty hall']] as const) {
      if (tpl === intent.template) continue;
      const b2 = newBuilding(p, tpl);
      if (search(ctx, b2, { rotations: ROTS, cost: placeCost(ctx, target, () => 0), first: true }).length) suggestions.push(`Add ${article(noun)}${intent.target ? ` near ${intent.target.kind === 'road' ? 'the road' : target?.name}` : ''}`);
    }
    if (target && search(ctx, base, { rotations: ROTS, cost: placeCost(ctx, undefined, () => 0), first: true }).length) suggestions.unshift(`Where should a new ${intent.noun} go?`);
    return fail(`No free spot${where ? ` ${where}` : ''}`, suggestions.slice(0, 3));
  }
  return {
    site: true,
    proposals: lettered(verified.slice(0, 3).map(v => {
      const c = centre(v.c.box);
      const where = target ? `${sideOf(c, target.centre)} of ${target.name}` : `by ${roadName(ctx, v.c.b)}`;
      return proposal(`${short} ${where}`, v, chips(ctx, v));
    })),
  };
}

function roadName(ctx: Ctx, b: Building): string {
  const o = mainDoor(b);
  const s = o ? stopOf(b, o) : centre(boxOf(b));
  const named = ctx.p.site.elements.filter(e => e.name && e.kind !== 'tree' && e.kind !== 'lawn' && e.kind !== 'fence' && e.kind !== 'container');
  let best: { name: string; d: number } | null = null;
  for (const e of named) {
    const d = e.path?.length ? Math.max(0, pathPt(e.path, s) - (e.width ?? BAND[e.kind] ?? 0) / 2) : e.polygon?.length ? ptBox(s, bounds(e.polygon)) : e.position ? dist(s, e.position) : Infinity;
    if (!best || d < best.d) best = { name: e.name!, d };
  }
  return best ? best.name : 'open ground';
}

// ---------------------------------------------------------------- move a building

function proposeSiteMove(p: Project, intent: Extract<Intent, { kind: 'siteMove' }>, opts: SiteOptions): PlanResult {
  const ctx = buildCtx(p, opts);
  const b = ctx.buildings.find(x => x.id === intent.buildingId);
  if (!b) return fail('That building is no longer on the site');
  const target = targetGeom(ctx, intent.target);
  const cur = boxOf(b);
  const estBefore = estimate(ctx, null);
  const cands = search(ctx, b, {
    rotations: ROTS.map(r => r + b.rotation), exclude: b.id,
    cost: withTrees(ctx, (c, box) => {
      const moved = dist(centre(box), centre(cur));
      if (moved < 1 && c.rotation === norm360(b.rotation)) return null;
      const rotPen = c.rotation === norm360(b.rotation) ? 0 : 1;
      const est = (estimate(ctx, null, c) - estBefore) / 200;
      const ex = 3 * (exposure(ctx, c) ?? 0);
      if (target) {
        const gap = target.gap(box);
        if (gap > NEAR) return null;
        return gap + est + ex + rotPen + 0.02 * dist(centre(box), target.centre);
      }
      if (moved < DIVERSE) return null;
      return 0.05 * moved + est + ex + rotPen + 0.2 * Math.min(access(ctx, c), 40);
    }),
  });
  const verified = verify(ctx, cands, false, ({ after }) => vehicleCost(ctx, after) + crossingCost(ctx, after));
  const name = shortName(ctx.buildings, b), noun = lower(name);
  if (!verified.length) {
    // Free ground where a site route would get worse is no spot either; say which it was.
    const where = target ? ` by ${target.name}` : '';
    const reason = cands.length ? `Every free spot${where} makes a route worse` : `No free spot${where || ` for the ${noun}`}`;
    return fail(reason, target ? [`Move the ${noun}`] : ['Fix the crossings']);
  }
  return {
    site: true,
    proposals: lettered(verified.slice(0, 3).map(v => {
      const c = centre(v.c.box);
      const turned = v.c.b.rotation !== norm360(b.rotation) ? ', turned' : '';
      const title = target ? `${name} ${sideOf(c, target.centre)} of ${target.name}${turned}` : `${name} by ${roadName(ctx, v.c.b)}${turned}`;
      return proposal(title, v, chips(ctx, v));
    })),
  };
}

// ---------------------------------------------------------------- shorten routes

function proposeSiteShorten(p: Project, intent: Extract<Intent, { kind: 'siteShorten' }>, opts: SiteOptions): PlanResult {
  const ctx = buildCtx(p, opts);
  const flowIds = new Set(intent.flowIds);
  const flows = p.site.flows.filter(f => flowIds.has(f.id));
  const ids = [...new Set(flows.flatMap(f => f.stops.map(s => s.buildingId).filter((x): x is Id => !!x)))];
  const targetBefore = estimate(ctx, flowIds);
  const allBefore = estimate(ctx, null);
  const pool: Cand[] = [];
  for (const id of ids) {
    const b = ctx.buildings.find(x => x.id === id);
    if (!b) continue;
    const cands = search(ctx, b, {
      rotations: ROTS.map(r => r + b.rotation), exclude: b.id,
      cost: withTrees(ctx, c => {
        const est = estimate(ctx, flowIds, c);
        if (est >= targetBefore * 0.97) return null;
        const others = estimate(ctx, null, c) - allBefore;
        return (est - targetBefore) / 50 + Math.max(0, others) / 200 + 3 * (exposure(ctx, c) ?? 0) + (c.rotation === norm360(b.rotation) ? 0 : 1);
      }),
    });
    pool.push(...cands.slice(0, 200));
  }
  pool.sort((a, b) => a.cost - b.cost);
  const realBefore = flows.reduce((s, f) => s + (ctx.before.perDay.get(f.id) ?? 0), 0);
  const verified = verify(ctx, pool, false, ({ after }) => {
    const real = flows.reduce((s, f) => s + (after.perDay.get(f.id) ?? 0), 0);
    if (!(real < realBefore - 1)) return null;
    return (real - realBefore) / 50 + vehicleCost(ctx, after) / 2 + crossingCost(ctx, after);
  }, 14);
  if (!verified.length) return fail(`Can't shorten the ${intent.label}`, ['Fix the crossings', ...siteTurnSuggestion(ctx)]);
  return {
    site: true,
    proposals: lettered(verified.slice(0, 3).map(v => {
      const near = nearestStop(ctx, flows, v.c.b);
      const turned = v.c.b.rotation !== norm360(ctx.buildings.find(x => x.id === v.c.b.id)!.rotation) ? ', turned' : '';
      return proposal(`${near ? '' : 'Move '}${shortName(ctx.buildings, v.c.b)}${near ? ` closer to ${near}` : ''}${turned}`, v, chips(ctx, v, { flowIds, label: intent.label }));
    })),
  };
}

function nearestStop(ctx: Ctx, flows: Project['site']['flows'], b: Building): string | null {
  for (const f of flows) {
    const k = f.stops.findIndex(s => s.buildingId === b.id);
    if (k < 0) continue;
    const other = f.stops[k === 0 ? 1 : k - 1];
    if (!other) continue;
    if (other.label) return other.label;
    const ob = other.buildingId && ctx.buildings.find(x => x.id === other.buildingId);
    if (ob) return shortName(ctx.buildings, ob);
  }
  return null;
}

function siteTurnSuggestion(ctx: Ctx): string[] {
  const w = ctx.buildings.find(b => b.kind === 'warehouse') ?? ctx.buildings[0];
  return w && ctx.roads.length ? [`Turn the ${lower(shortName(ctx.buildings, w))} to face the road`] : [];
}

// ---------------------------------------------------------------- crossings

function proposeSiteCrossings(p: Project, opts: SiteOptions): PlanResult {
  const ctx = buildCtx(p, opts);
  if (!ctx.before.crossings) return fail('No crossings on this site', siteTurnSuggestion(ctx));
  const routes = routeSite(p);
  const hits = siteCrossings(routes);
  const flowIds = new Set(hits.flatMap(h => [h.a, h.b]));
  const ids = [...new Set(p.site.flows.filter(f => flowIds.has(f.id)).flatMap(f => f.stops.map(s => s.buildingId).filter((x): x is Id => !!x)))];
  const proxyBefore = crossProxy(ctx);
  const estBefore = estimate(ctx, null);
  const pool: Cand[] = [];
  for (const id of ids) {
    const b = ctx.buildings.find(x => x.id === id);
    if (!b) continue;
    const cur = boxOf(b);
    const R = 30;
    const cands = search(ctx, b, {
      rotations: ROTS.map(r => r + b.rotation), exclude: b.id,
      region: { x0: cur.x0 - R, y0: cur.y0 - R, x1: cur.x0 + R, y1: cur.y0 + R },
      cost: withTrees(ctx, (c, box) => {
        const moved = dist(centre(box), centre(cur));
        if (moved < 1 && c.rotation === norm360(b.rotation)) return null;
        return 10 * (crossProxy(ctx, c) - proxyBefore) + (estimate(ctx, null, c) - estBefore) / 200 + 0.1 * moved + 3 * (exposure(ctx, c) ?? 0);
      }),
    });
    pool.push(...cands.slice(0, 120));
  }
  pool.sort((a, b) => a.cost - b.cost);
  const verified = verify(ctx, pool, false, ({ after }) => (after.crossings < ctx.before.crossings ? crossingCost(ctx, after) + vehicleCost(ctx, after) : null), 16);
  if (!verified.length) return fail("Can't remove a crossing", siteTurnSuggestion(ctx));
  return {
    site: true,
    proposals: lettered(verified.slice(0, 3).map(v => {
      const b = ctx.buildings.find(x => x.id === v.c.b.id)!;
      const name = shortName(ctx.buildings, b);
      const moved = dist(centre(v.c.box), centre(boxOf(b))) >= 1;
      const turned = v.c.b.rotation !== norm360(b.rotation);
      const title = moved ? `Move ${name} ${sideOf(centre(v.c.box), centre(boxOf(b)))}${turned ? ', turned' : ''}` : `Turn ${name}`;
      return proposal(title, v, chips(ctx, v));
    })),
  };
}

// ---------------------------------------------------------------- turn a building

function proposeSiteRotate(p: Project, intent: Extract<Intent, { kind: 'siteRotate' }>, opts: SiteOptions): PlanResult {
  const ctx = buildCtx(p, opts);
  const b = ctx.buildings.find(x => x.id === intent.buildingId);
  if (!b) return fail('That building is no longer on the site');
  const cur = boxOf(b), mid = centre(cur);
  const face = targetGeom(ctx, intent.face, mid);
  if (intent.face && !face) return fail(`No ${intent.face.name} on this site`);
  const rots = intent.angle !== undefined ? [b.rotation + intent.angle] : [b.rotation + 90, b.rotation + 270, b.rotation + 180];
  const R = 10;
  const estBefore = estimate(ctx, null);
  const cands = search(ctx, b, {
    rotations: rots, exclude: b.id,
    region: { x0: cur.x0 - R - 20, y0: cur.y0 - R - 20, x1: cur.x1 + R, y1: cur.y1 + R },
    cost: withTrees(ctx, (c, box) => {
      const shift = dist(centre(box), mid);
      if (shift > R + 12) return null;
      let faceCost = 0;
      if (face) {
        const o = mainDoor(c);
        if (!o) return null;
        const s = stopOf(c, o);
        const g = face.gap({ x0: s.x, y0: s.y, x1: s.x, y1: s.y });
        faceCost = g;
      }
      return 0.6 * shift + faceCost + 3 * (exposure(ctx, c) ?? 0) + (estimate(ctx, null, c) - estBefore) / 200;
    }),
  });
  const verified = verify(ctx, cands, false, ({ after }) => vehicleCost(ctx, after) + crossingCost(ctx, after));
  const name = shortName(ctx.buildings, b), noun = lower(name);
  if (!verified.length) return fail(`No room to turn the ${noun}`, [`Move the ${noun}`]);
  return {
    site: true,
    proposals: lettered(verified.slice(0, 3).map(v => {
      const shifted = dist(centre(v.c.box), mid) >= 1;
      const fname = face && intent.face?.kind === 'road' ? roadName(ctx, v.c.b) : face?.name;
      const title = face ? `${name} faces ${fname}${shifted ? ', shifted' : ''}` : `Turn ${name} to ${v.c.b.rotation}°${shifted ? ', shifted' : ''}`;
      return proposal(title, v, chips(ctx, v));
    })),
  };
}

// ---------------------------------------------------------------- entry point

export const isSiteIntent = (i: Intent) => i.kind === 'sitePlace' || i.kind === 'siteMove' || i.kind === 'siteRotate' || i.kind === 'siteShorten' || i.kind === 'siteCrossings';

export function proposeSite(intent: Intent, project: Project, opts: SiteOptions = {}): PlanResult {
  switch (intent.kind) {
    case 'sitePlace': return proposeSitePlace(project, intent, opts);
    case 'siteMove': return proposeSiteMove(project, intent, opts);
    case 'siteRotate': return proposeSiteRotate(project, intent, opts);
    case 'siteShorten': return proposeSiteShorten(project, intent, opts);
    case 'siteCrossings': return proposeSiteCrossings(project, opts);
    default: return { proposals: [] };
  }
}
