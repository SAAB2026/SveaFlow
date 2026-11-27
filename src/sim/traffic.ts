import type { Id, Mover, Project, Vec2 } from '../core/types';
import { siteCrossingsMemo, routeSiteMemo, type SiteCrossing } from '../analysis/siteRoute';
import type { Scenario } from './engine';
import { simulateBuildingMemo, type FactoryLog } from './factory';
import { simulateSiteMemo, type MoverSegment, type SiteLog, type SiteTrack } from './site';

// Where traffic goes over the day. Each pass adds its weight (vehicles 3, people 1) once to every cell it
// crosses, per quarter-hour and for the whole day, saturating at 255. Conflict moments compare, at every
// place a vehicle route crosses a walking route, when vehicles and people are within 3 m of it.

export const BIN_MIN = 15;
export const INDOOR_CELL = 0.25;
export const SITE_CELL = 1;
export const MAX_CELLS = 256;
export const NEAR_M = 3;

export const weightOf = (m: Mover | undefined) => (m && m !== 'person' ? 3 : 1);

export interface Raster {
  cell: number; w: number; h: number;
  /** Minute at the start of bins[0]; each bin covers BIN_MIN minutes. */
  t0: number;
  bins: Uint8Array[];
  total: Uint8Array;
  /** Highest value in total. */
  peak: number;
}

function makeRaster(width: number, depth: number, base: number, t0: number, t1: number): Raster {
  const cell = Math.max(base, width / MAX_CELLS, depth / MAX_CELLS);
  const w = Math.max(1, Math.min(MAX_CELLS, Math.ceil(width / cell)));
  const h = Math.max(1, Math.min(MAX_CELLS, Math.ceil(depth / cell)));
  const start = Math.floor(t0 / BIN_MIN) * BIN_MIN;
  const n = Math.max(1, Math.ceil((t1 - start) / BIN_MIN));
  return { cell, w, h, t0: start, bins: Array.from({ length: n }, () => new Uint8Array(w * h)), total: new Uint8Array(w * h), peak: 0 };
}

/**
 * Add one pass along `path` (from distance d0 to d1, either direction) taking t0..t1 minutes.
 * A cell counts once per pass in the day total and once per quarter-hour it is crossed in.
 */
function addPass(r: Raster, path: Vec2[], cum: number[], d0: number, d1: number, t0: number, t1: number, weight: number) {
  const span = Math.abs(d1 - d0);
  const step = r.cell / 2;
  const n = Math.max(1, Math.ceil(span / step));
  const seenDay = new Set<number>();
  let lastKey = -1;
  let seg = 1;
  const dir = d1 >= d0 ? 1 : -1;
  if (dir < 0) seg = path.length - 1;
  for (let s = 0; s <= n; s++) {
    const d = d0 + ((d1 - d0) * s) / n;
    // walk the edge cursor in the direction of travel
    if (dir > 0) while (seg < path.length - 1 && cum[seg] < d) seg++;
    else while (seg > 1 && cum[seg - 1] > d) seg--;
    const a = path[seg - 1], b = path[seg];
    const l = cum[seg] - cum[seg - 1];
    const u = l > 0 ? Math.max(0, Math.min(1, (d - cum[seg - 1]) / l)) : 0;
    const x = a.x + (b.x - a.x) * u, y = a.y + (b.y - a.y) * u;
    const i = Math.floor(x / r.cell), j = Math.floor(y / r.cell);
    if (i < 0 || j < 0 || i >= r.w || j >= r.h) continue;
    const c = j * r.w + i;
    const t = t0 + ((t1 - t0) * s) / n;
    const bin = Math.min(r.bins.length - 1, Math.max(0, Math.floor((t - r.t0) / BIN_MIN)));
    const key = bin * r.w * r.h + c;
    if (key !== lastKey) {
      lastKey = key;
      const B = r.bins[bin];
      B[c] = Math.min(255, B[c] + weight);
    }
    if (!seenDay.has(c)) {
      seenDay.add(c);
      r.total[c] = Math.min(255, r.total[c] + weight);
    }
  }
}

const cumOf = (path: Vec2[]) => {
  const cum = [0];
  for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y));
  return cum;
};

const finish = (r: Raster) => { let p = 0; for (const v of r.total) if (v > p) p = v; r.peak = p; return r; };

const indoorMemo = new WeakMap<FactoryLog, Raster>();

/** Material traffic inside the active building from a factory log, 0.25 m cells. */
export function indoorTrafficOf(log: FactoryLog, hall: { width: number; depth: number }): Raster {
  let r = indoorMemo.get(log);
  if (r) return r;
  r = makeRaster(hall.width, hall.depth, INDOOR_CELL, log.start, log.end);
  const legs = new Map(log.routes.map(rt => [rt.flowId, rt.legs.map(l => ({ path: l.path, cum: cumOf(l.path) }))]));
  const mover = new Map(log.jobs.map(j => [j.flowId, j.mover]));
  for (const s of log.segments) {
    if (s.kind !== 'travel' || s.leg === undefined) continue;
    const leg = legs.get(s.flowId)?.[s.leg];
    if (!leg || leg.path.length < 2) continue;
    addPass(r, leg.path, leg.cum, 0, leg.cum[leg.cum.length - 1], s.t0, s.t1, weightOf(mover.get(s.flowId)));
  }
  indoorMemo.set(log, finish(r));
  return r;
}

const siteMemo = new WeakMap<SiteLog, Raster>();

/** Vehicle and people traffic over the compound from a site log, 1 m cells. */
export function siteTrafficOf(log: SiteLog, site: { width: number; depth: number }): Raster {
  let r = siteMemo.get(log);
  if (r) return r;
  r = makeRaster(site.width, site.depth, SITE_CELL, log.start, log.end);
  for (const s of log.segments) {
    if (s.kind !== 'move') continue;
    const tr = log.tracks.get(s.flowId);
    if (!tr) continue;
    addPass(r, tr.path, tr.cum, tr.cum[s.i0], tr.cum[s.i1], s.t0, s.t1, weightOf(s.mover));
  }
  siteMemo.set(log, finish(r));
  return r;
}

export const indoorTraffic = (p: Project, sc: Scenario) => indoorTrafficOf(simulateBuildingMemo(p, sc), p.hall);
export const siteTraffic = (p: Project, sc: Scenario) => siteTrafficOf(simulateSiteMemo(p, sc), p.site);

// ---------------------------------------------------------------- conflict moments

export type ConflictLevel = 'clear' | 'occasional' | 'frequent';
export const FREQUENT_MOMENTS = 4;

export interface ConflictMoment {
  at: Vec2; a: Id; b: Id;
  severity: SiteCrossing['severity'];
  level: ConflictLevel;
  /** Merged spans when a vehicle and a person are both within NEAR_M of the crossing. */
  windows: { t0: number; t1: number }[];
  vehiclePasses: number;
  personPasses: number;
}

/** Route-distance spans of the polyline that lie within r of c. */
function nearSpans(path: Vec2[], cum: number[], c: Vec2, r: number): [number, number][] {
  const out: [number, number][] = [];
  const r2 = r * r;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    const dx = b.x - a.x, dy = b.y - a.y;
    const L2 = dx * dx + dy * dy;
    const fx = a.x - c.x, fy = a.y - c.y;
    let s0: number, s1: number;
    if (L2 < 1e-12) {
      if (fx * fx + fy * fy > r2) continue;
      s0 = 0; s1 = 0;
    } else {
      // |a + s(b-a) - c|^2 = r^2, s in [0,1]
      const B = 2 * (fx * dx + fy * dy), C = fx * fx + fy * fy - r2;
      const disc = B * B - 4 * L2 * C;
      if (disc < 0) continue;
      const q = Math.sqrt(disc);
      s0 = Math.max(0, (-B - q) / (2 * L2));
      s1 = Math.min(1, (-B + q) / (2 * L2));
      if (s1 < s0) continue;
    }
    const L = cum[i] - cum[i - 1];
    const span: [number, number] = [cum[i - 1] + s0 * L, cum[i - 1] + s1 * L];
    const last = out[out.length - 1];
    if (last && span[0] <= last[1] + 1e-6) last[1] = Math.max(last[1], span[1]);
    else out.push(span);
  }
  return out;
}

/** Time spans in which the mover of a segment is within r of c. */
function nearTimes(track: SiteTrack, seg: MoverSegment, spans: [number, number][]): [number, number][] {
  const d0 = track.cum[seg.i0], d1 = track.cum[seg.i1];
  const out: [number, number][] = [];
  if (seg.kind === 'dwell' || Math.abs(d1 - d0) < 1e-9) {
    if (spans.some(([a, b]) => d0 >= a - 1e-6 && d0 <= b + 1e-6)) out.push([seg.t0, seg.t1]);
    return out;
  }
  const lo = Math.min(d0, d1), hi = Math.max(d0, d1);
  const toT = (d: number) => seg.t0 + ((d - d0) / (d1 - d0)) * (seg.t1 - seg.t0);
  for (const [a, b] of spans) {
    const x0 = Math.max(lo, a), x1 = Math.min(hi, b);
    if (x1 < x0) continue;
    const ta = toT(x0), tb = toT(x1);
    out.push([Math.min(ta, tb), Math.max(ta, tb)]);
  }
  return out;
}

function merge(spans: [number, number][]): [number, number][] {
  const s = [...spans].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const out: [number, number][] = [];
  for (const x of s) {
    const last = out[out.length - 1];
    if (last && x[0] <= last[1]) last[1] = Math.max(last[1], x[1]);
    else out.push([x[0], x[1]]);
  }
  return out;
}

/**
 * For each vehicle/person crossing: when do vehicles of route a and people of route b come within r of it,
 * and do those times ever overlap. clear = never at the same time; occasional = 1 to 3 moments; frequent = 4+.
 */
export function conflictMoments(crossings: SiteCrossing[], tracks: Map<Id, SiteTrack>, segments: MoverSegment[], r = NEAR_M): ConflictMoment[] {
  const byFlow = new Map<Id, MoverSegment[]>();
  for (const s of segments) {
    let l = byFlow.get(s.flowId);
    if (!l) { l = []; byFlow.set(s.flowId, l); }
    l.push(s);
  }
  const passes = (flowId: Id, at: Vec2): [number, number][] => {
    const tr = tracks.get(flowId);
    if (!tr) return [];
    const spans = nearSpans(tr.path, tr.cum, at, r);
    if (!spans.length) return [];
    const out: [number, number][] = [];
    for (const s of byFlow.get(flowId) ?? []) out.push(...nearTimes(tr, s, spans));
    return merge(out);
  };
  return crossings.map(c => {
    const v = passes(c.a, c.at), p = passes(c.b, c.at);
    const hits: [number, number][] = [];
    let i = 0, j = 0;
    while (i < v.length && j < p.length) {
      const t0 = Math.max(v[i][0], p[j][0]), t1 = Math.min(v[i][1], p[j][1]);
      if (t0 <= t1) hits.push([t0, t1]);
      if (v[i][1] < p[j][1]) i++; else j++;
    }
    const windows = merge(hits).map(([t0, t1]) => ({ t0, t1 }));
    const level: ConflictLevel = windows.length === 0 ? 'clear' : windows.length < FREQUENT_MOMENTS ? 'occasional' : 'frequent';
    return { at: c.at, a: c.a, b: c.b, severity: c.severity, level, windows, vehiclePasses: v.length, personPasses: p.length };
  });
}

const conflictMemo = new WeakMap<SiteLog, ConflictMoment[]>();

/** Conflict moments for every site crossing, from the memoised site simulation. */
export function siteConflicts(project: Project, scenario: Scenario): ConflictMoment[] {
  const log = simulateSiteMemo(project, scenario);
  let c = conflictMemo.get(log);
  if (!c) {
    c = conflictMoments(siteCrossingsMemo(routeSiteMemo(project)), log.tracks, log.segments);
    conflictMemo.set(log, c);
  }
  return c;
}
