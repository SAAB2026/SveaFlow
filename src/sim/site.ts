import type { Id, Mover, Project, SiteFlow, Vec2, WorkDay } from '../core/types';
import { routeSiteMemo, type SiteRoute } from '../analysis/siteRoute';
import { Calendar, scenarioKey, shiftsFor, type Scenario } from './engine';

// Site traffic over the day along the routed site flows. Vehicles run their trips evenly through the
// working minutes (out to the last stop, a short stop there, back again); people arrive in a bunch before
// each shift starts, leave in a bunch after it ends, and some walk back to the first stop over the break.
// Each run is a segment along the route's polyline between two path indices.

/** Travel speed on site, m/s. */
export const SPEED: Record<Mover, number> = { truck: 4, forklift: 2.8, agv: 1, tugger: 2.2, person: 1.3, aircraft: 2.8 };
/** Time spent at the far stop before the return run, minutes. */
export const DWELL: Record<Mover, number> = { truck: 20, forklift: 2, agv: 1, tugger: 4, person: 0, aircraft: 30 };

const ARRIVE_SPREAD = 15; // people reach their door over the last minutes before a shift, min
const LEAVE_SPREAD = 10;  // and leave over the first minutes after it, min
const BREAK_SHARE = 3;    // every third person walks back to the first stop over the break

export interface SiteTrack {
  flowId: Id; name: string; mover: Mover; color: string;
  path: Vec2[];
  /** Cumulative distance along path, m. */
  cum: number[];
  length: number;
  /** Path index of every stop, first stop at 0. */
  stopIdx: number[];
}

export interface MoverSegment {
  flowId: Id; mover: Mover;
  /** Trip or person number within the flow, stable across the day. */
  unit: number;
  t0: number; t1: number;
  /** Path index range travelled; i0 > i1 runs the route backwards, i0 === i1 stands still. */
  i0: number; i1: number;
  kind: 'move' | 'dwell';
}

export interface SiteLog {
  scenario: Scenario;
  tracks: Map<Id, SiteTrack>;
  /** Sorted by t0. */
  segments: MoverSegment[];
  /** Longest segment, minutes: lets a reader binary search on t0 and scan back a bounded window. */
  maxDur: number;
  start: number; end: number;
  /** Flows without a usable route: nothing moves on them. */
  skipped: Id[];
}

function trackOf(route: SiteRoute, flow: SiteFlow): SiteTrack {
  const path: Vec2[] = [];
  const stopIdx: number[] = [0];
  for (const leg of route.legs) {
    for (const q of leg.path) {
      const last = path[path.length - 1];
      if (!last || last.x !== q.x || last.y !== q.y) path.push(q);
    }
    stopIdx.push(Math.max(0, path.length - 1));
  }
  const cum = [0];
  for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y));
  return { flowId: flow.id, name: flow.name, mover: flow.mover, color: flow.color, path, cum, length: cum[cum.length - 1] ?? 0, stopIdx };
}

const minutes = (metres: number, m: Mover) => metres / SPEED[m] / 60;

function vehicleRuns(track: SiteTrack, trips: number, cal: Calendar, out: MoverSegment[]) {
  const last = track.path.length - 1;
  const run = minutes(track.length, track.mover);
  const dwell = DWELL[track.mover];
  for (let k = 0; k < trips; k++) {
    const t0 = cal.clockAt(((k + 0.5) * cal.working) / trips);
    const base = { flowId: track.flowId, mover: track.mover, unit: k };
    out.push({ ...base, t0, t1: t0 + run, i0: 0, i1: last, kind: 'move' });
    if (dwell > 0) out.push({ ...base, t0: t0 + run, t1: t0 + run + dwell, i0: last, i1: last, kind: 'dwell' });
    out.push({ ...base, t0: t0 + run + dwell, t1: t0 + 2 * run + dwell, i0: last, i1: 0, kind: 'move' });
  }
}

function peopleRuns(track: SiteTrack, people: number, shifts: WorkDay[], out: MoverSegment[]) {
  const dests = track.stopIdx.slice(1);
  if (!dests.length) return;
  let unit = 0;
  for (const shift of shifts) {
    for (let k = 0; k < people; k++, unit++) {
      const to = dests[k % dests.length];
      const walk = minutes(track.cum[to], 'person');
      const base = { flowId: track.flowId, mover: 'person' as Mover, unit };
      const arrive = shift.start - ARRIVE_SPREAD + ((k + 0.5) * ARRIVE_SPREAD) / people;
      out.push({ ...base, t0: arrive - walk, t1: arrive, i0: 0, i1: to, kind: 'move' });
      if (k % BREAK_SHARE === 0) {
        for (const b of shift.breaks) {
          if (b.end - b.start < 2 * walk + 1) continue;
          const lag = ((k / BREAK_SHARE) % 3) * 0.5;
          out.push({ ...base, t0: b.start + lag, t1: b.start + lag + walk, i0: to, i1: 0, kind: 'move' });
          out.push({ ...base, t0: b.end - lag - walk, t1: b.end - lag, i0: 0, i1: to, kind: 'move' });
        }
      }
      const leave = shift.end + ((k + 0.5) * LEAVE_SPREAD) / people;
      out.push({ ...base, t0: leave, t1: leave + walk, i0: to, i1: 0, kind: 'move' });
    }
  }
}

/** Simulate site traffic for the day. Pure: use simulateSiteMemo in render paths. */
export function simulateSite(project: Project, scenario: Scenario): SiteLog {
  const shifts = shiftsFor(project.day, scenario.extraShift);
  const cal = new Calendar(shifts);
  const routes = routeSiteMemo(project);
  const byId = new Map(routes.map(r => [r.flowId, r]));
  const tracks = new Map<Id, SiteTrack>();
  const skipped: Id[] = [];
  const segs: MoverSegment[] = [];
  for (const flow of project.site.flows) {
    const route = byId.get(flow.id);
    if (!route || route.blocked || route.legs.length === 0) { skipped.push(flow.id); continue; }
    const track = trackOf(route, flow);
    if (track.path.length < 2 || track.length <= 0) { skipped.push(flow.id); continue; }
    tracks.set(flow.id, track);
    if (flow.mover === 'person') peopleRuns(track, Math.max(0, Math.round(flow.tripsPerDay)), shifts, segs);
    else vehicleRuns(track, Math.max(0, Math.round(flow.tripsPerDay * scenario.demandFactor)), cal, segs);
  }
  segs.sort((a, b) => a.t0 - b.t0); // stable: ties keep flow and unit order
  let maxDur = 0, start = cal.start, end = cal.end;
  for (const s of segs) {
    maxDur = Math.max(maxDur, s.t1 - s.t0);
    start = Math.min(start, s.t0);
    end = Math.max(end, s.t1);
  }
  return { scenario, tracks, segments: segs, maxDur, start, end, skipped };
}

const memo = new WeakMap<SiteRoute[], Map<string, { flows: SiteFlow[]; day: WorkDay | undefined; log: SiteLog }>>();

/** simulateSite cached on the routed site (shared with the site view), the site flows, the day and the scenario. */
export function simulateSiteMemo(project: Project, scenario: Scenario): SiteLog {
  const routes = routeSiteMemo(project);
  let byScenario = memo.get(routes);
  if (!byScenario) { byScenario = new Map(); memo.set(routes, byScenario); }
  const key = scenarioKey(scenario);
  const hit = byScenario.get(key);
  if (hit && hit.flows === project.site.flows && hit.day === project.day) return hit.log;
  const log = simulateSite(project, scenario);
  byScenario.set(key, { flows: project.site.flows, day: project.day, log });
  return log;
}

// ---------------------------------------------------------------- reading the log at a moment

/** Point at distance d along a track, with its heading (radians, plan axes). */
export function atDistance(track: SiteTrack, d: number): { pos: Vec2; heading: number } {
  const { path, cum } = track;
  if (path.length < 2) return { pos: path[0] ?? { x: 0, y: 0 }, heading: 0 };
  const dd = Math.max(0, Math.min(track.length, d));
  let lo = 1, hi = path.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] < dd) lo = mid + 1; else hi = mid;
  }
  const a = path[lo - 1], b = path[lo];
  const l = cum[lo] - cum[lo - 1];
  const u = l > 0 ? (dd - cum[lo - 1]) / l : 0;
  return { pos: { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u }, heading: Math.atan2(b.y - a.y, b.x - a.x) };
}

/** Where a segment's mover is at t (t clamped to the segment), heading in the direction of travel. */
export function poseOnSegment(track: SiteTrack, seg: MoverSegment, t: number): { pos: Vec2; heading: number } {
  const f = seg.t1 > seg.t0 ? Math.max(0, Math.min(1, (t - seg.t0) / (seg.t1 - seg.t0))) : 1;
  const d0 = track.cum[seg.i0], d1 = track.cum[seg.i1];
  const p = atDistance(track, d0 + (d1 - d0) * f);
  return d1 < d0 ? { pos: p.pos, heading: p.heading + Math.PI } : p;
}

/** Segments active at t: binary search on t0, then a scan back over at most maxDur minutes. */
export function siteSegmentsAt(log: SiteLog, t: number): MoverSegment[] {
  const segs = log.segments;
  let lo = 0, hi = segs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (segs[mid].t0 <= t) lo = mid + 1; else hi = mid;
  }
  const out: MoverSegment[] = [];
  for (let i = lo - 1; i >= 0 && segs[i].t0 >= t - log.maxDur; i--) if (t < segs[i].t1) out.push(segs[i]);
  return out.reverse();
}
