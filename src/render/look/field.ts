import type { Project, Vec2 } from '../../core/types';
import { bounds, footprint, pointInPoly } from '../../core/geometry';
import { allStatuses, clearanceSides, corridorStretches, doorZones, type Status } from '../../analysis/status';
import { buildGrid, routeFlowsMemo } from '../../analysis/route';
import { stationLoad } from '../../analysis/station';
import { STATUS_VALUE } from './ramps';
import type { LensId } from './lensStore';

// Floor-sized data fields for the lenses: an RGBA8 grid over the active building's floor.
//   R = value × coverage (premultiplied, so filtering never blends a value with empty floor)
//   G = hatch (keep-out areas)   B = colours equipment standing here   A = coverage

export const FIELD_CELL = 0.1;
export const FIELD_MAX = 1024;
/** Walking-distance grid for the Safety lens, metres per cell. */
export const SAFETY_CELL = 0.3;
/** Walking distance that reads fully red, metres. */
export const SAFETY_FAR = 30;
/** Width of a route band in the Flow lens, metres. */
export const FLOW_WIDTH = 0.7;
const OVERHEAD = 2.1;

export interface Field { cols: number; rows: number; cell: number; data: Uint8Array }

export function fieldDims(width: number, depth: number): { cols: number; rows: number; cell: number } {
  const longest = Math.max(width, depth, FIELD_CELL);
  const cell = Math.max(FIELD_CELL, longest / FIELD_MAX);
  const n = (len: number) => Math.min(FIELD_MAX, Math.max(1, Math.ceil(len / cell - 1e-6)));
  return { cols: n(width), rows: n(depth), cell };
}

class Raster {
  readonly data: Uint8Array;
  readonly cols: number;
  readonly rows: number;
  readonly cell: number;
  constructor(cols: number, rows: number, cell: number) {
    this.cols = cols; this.rows = rows; this.cell = cell;
    this.data = new Uint8Array(cols * rows * 4);
  }
  put(k: number, v: number, a: number, obj = 0, hatch = 0) {
    const d = this.data, o = k * 4;
    const A = Math.max(0, Math.min(255, Math.round(a)));
    d[o] = Math.round(Math.max(0, Math.min(1, v)) * A);
    d[o + 1] = hatch;
    d[o + 2] = obj;
    d[o + 3] = A;
  }
  /** Calls fn(k, x, y) for every cell whose centre lies in the box. */
  each(x0: number, y0: number, x1: number, y1: number, fn: (k: number, x: number, y: number) => void) {
    const c = this.cell;
    const i0 = Math.max(0, Math.floor(x0 / c)), i1 = Math.min(this.cols - 1, Math.ceil(x1 / c));
    const j0 = Math.max(0, Math.floor(y0 / c)), j1 = Math.min(this.rows - 1, Math.ceil(y1 / c));
    for (let j = j0; j <= j1; j++) {
      const y = (j + 0.5) * c;
      for (let i = i0; i <= i1; i++) fn(j * this.cols + i, (i + 0.5) * c, y);
    }
  }
  fillPoly(poly: Vec2[], v: number, a: number, obj = 0, hatch = 0) {
    if (poly.length < 3) return;
    const b = bounds(poly);
    const p = { x: 0, y: 0 };
    this.each(b.x0, b.y0, b.x1, b.y1, (k, x, y) => {
      p.x = x; p.y = y;
      if (pointInPoly(p, poly)) this.put(k, v, a, obj, hatch);
    });
  }
  field(): Field { return { cols: this.cols, rows: this.rows, cell: this.cell, data: this.data }; }
}

function distToSeg(px: number, py: number, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((px - a.x) * dx + (py - a.y) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
}

const COVER: Record<Status, number> = { ok: 70, tight: 200, blocked: 225 };
const RANK: Record<Status, number> = { ok: 0, tight: 1, blocked: 2 };

// ---------------------------------------------------------------- status

function statusField(p: Project, r: Raster) {
  const statuses = allStatuses(p);
  const layers: { poly: Vec2[]; status: Status; hatch?: boolean }[] = [];

  const doorItems = p.items.filter(i => statuses.get(i.id)?.reasons.includes('door')).map(i => bounds(footprint(i)));
  for (const z of doorZones(p)) {
    const zb = bounds(z.poly);
    const hit = doorItems.some(b => b.x0 < zb.x1 && zb.x0 < b.x1 && b.y0 < zb.y1 && zb.y0 < b.y1);
    layers.push({ poly: z.poly, status: hit ? 'tight' : 'ok' });
  }
  for (const it of p.items) {
    if (it.elevation >= OVERHEAD) continue;
    for (const s of clearanceSides(p, it)) layers.push(s);
  }
  for (const s of corridorStretches(p)) layers.push({ poly: s.poly, status: s.status, hatch: true });

  layers.sort((a, b) => RANK[a.status] - RANK[b.status]);
  for (const l of layers) r.fillPoly(l.poly, STATUS_VALUE[l.status], COVER[l.status], 0, l.hatch ? 255 : 0);

  for (const it of [...p.items].sort((a, b) => a.elevation - b.elevation)) {
    // Ready equipment stays calm; tight and blocked carry full colour.
    const s = statuses.get(it.id)?.status ?? 'ok';
    r.fillPoly(footprint(it), STATUS_VALUE[s], s === 'ok' ? 150 : 255, 255);
  }
}

// ---------------------------------------------------------------- flow

function boxBlur(src: Float32Array, cols: number, rows: number, rad: number): Float32Array {
  if (rad < 1) return src;
  const tmp = new Float32Array(src.length), out = new Float32Array(src.length);
  const n = rad * 2 + 1;
  for (let j = 0; j < rows; j++) {
    let s = 0;
    const row = j * cols;
    for (let i = -rad; i <= rad; i++) s += src[row + Math.min(cols - 1, Math.max(0, i))];
    for (let i = 0; i < cols; i++) {
      tmp[row + i] = s / n;
      s += src[row + Math.min(cols - 1, i + rad + 1)] - src[row + Math.max(0, i - rad)];
    }
  }
  for (let i = 0; i < cols; i++) {
    let s = 0;
    for (let j = -rad; j <= rad; j++) s += tmp[Math.min(rows - 1, Math.max(0, j)) * cols + i];
    for (let j = 0; j < rows; j++) {
      out[j * cols + i] = s / n;
      s += tmp[Math.min(rows - 1, j + rad + 1) * cols + i] - tmp[Math.max(0, j - rad) * cols + i];
    }
  }
  return out;
}

function flowField(p: Project, r: Raster) {
  const { cols, rows, cell } = r;
  const routes = routeFlowsMemo(p);
  const maxDay = Math.max(0, ...routes.map(x => x.perDay));
  const acc = new Float32Array(cols * rows);
  const stamp = new Uint16Array(cols * rows);
  const half = FLOW_WIDTH / 2;
  routes.forEach((rr, fi) => {
    const w = maxDay > 0 ? rr.perDay / maxDay : 1;
    if (w <= 0) return;
    const id = (fi % 65535) + 1;
    for (const leg of rr.legs) {
      for (let s = 1; s < leg.path.length; s++) {
        const a = leg.path[s - 1], b = leg.path[s];
        r.each(Math.min(a.x, b.x) - half, Math.min(a.y, b.y) - half, Math.max(a.x, b.x) + half, Math.max(a.y, b.y) + half, (k, x, y) => {
          if (stamp[k] === id || distToSeg(x, y, a, b) > half) return;
          stamp[k] = id;
          acc[k] += w;
        });
      }
    }
  });
  const rad = Math.max(1, Math.round(0.25 / cell));
  const heat = boxBlur(boxBlur(acc, cols, rows, rad), cols, rows, rad);
  let max = 0;
  for (let k = 0; k < heat.length; k++) if (heat[k] > max) max = heat[k];
  if (max > 0) {
    for (let k = 0; k < heat.length; k++) {
      const v = heat[k] / max;
      if (v < 0.01) continue;
      r.put(k, v, Math.min(1, v * 3.5) * 235);
    }
  }
  const seen = new Set<string>();
  for (const f of p.flows) for (const s of f.steps) {
    if (seen.has(s.itemId)) continue;
    seen.add(s.itemId);
    const it = p.items.find(i => i.id === s.itemId);
    const load = it && stationLoad(p, it.id);
    if (!it || !load) continue;
    r.fillPoly(footprint(it), Math.min(1, load.utilisation), 255, 255);
  }
}

// ---------------------------------------------------------------- safety

/** Walking distance (metres) from every cell of a coarse grid to the nearest door or emergency exit. */
export function exitDistances(p: Project, cellM = SAFETY_CELL): { cols: number; rows: number; cell: number; dist: Float64Array; blocked: Uint8Array } {
  const fine = buildGrid(p.hall, p.items, 0.2);
  const ratio = Math.max(1, Math.round(cellM / 0.1));
  const cols = Math.max(1, Math.ceil(fine.w / ratio)), rows = Math.max(1, Math.ceil(fine.h / ratio));
  const blocked = new Uint8Array(cols * rows);
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    let hit = 0, all = 0;
    for (let y = j * ratio; y < Math.min(fine.h, (j + 1) * ratio); y++) for (let x = i * ratio; x < Math.min(fine.w, (i + 1) * ratio); x++) {
      all++;
      hit += fine.blocked[y * fine.w + x];
    }
    if (all && hit * 2 >= all) blocked[j * cols + i] = 1;
  }
  const cell = ratio * 0.1;
  const dist = new Float64Array(cols * rows).fill(Infinity);
  const heap: number[] = [], hd: number[] = [];
  const push = (k: number, d: number) => {
    let i = heap.length; heap.push(k); hd.push(d);
    while (i > 0) { const q = (i - 1) >> 1; if (hd[q] <= d) break; heap[i] = heap[q]; hd[i] = hd[q]; i = q; }
    heap[i] = k; hd[i] = d;
  };
  const pop = () => {
    const top = heap[0], topD = hd[0];
    const lk = heap.pop()!, ld = hd.pop()!;
    if (heap.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= heap.length) break;
        if (c + 1 < heap.length && hd[c + 1] < hd[c]) c++;
        if (hd[c] >= ld) break;
        heap[i] = heap[c]; hd[i] = hd[c]; i = c;
      }
      heap[i] = lk; hd[i] = ld;
    }
    return [top, topD] as const;
  };
  const seed = (pt: Vec2) => {
    const ci = Math.floor(pt.x / cell), cj = Math.floor(pt.y / cell);
    let best = -1, bd = Infinity;
    for (let j = cj - 2; j <= cj + 2; j++) for (let i = ci - 2; i <= ci + 2; i++) {
      if (i < 0 || j < 0 || i >= cols || j >= rows || blocked[j * cols + i]) continue;
      const d = Math.hypot((i + 0.5) * cell - pt.x, (j + 0.5) * cell - pt.y);
      if (d < bd) { bd = d; best = j * cols + i; }
    }
    if (best >= 0 && bd < dist[best]) { dist[best] = bd; push(best, bd); }
  };
  for (const o of p.hall.openings) {
    if (o.kind !== 'door' && o.kind !== 'emergency') continue;
    const len = Math.hypot(o.b.x - o.a.x, o.b.y - o.a.y);
    const n = Math.max(1, Math.ceil(len / (cell / 2)));
    for (let s = 0; s <= n; s++) seed({ x: o.a.x + ((o.b.x - o.a.x) * s) / n, y: o.a.y + ((o.b.y - o.a.y) * s) / n });
  }
  const DX = [1, -1, 0, 0, 1, 1, -1, -1], DY = [0, 0, 1, -1, 1, -1, 1, -1];
  while (heap.length) {
    const [k, d] = pop();
    if (d > dist[k]) continue;
    const x = k % cols, y = (k / cols) | 0;
    for (let q = 0; q < 8; q++) {
      const nx = x + DX[q], ny = y + DY[q];
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
      const nk = ny * cols + nx;
      if (blocked[nk]) continue;
      if (q >= 4 && (blocked[y * cols + nx] || blocked[ny * cols + x])) continue;
      const nd = d + (q >= 4 ? Math.SQRT2 : 1) * cell;
      if (nd < dist[nk]) { dist[nk] = nd; push(nk, nd); }
    }
  }
  return { cols, rows, cell, dist, blocked };
}

function safetyField(p: Project, r: Raster) {
  const g = exitDistances(p);
  const free = p.items.filter(i => i.elevation < OVERHEAD).map(i => ({ fp: footprint(i), b: bounds(footprint(i)) }));
  const under = (x: number, y: number) => free.some(f => x >= f.b.x0 && x <= f.b.x1 && y >= f.b.y0 && y <= f.b.y1 && pointInPoly({ x, y }, f.fp));
  const nearest = (x: number, y: number): number => {
    // Next to walls and equipment every surrounding coarse cell can be taken; borrow the closest reachable one.
    const ci = Math.floor(x / g.cell), cj = Math.floor(y / g.cell);
    let best = Infinity, bd = Infinity;
    for (let j = cj - 2; j <= cj + 2; j++) for (let i = ci - 2; i <= ci + 2; i++) {
      if (i < 0 || j < 0 || i >= g.cols || j >= g.rows) continue;
      const d = g.dist[j * g.cols + i];
      if (!Number.isFinite(d)) continue;
      const e = Math.hypot((i + 0.5) * g.cell - x, (j + 0.5) * g.cell - y);
      if (e < bd) { bd = e; best = d + e; }
    }
    return best;
  };
  const sample = (x: number, y: number): number => {
    // Bilinear over the four nearest coarse cells that are reachable.
    const fx = x / g.cell - 0.5, fy = y / g.cell - 0.5;
    const i0 = Math.floor(fx), j0 = Math.floor(fy);
    let s = 0, wsum = 0;
    for (let dj = 0; dj <= 1; dj++) for (let di = 0; di <= 1; di++) {
      const i = Math.min(g.cols - 1, Math.max(0, i0 + di)), j = Math.min(g.rows - 1, Math.max(0, j0 + dj));
      const d = g.dist[j * g.cols + i];
      if (!Number.isFinite(d)) continue;
      const w = (di ? fx - i0 : 1 - (fx - i0)) * (dj ? fy - j0 : 1 - (fy - j0));
      s += d * w; wsum += w;
    }
    return wsum > 1e-6 ? s / wsum : nearest(x, y);
  };
  const W = p.hall.width, D = p.hall.depth;
  r.each(0, 0, W, D, (k, x, y) => {
    if (x > W || y > D || under(x, y)) return;
    const d = sample(x, y);
    if (Number.isFinite(d)) { r.put(k, d / SAFETY_FAR, 215); return; }
    // No way out from a free cell: an enclosed pocket reads red.
    const ci = Math.min(g.cols - 1, Math.floor(x / g.cell)), cj = Math.min(g.rows - 1, Math.floor(y / g.cell));
    if (!g.blocked[cj * g.cols + ci]) r.put(k, 1, 215);
  });
  for (const z of p.zones) if (z.kind === 'keepout') r.fillPoly(z.polygon, 1, 255, 0, 255);
}

// ---------------------------------------------------------------- entry

/** The data field for a lens over the active building's floor, or null for lenses without one. */
export function buildField(p: Project, lens: LensId): Field | null {
  if (lens !== 'status' && lens !== 'flow' && lens !== 'safety') return null;
  const { cols, rows, cell } = fieldDims(p.hall.width, p.hall.depth);
  const r = new Raster(cols, rows, cell);
  if (lens === 'status') statusField(p, r);
  else if (lens === 'flow') flowField(p, r);
  else safetyField(p, r);
  return r.field();
}

/** Value (0..1) and coverage (0..1) at a plan point, for tests and probes. */
export function fieldAt(f: Field, x: number, y: number): { v: number; a: number; obj: number; hatch: number } {
  const i = Math.min(f.cols - 1, Math.max(0, Math.floor(x / f.cell)));
  const j = Math.min(f.rows - 1, Math.max(0, Math.floor(y / f.cell)));
  const o = (j * f.cols + i) * 4, d = f.data;
  const a = d[o + 3] / 255;
  return { v: d[o + 3] ? d[o] / d[o + 3] : 0, a, obj: d[o + 2] / 255, hatch: d[o + 1] / 255 };
}
