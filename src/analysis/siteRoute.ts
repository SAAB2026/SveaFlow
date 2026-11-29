import type { Building, Mover, Opening, Project, Site, SiteElement, SiteStop, Vec2 } from '../core/types';
import { bounds, dist, pointInPoly } from '../core/geometry';
import { buildingFootprint, resolvedBuildings, toSite } from '../core/site';

// Site-level routes for vehicles, aircraft and people on a cost grid over the compound (0.5 m cells,
// coarser only on very large sites). Surfaces decide what each mover may use and what it costs; buildings,
// fences, trees, containers and engine-run pen walls are solid. Building openings on the outer wall get a
// short paved apron so a route can reach the door. Movers keep their body clear of unusable ground by a
// routing radius. Ground with no surface drawn is open ground: people cross it slowly, ground vehicles
// only as a last resort (the route is then marked tight), aircraft never.

export type SiteLevel = 'ok' | 'tight' | 'blocked';
export type SiteLeg = { from: string; to: string; length: number; blocked: boolean; path: Vec2[] };
export type SiteRoute = {
  flowId: string; name: string; mover: Mover; color: string;
  path: Vec2[];
  legs: SiteLeg[];
  length: number; blocked: boolean; perDay: number;
  /** blocked: a leg cannot be routed; tight: a ground vehicle has to leave paved ground. */
  status: SiteLevel;
};
export type SiteCrossing = { at: Vec2; a: string; b: string; severity: 'tight' | 'blocked' };

export const SITE_CELL = 0.5;          // finest grid resolution, m
export const STOP_OFFSET = 1.5;        // stop point outside an opening, m
export const CLEARANCE: Record<Mover, number> = { truck: 1.6, forklift: 0.8, agv: 0.6, tugger: 0.8, person: 0.3, aircraft: 8 };
/** Radius used for routing. Aircraft are towed along the centreline, so their wings may overhang the paving edge. */
export const ROUTE_RADIUS: Record<Mover, number> = { ...CLEARANCE, aircraft: 4 };
const MAX_CELLS = 250_000;             // larger sites get coarser cells to stay interactive
const SNAP_RADIUS = 4;                 // how far a stop may move to reach usable ground, m
const GATE_WIDTH = 7;                  // default site gate width, m
const SQRT2 = Math.SQRT2;
const SOLID = 255;

// Surface bits; a cell may carry several (a walkway across a road).
const ROAD = 1, YARD = 2, WALK = 4, LAWN = 8, LANE = 16 /* runway, taxiway */, APRON = 32 /* apron, compass */, PEN = 64;
const GROUND_NET = ROAD | YARD | LANE | APRON | PEN;
const OPEN_PERSON = 6, OPEN_VEHICLE = 12, WALK_VEHICLE = 4, AIRSIDE_PERSON = 4, TOW_AIRCRAFT = 3;

const isGroundVehicle = (m: Mover) => m !== 'person' && m !== 'aircraft';

/** Cost per surface-bit combination (SOLID = not usable) and whether that surface is off the paved network. */
function costTable(m: Mover): { cost: Uint8Array; off: Uint8Array } {
  const cost = new Uint8Array(128), off = new Uint8Array(128);
  for (let bits = 0; bits < 128; bits++) {
    let c = SOLID;
    const take = (mask: number, v: number) => { if ((bits & mask) && v < c) c = v; };
    if (m === 'person') {
      take(ROAD | WALK, 1);
      take(YARD | APRON, 2);
      take(LANE | PEN, AIRSIDE_PERSON);
      take(LAWN, OPEN_PERSON);
      if (bits === 0) c = OPEN_PERSON;
    } else if (m === 'aircraft') {
      take(LANE | APRON | PEN, 1);
      take(ROAD | YARD, TOW_AIRCRAFT); // wide tow ways and hangar hardstanding
    } else {
      take(ROAD | LANE | APRON, 1);
      take(YARD | PEN, 2);
      if (m !== 'truck') take(WALK, WALK_VEHICLE);
      if (bits === 0) c = OPEN_VEHICLE;
      off[bits] = bits & GROUND_NET ? 0 : 1;
    }
    cost[bits] = c;
  }
  return { cost, off };
}

// ---------------------------------------------------------------- geometry helpers

function distToSeg(px: number, py: number, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((px - a.x) * dx + (py - a.y) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
}

function centroid(poly: Vec2[]): Vec2 {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    const cr = p.x * q.y - q.x * p.y;
    a += cr; cx += (p.x + q.x) * cr; cy += (p.y + q.y) * cr;
  }
  if (Math.abs(a) < 1e-9) {
    const n = Math.max(1, poly.length);
    return { x: poly.reduce((s, p) => s + p.x, 0) / n, y: poly.reduce((s, p) => s + p.y, 0) / n };
  }
  return { x: cx / (3 * a), y: cy / (3 * a) };
}

function pathMidpoint(path: Vec2[]): Vec2 {
  const total = pathLength(path);
  let acc = 0;
  for (let i = 1; i < path.length; i++) {
    const l = dist(path[i - 1], path[i]);
    if (acc + l >= total / 2 && l > 0) {
      const t = (total / 2 - acc) / l;
      return { x: path[i - 1].x + (path[i].x - path[i - 1].x) * t, y: path[i - 1].y + (path[i].y - path[i - 1].y) * t };
    }
    acc += l;
  }
  return path[0];
}

const pathLength = (pts: Vec2[]) => pts.reduce((s, p, i) => (i ? s + dist(pts[i - 1], p) : 0), 0);

/** Local point (lx, ly) of an element placed at c with rotation deg (CCW from above) to site coordinates. */
function local(c: Vec2, deg: number) {
  const t = (deg * Math.PI) / 180, co = Math.cos(t), si = Math.sin(t);
  return (lx: number, ly: number): Vec2 => ({ x: c.x + lx * co + ly * si, y: c.y - lx * si + ly * co });
}

function rotRect(c: Vec2, w: number, d: number, deg: number): Vec2[] {
  const at = local(c, deg);
  return [at(-w / 2, -d / 2), at(w / 2, -d / 2), at(w / 2, d / 2), at(-w / 2, d / 2)];
}

// ---------------------------------------------------------------- openings

type Apron = { buildingId: string; openingId: string; kind: Opening['kind']; width: number; mid: Vec2; dir: Vec2; along: Vec2; stop: Vec2 };

/** Opening midpoint, outward unit normal and span direction in site coordinates; null for interior openings. */
function apronFor(b: Building, openingId: string): Apron | null {
  const o = b.doc.hall.openings.find(x => x.id === openingId);
  if (!o) return null;
  const { width: W, depth: D } = b.doc.hall;
  const mid = { x: (o.a.x + o.b.x) / 2, y: (o.a.y + o.b.y) / 2 };
  const ux = o.b.x - o.a.x, uy = o.b.y - o.a.y;
  const L = Math.hypot(ux, uy);
  if (L < 1e-6) return null;
  let nx = -uy / L, ny = ux / L;
  if (nx * (mid.x - W / 2) + ny * (mid.y - D / 2) < 0) { nx = -nx; ny = -ny; }
  const tol = 0.3;
  const onPerimeter = Math.abs(mid.x) < tol || Math.abs(mid.x - W) < tol || Math.abs(mid.y) < tol || Math.abs(mid.y - D) < tol;
  if (!onPerimeter) return null;
  const s0 = toSite(b, mid);
  const s1 = toSite(b, { x: mid.x + nx, y: mid.y + ny });
  const s2 = toSite(b, { x: mid.x + ux / L, y: mid.y + uy / L });
  const dir = { x: s1.x - s0.x, y: s1.y - s0.y };
  const along = { x: s2.x - s0.x, y: s2.y - s0.y };
  return {
    buildingId: b.id, openingId: o.id, kind: o.kind, width: L, mid: s0, dir, along,
    stop: { x: s0.x + dir.x * STOP_OFFSET, y: s0.y + dir.y * STOP_OFFSET },
  };
}

function apronPoly(a: Apron, depth: number): Vec2[] {
  const hw = a.width / 2, inset = 0.3;
  const p = (s: number, t: number) => ({ x: a.mid.x + a.along.x * s + a.dir.x * t, y: a.mid.y + a.along.y * s + a.dir.y * t });
  return [p(-hw, -inset), p(hw, -inset), p(hw, depth), p(-hw, depth)];
}

/** Aircraft enter hangars through gates only; everything else needs an opening wider than its body. */
const apronUsable = (a: Apron, m: Mover, r: number) => a.width >= 2 * r && (m !== 'aircraft' || a.kind === 'gate');

// ---------------------------------------------------------------- base grid (surfaces + solids)

interface Raster { w: number; h: number; cell: number }

interface BaseGrid extends Raster {
  bits: Uint8Array;     // surface bits per cell
  solid: Uint8Array;    // 1 = building, fence, tree, container, pen wall
  aprons: Apron[];
  buildings: Building[];
  movers: Map<Mover, MoverGrid>;
  search: Search;
}

interface MoverGrid { cost: Uint8Array; off: Uint8Array }

function cellFor(site: Site): number {
  let c = SITE_CELL;
  while ((site.width / c) * (site.depth / c) > MAX_CELLS) c += 0.25;
  return c;
}

function cellsInBounds(g: Raster, x0: number, y0: number, x1: number, y1: number, fn: (k: number, cx: number, cy: number) => void) {
  const C = g.cell;
  const i0 = Math.max(0, Math.floor(x0 / C)), i1 = Math.min(g.w - 1, Math.floor(x1 / C));
  const j0 = Math.max(0, Math.floor(y0 / C)), j1 = Math.min(g.h - 1, Math.floor(y1 / C));
  for (let j = j0; j <= j1; j++) {
    const cy = (j + 0.5) * C;
    for (let i = i0; i <= i1; i++) fn(j * g.w + i, (i + 0.5) * C, cy);
  }
}

function fillPoly(g: Raster, poly: Vec2[], fn: (k: number) => void) {
  if (poly.length < 3) return;
  const b = bounds(poly);
  const pt = { x: 0, y: 0 };
  cellsInBounds(g, b.x0, b.y0, b.x1, b.y1, (k, cx, cy) => { pt.x = cx; pt.y = cy; if (pointInPoly(pt, poly)) fn(k); });
}

function fillBand(g: Raster, path: Vec2[], half: number, fn: (k: number, cx: number, cy: number) => void) {
  for (let s = 1; s < path.length; s++) {
    const a = path[s - 1], b = path[s];
    cellsInBounds(g, Math.min(a.x, b.x) - half, Math.min(a.y, b.y) - half, Math.max(a.x, b.x) + half, Math.max(a.y, b.y) + half,
      (k, cx, cy) => { if (distToSeg(cx, cy, a, b) <= half) fn(k, cx, cy); });
  }
  if (path.length === 1) fillDisc(g, path[0], half, fn);
}

function fillDisc(g: Raster, c: Vec2, r: number, fn: (k: number, cx: number, cy: number) => void) {
  cellsInBounds(g, c.x - r, c.y - r, c.x + r, c.y + r, (k, cx, cy) => { if (Math.hypot(cx - c.x, cy - c.y) <= r) fn(k, cx, cy); });
}

function gateWidth(e: SiteElement) { return e.size?.w ?? GATE_WIDTH; }

/** Engine-run pen: paved pad, solid back and side walls, open at local +y (matches the 3D pen). */
function rasterPen(g: Raster, e: SiteElement, bits: Uint8Array, solid: Uint8Array) {
  const w = e.size?.w ?? 26, d = e.size?.d ?? 32, t = 0.8;
  const at = local(e.position!, e.rotation ?? 0);
  fillPoly(g, [at(-w / 2 - 3, -d / 2 - 1), at(w / 2 + 3, -d / 2 - 1), at(w / 2 + 3, d / 2 + 8), at(-w / 2 - 3, d / 2 + 8)], k => { bits[k] |= PEN; });
  const half = Math.max(t / 2, g.cell * 0.75);
  const wall = (k: number) => { solid[k] = 1; };
  fillBand(g, [at(-w / 2, -d / 2 + t / 2), at(w / 2, -d / 2 + t / 2)], half, wall);
  fillBand(g, [at(-w / 2 + t / 2, -d / 2), at(-w / 2 + t / 2, d / 2)], half, wall);
  fillBand(g, [at(w / 2 - t / 2, -d / 2), at(w / 2 - t / 2, d / 2)], half, wall);
}

function buildBase(p: Project): BaseGrid {
  const site = p.site;
  const cell = cellFor(site);
  const w = Math.max(1, Math.ceil(site.width / cell)), h = Math.max(1, Math.ceil(site.depth / cell));
  const n = w * h;
  const g: Raster = { w, h, cell };
  const bits = new Uint8Array(n), solid = new Uint8Array(n);
  const gates = site.elements.filter(e => e.kind === 'gate' && e.position);
  const band = (e: SiteElement, width: number, bit: number) => { if (e.path) fillBand(g, e.path, (e.width ?? width) / 2, k => { bits[k] |= bit; }); };
  const area = (e: SiteElement, bit: number) => { if (e.polygon) fillPoly(g, e.polygon, k => { bits[k] |= bit; }); };

  for (const e of site.elements) {
    switch (e.kind) {
      case 'lawn': area(e, LAWN); break;
      case 'yard': case 'parking': area(e, YARD); break;
      case 'apron': area(e, APRON); break;
      case 'road': band(e, 6, ROAD); break;
      case 'walkway': band(e, 2, WALK); break;
      case 'runway': band(e, 45, LANE); break;
      case 'taxiway': band(e, 18, LANE); break;
      case 'compass': if (e.position) fillDisc(g, e.position, (e.size?.w ?? 30) / 2, k => { bits[k] |= APRON; }); break;
      case 'pen': if (e.position) rasterPen(g, e, bits, solid); break;
      case 'gate': if (e.position) fillDisc(g, e.position, gateWidth(e) / 2, k => { bits[k] |= ROAD; }); break;
      case 'dock': if (e.position) fillDisc(g, e.position, Math.max(2, (e.size?.w ?? 4) / 2), k => { bits[k] |= YARD; }); break;
      case 'tree': if (e.position) fillDisc(g, e.position, 0.5, k => { solid[k] = 1; }); break;
      case 'container':
        if (e.position) fillPoly(g, rotRect(e.position, e.size?.w ?? 6.06, e.size?.d ?? 2.44, e.rotation ?? 0), k => { solid[k] = 1; });
        break;
      case 'fence':
        if (e.path) {
          // thick enough that no 8-connected step slips through
          fillBand(g, e.path, Math.max((e.width ?? 0.1) / 2, cell * 0.75), (k, cx, cy) => {
            for (const gt of gates) if (Math.hypot(cx - gt.position!.x, cy - gt.position!.y) <= gateWidth(gt) / 2) return;
            solid[k] = 1;
          });
        }
        break;
    }
  }

  const buildings = resolvedBuildings(p);
  const aprons: Apron[] = [];
  for (const b of buildings) {
    const fp = buildingFootprint(b);
    const bb = bounds(fp);
    const pt = { x: 0, y: 0 };
    cellsInBounds(g, bb.x0 - 0.2, bb.y0 - 0.2, bb.x1 + 0.2, bb.y1 + 0.2, (k, cx, cy) => {
      pt.x = cx; pt.y = cy;
      if (pointInPoly(pt, fp)) { solid[k] = 1; return; }
      for (let i = 0; i < fp.length; i++) if (distToSeg(cx, cy, fp[i], fp[(i + 1) % fp.length]) <= 0.2) { solid[k] = 1; return; }
    });
    for (const o of b.doc.hall.openings) {
      const a = apronFor(b, o.id);
      if (a) aprons.push(a);
    }
  }
  return { w, h, cell, bits, solid, aprons, buildings, movers: new Map(), search: makeSearch(n) };
}

/** Cost grid for one mover: surface cost, solids, body clearance (max filter over a square), then door aprons. */
function moverGrid(base: BaseGrid, m: Mover): MoverGrid {
  let mg = base.movers.get(m);
  if (mg) return mg;
  const { w, h, bits, solid, cell } = base;
  const n = w * h;
  const table = costTable(m);
  const raw = new Uint8Array(n), off = new Uint8Array(n);
  for (let k = 0; k < n; k++) {
    raw[k] = solid[k] ? SOLID : table.cost[bits[k]];
    off[k] = table.off[bits[k]];
  }
  const r = ROUTE_RADIUS[m];
  const kc = Math.max(0, Math.ceil(r / cell - 0.5));
  // separable max filter: a cell costs the worst surface under the mover's body
  const tmp = new Uint8Array(n), cost = new Uint8Array(n);
  for (let j = 0; j < h; j++) {
    const row = j * w;
    for (let i = 0; i < w; i++) {
      let mx = 0;
      const a = Math.max(0, i - kc), b = Math.min(w - 1, i + kc);
      for (let q = a; q <= b; q++) { const v = raw[row + q]; if (v > mx) mx = v; }
      tmp[row + i] = mx;
    }
  }
  for (let i = 0; i < w; i++) {
    for (let j = 0; j < h; j++) {
      let mx = 0;
      const a = Math.max(0, j - kc), b = Math.min(h - 1, j + kc);
      for (let q = a; q <= b; q++) { const v = tmp[q * w + i]; if (v > mx) mx = v; }
      cost[j * w + i] = mx;
    }
  }
  // door aprons: paved, usable when the opening suits the mover
  const depth = STOP_OFFSET + (kc + 1) * cell + 0.25;
  for (const a of base.aprons) {
    if (!apronUsable(a, m, r)) continue;
    fillPoly(base, apronPoly(a, depth), k => { cost[k] = 2; off[k] = 0; });
  }
  mg = { cost, off };
  base.movers.set(m, mg);
  return mg;
}

// ---------------------------------------------------------------- search

interface Search { g: Float64Array; parent: Int32Array; seen: Uint32Array; closed: Uint32Array; stamp: number; hn: number[]; hf: number[] }

function makeSearch(n: number): Search {
  return { g: new Float64Array(n), parent: new Int32Array(n), seen: new Uint32Array(n), closed: new Uint32Array(n), stamp: 0, hn: [], hf: [] };
}

/** Nearest usable cell to p within SNAP_RADIUS, or -1. */
function snapCell(base: BaseGrid, cost: Uint8Array, p: Vec2): number {
  const { w, h, cell: C } = base;
  const ci = Math.floor(p.x / C), cj = Math.floor(p.y / C);
  if (ci >= 0 && cj >= 0 && ci < w && cj < h && cost[cj * w + ci] !== SOLID) return cj * w + ci;
  const R = Math.ceil(SNAP_RADIUS / C);
  let best = -1, bestD = SNAP_RADIUS * SNAP_RADIUS;
  for (let j = Math.max(0, cj - R); j <= Math.min(h - 1, cj + R); j++) {
    for (let i = Math.max(0, ci - R); i <= Math.min(w - 1, ci + R); i++) {
      if (cost[j * w + i] === SOLID) continue;
      const dx = (i + 0.5) * C - p.x, dy = (j + 0.5) * C - p.y;
      const d = dx * dx + dy * dy;
      if (d < bestD) { bestD = d; best = j * w + i; }
    }
  }
  return best;
}

/** 8-connected A* on the cost grid, octile heuristic, no corner cutting. Returns cells start..goal. */
function astar(base: BaseGrid, cost: Uint8Array, s: number, t: number): number[] | null {
  if (s === t) return [s];
  const { w, h, cell: C } = base;
  const S = base.search;
  const stamp = ++S.stamp;
  const { g, parent, seen, closed } = S;
  const hn = S.hn, hf = S.hf;
  hn.length = 0; hf.length = 0;
  const tx = t % w, ty = (t / w) | 0;
  const hfn = (k: number) => {
    const dx = Math.abs((k % w) - tx), dy = Math.abs(((k / w) | 0) - ty);
    return (dx + dy + (SQRT2 - 2) * Math.min(dx, dy)) * C;
  };
  const push = (node: number, f: number) => {
    let i = hn.length; hn.push(node); hf.push(f);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (hf[p] <= f) break;
      hn[i] = hn[p]; hf[i] = hf[p]; i = p;
    }
    hn[i] = node; hf[i] = f;
  };
  const pop = (): number => {
    const top = hn[0];
    const ln = hn.pop()!, lf = hf.pop()!;
    const len = hn.length;
    if (len) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= len) break;
        if (c + 1 < len && hf[c + 1] < hf[c]) c++;
        if (hf[c] >= lf) break;
        hn[i] = hn[c]; hf[i] = hf[c]; i = c;
      }
      hn[i] = ln; hf[i] = lf;
    }
    return top;
  };
  g[s] = 0; parent[s] = -1; seen[s] = stamp;
  push(s, hfn(s));
  const DX = [1, -1, 0, 0, 1, 1, -1, -1], DY = [0, 0, 1, -1, 1, -1, 1, -1];
  let found = false;
  while (hn.length) {
    const cur = pop();
    if (closed[cur] === stamp) continue;
    if (cur === t) { found = true; break; }
    closed[cur] = stamp;
    const cx = cur % w, cy = (cur / w) | 0;
    const cc = cost[cur], gc = g[cur];
    for (let d = 0; d < 8; d++) {
      const nx = cx + DX[d], ny = cy + DY[d];
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const nk = ny * w + nx;
      const nc = cost[nk];
      if (nc === SOLID || closed[nk] === stamp) continue;
      if (d >= 4 && (cost[cy * w + nx] === SOLID || cost[ny * w + cx] === SOLID)) continue;
      const ng = gc + (d >= 4 ? SQRT2 : 1) * C * (cc + nc) * 0.5;
      if (seen[nk] !== stamp || ng < g[nk]) { seen[nk] = stamp; g[nk] = ng; parent[nk] = cur; push(nk, ng + hfn(nk)); }
    }
  }
  if (!found) return null;
  const path: number[] = [];
  for (let k = t; k !== -1; k = parent[k]) path.push(k);
  return path.reverse();
}

/** Cost of driving the straight segment a-b, or Infinity when it touches solid ground (or leaves the network when not allowed). */
function segmentCost(base: BaseGrid, mg: MoverGrid, a: Vec2, b: Vec2, allowOff: boolean): number {
  const C = base.cell;
  const len = dist(a, b);
  const steps = Math.max(1, Math.ceil(len / (C * 0.25)));
  const step = len / steps;
  let sum = 0;
  for (let s = 0; s <= steps; s++) {
    const x = a.x + ((b.x - a.x) * s) / steps, y = a.y + ((b.y - a.y) * s) / steps;
    const i = Math.floor(x / C), j = Math.floor(y / C);
    if (i < 0 || j < 0 || i >= base.w || j >= base.h) return Infinity;
    const k = j * base.w + i;
    const c = mg.cost[k];
    if (c === SOLID || (!allowOff && mg.off[k])) return Infinity;
    if (s > 0) sum += c * step;
  }
  return sum;
}

/** Any-angle smoothing: a shortcut is taken only when it is clear and no dearer than the grid path it replaces. */
function smooth(base: BaseGrid, mg: MoverGrid, cells: number[], pts: Vec2[]): Vec2[] {
  if (pts.length <= 2) return pts;
  const g = base.search.g;
  const out = [pts[0]];
  let anchor = 0;
  let offSince = mg.off[cells[0]] === 1;
  for (let k = 2; k < pts.length; k++) {
    offSince = offSince || mg.off[cells[k]] === 1 || mg.off[cells[k - 1]] === 1;
    const c = segmentCost(base, mg, pts[anchor], pts[k], offSince);
    if (c > g[cells[k]] - g[cells[anchor]] + 1e-6) {
      anchor = k - 1;
      out.push(pts[anchor]);
      offSince = mg.off[cells[anchor]] === 1 || mg.off[cells[k]] === 1;
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

// ---------------------------------------------------------------- stops

type ResolvedStop = { at: Vec2 | null; label: string };

function resolveStop(base: BaseGrid, site: Site, stop: SiteStop): ResolvedStop {
  if (stop.buildingId) {
    const b = base.buildings.find(x => x.id === stop.buildingId);
    if (!b) return { at: null, label: stop.label ?? 'Building' };
    const openings = b.doc.hall.openings;
    const o = stop.openingId ? openings.find(x => x.id === stop.openingId)
      : openings.find(x => x.kind === 'gate' && apronFor(b, x.id)) ?? openings.find(x => apronFor(b, x.id));
    if (!o) return { at: null, label: stop.label ?? b.name };
    const a = apronFor(b, o.id);
    if (a) return { at: a.stop, label: stop.label ?? o.name };
    // interior opening: still resolve to its outward side so the stop shows up where expected
    const mid = { x: (o.a.x + o.b.x) / 2, y: (o.a.y + o.b.y) / 2 };
    return { at: toSite(b, mid), label: stop.label ?? o.name };
  }
  if (stop.elementId) {
    const e = site.elements.find(x => x.id === stop.elementId);
    if (!e) return { at: null, label: stop.label ?? 'Site' };
    const label = stop.label ?? e.name ?? e.kind;
    if (e.position) return { at: e.position, label };
    if (e.polygon && e.polygon.length) return { at: centroid(e.polygon), label };
    if (e.path && e.path.length) return { at: pathMidpoint(e.path), label };
    return { at: null, label };
  }
  if (stop.point) return { at: stop.point, label: stop.label ?? 'Point' };
  return { at: null, label: stop.label ?? 'Stop' };
}

// ---------------------------------------------------------------- routing

let baseCache: { elements: SiteElement[]; width: number; depth: number; buildings: Project['buildings']; hall: Project['hall']; active: string; base: BaseGrid } | null = null;

function baseFor(p: Project): BaseGrid {
  const c = baseCache;
  if (c && c.elements === p.site.elements && c.width === p.site.width && c.depth === p.site.depth
    && c.buildings === p.buildings && c.hall === p.hall && c.active === p.activeBuildingId) return c.base;
  const base = buildBase(p);
  baseCache = { elements: p.site.elements, width: p.site.width, depth: p.site.depth, buildings: p.buildings, hall: p.hall, active: p.activeBuildingId, base };
  return base;
}

const cellCentre = (base: BaseGrid, k: number): Vec2 => ({ x: ((k % base.w) + 0.5) * base.cell, y: (((k / base.w) | 0) + 0.5) * base.cell });

function routeLeg(base: BaseGrid, mg: MoverGrid, a: ResolvedStop, b: ResolvedStop): { leg: SiteLeg; off: boolean } {
  const blockedLeg = (): { leg: SiteLeg; off: boolean } => {
    const path = a.at && b.at ? [a.at, b.at] : a.at ? [a.at] : b.at ? [b.at] : [];
    return { leg: { from: a.label, to: b.label, length: a.at && b.at ? dist(a.at, b.at) : 0, blocked: true, path }, off: false };
  };
  if (!a.at || !b.at) return blockedLeg();
  const s = snapCell(base, mg.cost, a.at), t = snapCell(base, mg.cost, b.at);
  if (s < 0 || t < 0) return blockedLeg();
  const cells = astar(base, mg.cost, s, t);
  if (!cells) return blockedLeg();
  const C = base.cell;
  const own = (p: Vec2, k: number) => (Math.floor(p.x / C) + Math.floor(p.y / C) * base.w === k ? p : cellCentre(base, k));
  const pts = cells.map(k => cellCentre(base, k));
  pts[0] = own(a.at, s);
  if (pts.length > 1) pts[pts.length - 1] = own(b.at, t); else pts.push(own(b.at, t));
  if (cells.length === 1) cells.push(t);
  const path = smooth(base, mg, cells, pts);
  let off = false;
  for (const k of cells) if (mg.off[k]) { off = true; break; }
  return { leg: { from: a.label, to: b.label, length: pathLength(path), blocked: false, path }, off };
}

export function routeSite(p: Project): SiteRoute[] {
  const base = baseFor(p);
  return p.site.flows.map(flow => {
    const mg = moverGrid(base, flow.mover);
    const stops = flow.stops.map(s => resolveStop(base, p.site, s));
    const legs: SiteLeg[] = [];
    let off = false;
    for (let i = 1; i < stops.length; i++) {
      const r = routeLeg(base, mg, stops[i - 1], stops[i]);
      legs.push(r.leg);
      off = off || r.off;
    }
    const path: Vec2[] = [];
    for (const leg of legs) {
      for (const q of leg.path) {
        const last = path[path.length - 1];
        if (!last || last.x !== q.x || last.y !== q.y) path.push(q);
      }
    }
    const length = legs.reduce((s, l) => s + l.length, 0);
    const blocked = legs.some(l => l.blocked) || stops.length < 2;
    return {
      flowId: flow.id, name: flow.name, mover: flow.mover, color: flow.color,
      path, legs, length, blocked,
      perDay: length * flow.tripsPerDay * 2,
      status: blocked ? 'blocked' : off && isGroundVehicle(flow.mover) ? 'tight' : 'ok',
    };
  });
}

type RouteEntry = { site: Site; buildings: Project['buildings']; hall: Project['hall']; active: string; routes: SiteRoute[] };
/** The latest layouts routed, newest first: two, so a view of the layout before a gesture and one of the live layout both stay cached. */
const routeCache: RouteEntry[] = [];

/** routeSite cached on the identity of the site, the buildings and the active building's hall. */
export function routeSiteMemo(p: Project): SiteRoute[] {
  const at = routeCache.findIndex(c => c.site === p.site && c.buildings === p.buildings && c.hall === p.hall && c.active === p.activeBuildingId);
  if (at >= 0) {
    const [hit] = routeCache.splice(at, 1);
    routeCache.unshift(hit);
    return hit.routes;
  }
  const routes = routeSite(p);
  routeCache.unshift({ site: p.site, buildings: p.buildings, hall: p.hall, active: p.activeBuildingId, routes });
  routeCache.length = Math.min(routeCache.length, 2);
  return routes;
}

// ---------------------------------------------------------------- crossings

function segHit(p: Vec2, p2: Vec2, q: Vec2, q2: Vec2): Vec2 | null {
  const rx = p2.x - p.x, ry = p2.y - p.y, sx = q2.x - q.x, sy = q2.y - q.y;
  const den = rx * sy - ry * sx;
  const qpx = q.x - p.x, qpy = q.y - p.y;
  if (Math.abs(den) < 1e-9) {
    // parallel: report the middle of a shared stretch when the two run on the same line
    const rl = Math.hypot(rx, ry);
    if (rl < 1e-9 || Math.abs(qpx * ry - qpy * rx) / rl > 0.5) return null;
    const t0 = (qpx * rx + qpy * ry) / (rl * rl), t1 = ((q2.x - p.x) * rx + (q2.y - p.y) * ry) / (rl * rl);
    const lo = Math.max(0, Math.min(t0, t1)), hi = Math.min(1, Math.max(t0, t1));
    if (hi < lo) return null;
    const t = (lo + hi) / 2;
    return { x: p.x + rx * t, y: p.y + ry * t };
  }
  const t = (qpx * sy - qpy * sx) / den, u = (qpx * ry - qpy * rx) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { x: p.x + rx * t, y: p.y + ry * t };
}

const MERGE = 3; // hits closer than this on the same pair of routes are one hotspot, m
const HEAVY: Mover[] = ['truck', 'forklift', 'aircraft'];

/** Safety hotspots where a vehicle or aircraft route crosses a pedestrian route. */
export function siteCrossings(routes: SiteRoute[]): SiteCrossing[] {
  const people = routes.filter(r => r.mover === 'person');
  const vehicles = routes.filter(r => r.mover !== 'person');
  const out: SiteCrossing[] = [];
  for (const v of vehicles) {
    const severity: SiteCrossing['severity'] = HEAVY.includes(v.mover) ? 'blocked' : 'tight';
    for (const pr of people) {
      const hits: Vec2[] = [];
      for (const vl of v.legs) {
        if (vl.blocked) continue;
        for (const pl of pr.legs) {
          if (pl.blocked) continue;
          for (let i = 1; i < vl.path.length; i++) {
            for (let j = 1; j < pl.path.length; j++) {
              const at = segHit(vl.path[i - 1], vl.path[i], pl.path[j - 1], pl.path[j]);
              if (at && !hits.some(h => dist(h, at) < MERGE)) hits.push(at);
            }
          }
        }
      }
      for (const at of hits) out.push({ at, a: v.flowId, b: pr.flowId, severity });
    }
  }
  return out;
}

const crossingMemo = new WeakMap<SiteRoute[], SiteCrossing[]>();

export function siteCrossingsMemo(routes: SiteRoute[]): SiteCrossing[] {
  let c = crossingMemo.get(routes);
  if (!c) { c = siteCrossings(routes); crossingMemo.set(routes, c); }
  return c;
}

/** One categorical state for all site routes plus the number of vehicle/people crossings. */
export function siteStatus(p: Project): { routes: SiteLevel; crossings: number } {
  const routes = routeSiteMemo(p);
  const level: SiteLevel = routes.some(r => r.blocked) ? 'blocked' : routes.some(r => r.status === 'tight') ? 'tight' : 'ok';
  return { routes: level, crossings: siteCrossingsMemo(routes).length };
}
