import type { Hall, Item, Project, Vec2 } from '../core/types';
import { bounds, dist, footprint, pointInPoly, toPlan } from '../core/geometry';

// Material routes between flow stations on a 0.1 m occupancy grid.
// Obstacles (equipment footprints and wall pieces between openings) are grown by half a cart width,
// so any free cell is a position the centre of a cart can occupy.

export type Leg = { from: string; to: string; path: Vec2[]; length: number; blocked: boolean };
export type RouteResult = { flowId: string; legs: Leg[]; total: number; perDay: number; blockedCount: number };

export const CELL = 0.1;          // grid resolution, m
export const INFLATE = 0.35;      // half a cart width, m
export const PORT_OFFSET = 0.5;   // pick-up point in front of an item, m
const SNAP_RADIUS = 1.5;          // how far a port may move to reach free floor, m
const OVERHEAD = 2.0;             // items mounted at least this high leave the floor free
const SQRT2 = Math.SQRT2;

export interface Grid { w: number; h: number; blocked: Uint8Array }

function distToSeg(px: number, py: number, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((px - a.x) * dx + (py - a.y) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
}

function distToPoly(px: number, py: number, poly: Vec2[]): number {
  if (pointInPoly({ x: px, y: py }, poly)) return 0;
  let d = Infinity;
  for (let i = 0; i < poly.length; i++) d = Math.min(d, distToSeg(px, py, poly[i], poly[(i + 1) % poly.length]));
  return d;
}

/** Solid wall pieces left after cutting out the openings that lie on the wall line. */
function wallPieces(hall: Hall): Vec2[][] {
  const out: Vec2[][] = [];
  for (const w of hall.walls) {
    const ux = w.b.x - w.a.x, uy = w.b.y - w.a.y;
    const L = Math.hypot(ux, uy);
    if (L < 1e-6) continue;
    const dx = ux / L, dy = uy / L;
    const tol = w.thickness / 2 + 0.05;
    const along = (p: Vec2) => (p.x - w.a.x) * dx + (p.y - w.a.y) * dy;
    const off = (p: Vec2) => Math.abs((p.x - w.a.x) * dy - (p.y - w.a.y) * dx);
    const cuts: [number, number][] = [];
    for (const o of hall.openings) {
      if (off(o.a) > tol || off(o.b) > tol) continue;
      const t0 = Math.max(0, Math.min(along(o.a), along(o.b)));
      const t1 = Math.min(L, Math.max(along(o.a), along(o.b)));
      if (t1 > t0) cuts.push([t0, t1]);
    }
    cuts.sort((p, q) => p[0] - q[0]);
    const spans: [number, number][] = [];
    let cur = 0;
    for (const [c0, c1] of cuts) {
      if (c0 > cur) spans.push([cur, c0]);
      cur = Math.max(cur, c1);
    }
    if (cur < L) spans.push([cur, L]);
    const nx = -dy * w.thickness / 2, ny = dx * w.thickness / 2;
    for (const [s0, s1] of spans) {
      if (s1 - s0 < 1e-6) continue;
      const a = { x: w.a.x + dx * s0, y: w.a.y + dy * s0 }, b = { x: w.a.x + dx * s1, y: w.a.y + dy * s1 };
      out.push([
        { x: a.x + nx, y: a.y + ny }, { x: b.x + nx, y: b.y + ny },
        { x: b.x - nx, y: b.y - ny }, { x: a.x - nx, y: a.y - ny },
      ]);
    }
  }
  return out;
}

export function buildGrid(hall: Hall, items: Item[], inflate = INFLATE): Grid {
  const w = Math.max(1, Math.ceil(hall.width / CELL)), h = Math.max(1, Math.ceil(hall.depth / CELL));
  const blocked = new Uint8Array(w * h);
  const mark = (poly: Vec2[]) => {
    const b = bounds(poly);
    const i0 = Math.max(0, Math.floor((b.x0 - inflate) / CELL)), i1 = Math.min(w - 1, Math.floor((b.x1 + inflate) / CELL));
    const j0 = Math.max(0, Math.floor((b.y0 - inflate) / CELL)), j1 = Math.min(h - 1, Math.floor((b.y1 + inflate) / CELL));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const k = j * w + i;
        if (blocked[k]) continue;
        if (distToPoly((i + 0.5) * CELL, (j + 0.5) * CELL, poly) <= inflate) blocked[k] = 1;
      }
    }
  };
  for (const it of items) {
    if (it.elevation >= OVERHEAD || it.size.w <= 0 || it.size.d <= 0) continue;
    mark(footprint(it));
  }
  for (const piece of wallPieces(hall)) mark(piece);
  return { w, h, blocked };
}

/** Point PORT_OFFSET in front of the footprint (front = local +y). */
export function portPoint(it: Pick<Item, 'position' | 'rotation' | 'size'>): Vec2 {
  return toPlan(it, 0, it.size.d / 2 + PORT_OFFSET);
}

/** Nearest free cell to p within SNAP_RADIUS, or -1. */
export function snapCell(g: Grid, p: Vec2, radius = SNAP_RADIUS): number {
  const ci = Math.floor(p.x / CELL), cj = Math.floor(p.y / CELL);
  const R = Math.ceil(radius / CELL);
  let best = -1, bestD = radius * radius;
  for (let j = Math.max(0, cj - R); j <= Math.min(g.h - 1, cj + R); j++) {
    for (let i = Math.max(0, ci - R); i <= Math.min(g.w - 1, ci + R); i++) {
      if (g.blocked[j * g.w + i]) continue;
      const dx = (i + 0.5) * CELL - p.x, dy = (j + 0.5) * CELL - p.y;
      const d = dx * dx + dy * dy;
      if (d <= bestD) { bestD = d; best = j * g.w + i; }
    }
  }
  return best;
}

/** 8-connected A* with octile heuristic, no corner cutting. Returns cell indices start..goal. */
export function astar(g: Grid, s: number, t: number): number[] | null {
  if (s === t) return [s];
  const { w, h, blocked } = g;
  const n = w * h;
  const gs = new Float64Array(n).fill(Infinity);
  const parent = new Int32Array(n).fill(-1);
  const closed = new Uint8Array(n);
  const tx = t % w, ty = (t / w) | 0;
  const hfn = (k: number) => {
    const dx = Math.abs((k % w) - tx), dy = Math.abs(((k / w) | 0) - ty);
    return dx + dy + (SQRT2 - 2) * Math.min(dx, dy);
  };
  // binary min-heap of (node, f), lazy deletion
  const hn: number[] = [], hf: number[] = [];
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
    if (hn.length) {
      let i = 0;
      const len = hn.length;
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
  gs[s] = 0;
  push(s, hfn(s));
  const DX = [1, -1, 0, 0, 1, 1, -1, -1], DY = [0, 0, 1, -1, 1, -1, 1, -1];
  while (hn.length) {
    const cur = pop();
    if (closed[cur]) continue;
    if (cur === t) break;
    closed[cur] = 1;
    const cx = cur % w, cy = (cur / w) | 0;
    for (let d = 0; d < 8; d++) {
      const nx = cx + DX[d], ny = cy + DY[d];
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const nk = ny * w + nx;
      if (blocked[nk] || closed[nk]) continue;
      if (d >= 4 && (blocked[cy * w + nx] || blocked[ny * w + cx])) continue;
      const ng = gs[cur] + (d >= 4 ? SQRT2 : 1);
      if (ng < gs[nk]) { gs[nk] = ng; parent[nk] = cur; push(nk, ng + hfn(nk)); }
    }
  }
  if (parent[t] < 0) return null;
  const path: number[] = [];
  for (let k = t; k !== -1; k = parent[k]) path.push(k);
  return path.reverse();
}

/** True when the straight segment a-b (metres) crosses only free cells. */
function lineOfSight(g: Grid, a: Vec2, b: Vec2): boolean {
  const len = dist(a, b);
  const steps = Math.max(1, Math.ceil(len / (CELL * 0.25)));
  for (let s = 0; s <= steps; s++) {
    const x = a.x + ((b.x - a.x) * s) / steps, y = a.y + ((b.y - a.y) * s) / steps;
    const i = Math.floor(x / CELL), j = Math.floor(y / CELL);
    if (i < 0 || j < 0 || i >= g.w || j >= g.h || g.blocked[j * g.w + i]) return false;
  }
  return true;
}

function smooth(g: Grid, pts: Vec2[]): Vec2[] {
  if (pts.length <= 2) return pts;
  const out = [pts[0]];
  let anchor = 0;
  for (let k = 2; k < pts.length; k++) {
    if (!lineOfSight(g, pts[anchor], pts[k])) { anchor = k - 1; out.push(pts[anchor]); }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

const pathLength = (pts: Vec2[]) => pts.reduce((s, p, i) => (i ? s + dist(pts[i - 1], p) : 0), 0);

let gridCache: { hall: Hall; items: Item[]; grid: Grid } | null = null;

function gridFor(p: Project): Grid {
  if (gridCache && gridCache.hall === p.hall && gridCache.items === p.items) return gridCache.grid;
  const grid = buildGrid(p.hall, p.items);
  gridCache = { hall: p.hall, items: p.items, grid };
  return grid;
}

export function routeFlows(p: Project): RouteResult[] {
  // The occupancy grid is built only when some flow has a leg to route.
  let built: Grid | null = null;
  const g = () => (built ??= gridFor(p));
  const byId = new Map(p.items.map(i => [i.id, i]));
  const ports = new Map<string, { raw: Vec2; cell: number; at: Vec2 }>();
  const port = (id: string) => {
    let pt = ports.get(id);
    if (!pt) {
      const grid = g();
      const raw = portPoint(byId.get(id)!);
      const cell = snapCell(grid, raw);
      const centre = cell < 0 ? raw : { x: ((cell % grid.w) + 0.5) * CELL, y: (((cell / grid.w) | 0) + 0.5) * CELL };
      pt = { raw, cell, at: cell >= 0 && dist(raw, centre) <= CELL && lineOfSight(grid, raw, centre) ? raw : centre };
      ports.set(id, pt);
    }
    return pt;
  };
  const legCache = new Map<string, Leg>();

  return p.flows.map(flow => {
    const steps = flow.steps.filter(s => byId.has(s.itemId));
    const legs: Leg[] = [];
    for (let i = 1; i < steps.length; i++) {
      const from = steps[i - 1].itemId, to = steps[i].itemId;
      const key = `${from}>${to}`;
      let leg = legCache.get(key);
      if (!leg) {
        const a = port(from), b = port(to), grid = g();
        const cells = from === to ? null : a.cell >= 0 && b.cell >= 0 ? astar(grid, a.cell, b.cell) : null;
        if (from === to) {
          leg = { from, to, path: [a.at, a.at], length: 0, blocked: false };
        } else if (!cells) {
          leg = { from, to, path: [a.raw, b.raw], length: dist(a.raw, b.raw), blocked: true };
        } else {
          const pts = cells.map(k => ({ x: ((k % grid.w) + 0.5) * CELL, y: (((k / grid.w) | 0) + 0.5) * CELL }));
          pts[0] = a.at;
          if (pts.length > 1) pts[pts.length - 1] = b.at; else pts.push(b.at);
          const path = smooth(grid, pts);
          leg = { from, to, path, length: pathLength(path), blocked: false };
        }
        legCache.set(key, leg);
      }
      legs.push(leg);
    }
    const total = legs.reduce((s, l) => s + l.length, 0);
    return {
      flowId: flow.id, legs, total,
      perDay: total * flow.batchesPerDay,
      blockedCount: legs.filter(l => l.blocked).length,
    };
  });
}

const memo = new WeakMap<Project, RouteResult[]>();

/** routeFlows cached on project identity (every edit produces a new project object). */
export function routeFlowsMemo(p: Project): RouteResult[] {
  let r = memo.get(p);
  if (!r) { r = routeFlows(p); memo.set(p, r); }
  return r;
}
