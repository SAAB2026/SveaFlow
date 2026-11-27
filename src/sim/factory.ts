import type { Id, Mover, Project, Vec2 } from '../core/types';
import { portPoint, routeFlowsMemo, type RouteResult } from '../analysis/route';
import { Calendar, EventHeap, calendarFor, runEvents, scenarioKey, type Scenario } from './engine';

// One working day in the active building. Every flow releases its batches evenly through the working
// minutes; each station serves its own FIFO queue with as many servers as it has operators; material
// walks the routed legs at walking pace. Breaks stop work (in-progress jobs pause and resume), a leg with
// no route parks the job, and whatever is unfinished when the last shift ends carries over.

export const WALK_MPS = 1.2;

export type Pressure = 'idle' | 'flowing' | 'backing' | 'overflow';
export interface StationPoint { t: number; queue: number; busy: number }
export interface StationSummary {
  pressure: Pressure;
  maxQueue: number;
  /** Working minutes spent on jobs / (servers x working minutes of the day). */
  utilisation: number;
  endQueue: number;
  done: number;
  workMin: number;
  /** From this minute until the end of the day the queue never empties (Infinity when it does). */
  backlogFrom: number;
}
export interface StationTrack { itemId: Id; servers: number; at: Vec2; points: StationPoint[]; summary: StationSummary }

export type SegmentKind = 'travel' | 'wait' | 'work';
export type WaitReason = 'queue' | 'break' | 'blocked';
export interface JobSegment {
  jobId: string; flowId: Id; from: Id; to: Id; t0: number; t1: number; kind: SegmentKind;
  /** travel: index into the flow's routed legs. */
  leg?: number;
  why?: WaitReason;
}
export type JobStatus = 'done' | 'carry' | 'blocked';
export interface JobInfo {
  id: string; flowId: Id; batch: number; release: number; status: JobStatus; finished?: number;
  mover: Mover;
  /** This job's segments are segments[first .. first + count), in time order. */
  first: number; count: number;
}

export interface FactoryLog {
  scenario: Scenario;
  start: number; end: number;
  windows: [number, number][];
  workingMinutes: number;
  stations: Map<Id, StationTrack>;
  segments: JobSegment[];
  jobs: JobInfo[];
  routes: RouteResult[];
  done: number; carry: number; blocked: number;
}

type Ev =
  | { k: 'arrive'; job: number }
  | { k: 'finish'; job: number }
  | { k: 'depart'; job: number }
  | { k: 'wake'; st: number };

interface JobRun {
  info: JobInfo;
  steps: { st: number; itemId: Id; minutes: number }[];
  route: RouteResult | undefined;
  step: number;
  segs: JobSegment[];
  open: JobSegment | null;
}

interface StationRun {
  track: StationTrack;
  busy: number;
  queue: number[];
  wakeAt: number;
  workMin: number;
  done: number;
}

function summarise(st: StationRun, cal: Calendar): StationSummary {
  const pts = st.track.points;
  const maxQueue = pts.reduce((m, p) => Math.max(m, p.queue), 0);
  const endQueue = st.queue.length;
  const utilisation = cal.working > 0 ? st.workMin / (st.track.servers * cal.working) : 0;
  let backlogFrom = Infinity;
  if (endQueue > 0) {
    backlogFrom = cal.start;
    for (let i = pts.length - 1; i >= 0; i--) if (pts[i].queue === 0) { backlogFrom = i + 1 < pts.length ? pts[i + 1].t : pts[i].t; break; }
  }
  const servers = st.track.servers;
  const pressure: Pressure =
    endQueue > 0 && (utilisation >= 0.9 || endQueue >= 2 * servers) ? 'overflow'
    : maxQueue >= 2 || endQueue > 0 || (maxQueue >= 1 && utilisation >= 0.75) ? 'backing'
    : utilisation < 0.1 && maxQueue === 0 ? 'idle'
    : 'flowing';
  return { pressure, maxQueue, utilisation, endQueue, done: st.done, workMin: st.workMin, backlogFrom };
}

/** Simulate the active building's day. Pure: use simulateBuildingMemo in render paths. */
export function simulateBuilding(project: Project, scenario: Scenario): FactoryLog {
  const cal = calendarFor(project.day, scenario);
  const routes = routeFlowsMemo(project);
  const routeOf = new Map(routes.map(r => [r.flowId, r]));
  const items = new Map(project.items.map(i => [i.id, i]));

  const stations: StationRun[] = [];
  const stIndex = new Map<Id, number>();
  const stationFor = (itemId: Id) => {
    let k = stIndex.get(itemId);
    if (k === undefined) {
      const it = items.get(itemId)!;
      k = stations.length;
      stIndex.set(itemId, k);
      stations.push({
        track: {
          itemId, servers: Math.max(1, it.props.operators ?? 1), at: portPoint(it),
          points: [{ t: cal.start, queue: 0, busy: 0 }],
          summary: null as unknown as StationSummary,
        },
        busy: 0, queue: [], wakeAt: -1, workMin: 0, done: 0,
      });
    }
    return k;
  };

  const heap = new EventHeap<Ev>();
  const jobs: JobRun[] = [];
  for (const flow of project.flows) {
    // same filtering as the router, so leg i joins steps i and i + 1
    const steps = flow.steps.filter(s => items.has(s.itemId)).map(s => ({ st: stationFor(s.itemId), itemId: s.itemId, minutes: Math.max(0, s.minutes) }));
    if (!steps.length) continue;
    const n = Math.max(0, Math.round(flow.batchesPerDay * scenario.demandFactor));
    for (let b = 0; b < n; b++) {
      const release = cal.clockAt((b * cal.working) / n);
      const job: JobRun = {
        info: { id: `${flow.id}:${b}`, flowId: flow.id, batch: b, release, status: 'carry', mover: flow.mover ?? 'person', first: 0, count: 0 },
        steps, route: routeOf.get(flow.id), step: 0, segs: [], open: null,
      };
      jobs.push(job);
      heap.push(release, { k: 'arrive', job: jobs.length - 1 });
    }
  }

  const record = (st: StationRun, t: number) => {
    const pts = st.track.points;
    const last = pts[pts.length - 1];
    if (last.t === t) { last.queue = st.queue.length; last.busy = st.busy; }
    else if (last.queue !== st.queue.length || last.busy !== st.busy) pts.push({ t, queue: st.queue.length, busy: st.busy });
    // drop a point that an overwrite made identical to its predecessor
    if (pts.length > 1) {
      const a = pts[pts.length - 2], b = pts[pts.length - 1];
      if (a.queue === b.queue && a.busy === b.busy) pts.pop();
    }
  };
  const push = (j: JobRun, seg: Omit<JobSegment, 'jobId' | 'flowId'>) => {
    if (seg.t1 - seg.t0 > 1e-9) j.segs.push({ jobId: j.info.id, flowId: j.info.flowId, ...seg });
  };
  const openSeg = (j: JobRun, seg: Omit<JobSegment, 'jobId' | 'flowId' | 't1'>) => {
    j.open = { jobId: j.info.id, flowId: j.info.flowId, t1: seg.t0, ...seg };
  };
  const closeSeg = (j: JobRun, t: number) => {
    const o = j.open;
    if (!o) return;
    j.open = null;
    o.t1 = t;
    if (o.t1 - o.t0 > 1e-9) j.segs.push(o);
  };

  const startWork = (ji: number, t: number) => {
    const j = jobs[ji];
    const step = j.steps[j.step];
    const st = stations[step.st];
    const { pieces, end } = cal.consume(t, step.minutes);
    for (let p = 0; p < pieces.length; p++) {
      if (p > 0) push(j, { from: step.itemId, to: step.itemId, t0: pieces[p - 1][1], t1: pieces[p][0], kind: 'wait', why: 'break' });
      push(j, { from: step.itemId, to: step.itemId, t0: pieces[p][0], t1: pieces[p][1], kind: 'work' });
      st.workMin += pieces[p][1] - pieces[p][0];
    }
    if (end !== null) heap.push(end, { k: 'finish', job: ji });
  };

  const tryStart = (si: number, t: number) => {
    const st = stations[si];
    if (!st.queue.length || st.busy >= st.track.servers) return;
    if (!cal.inWork(t)) {
      const at = cal.nextWork(t);
      if (Number.isFinite(at) && st.wakeAt !== at) { st.wakeAt = at; heap.push(at, { k: 'wake', st: si }); }
      return;
    }
    while (st.busy < st.track.servers && st.queue.length) {
      const ji = st.queue.shift()!;
      st.busy++;
      closeSeg(jobs[ji], t);
      startWork(ji, t);
    }
    record(st, t);
  };

  const depart = (ji: number, t: number) => {
    const j = jobs[ji];
    closeSeg(j, t);
    const li = j.step - 1;
    const leg = j.route?.legs[li];
    const from = j.steps[li].itemId, to = j.steps[j.step].itemId;
    if (leg?.blocked) {
      j.info.status = 'blocked';
      openSeg(j, { from, to, t0: t, kind: 'wait', why: 'blocked' });
      return;
    }
    const tt = leg ? leg.length / WALK_MPS / 60 : 0;
    push(j, { from, to, t0: t, t1: t + tt, kind: 'travel', leg: li });
    heap.push(t + tt, { k: 'arrive', job: ji });
  };

  runEvents(heap, ({ t, data }) => {
    switch (data.k) {
      case 'arrive': {
        const j = jobs[data.job];
        const si = j.steps[j.step].st;
        const st = stations[si];
        st.queue.push(data.job);
        openSeg(j, { from: j.steps[j.step].itemId, to: j.steps[j.step].itemId, t0: t, kind: 'wait', why: 'queue' });
        record(st, t);
        tryStart(si, t);
        break;
      }
      case 'finish': {
        const j = jobs[data.job];
        const si = j.steps[j.step].st;
        const st = stations[si];
        st.busy--;
        st.done++;
        record(st, t);
        j.step++;
        if (j.step >= j.steps.length) {
          j.info.status = 'done';
          j.info.finished = t;
        } else if (cal.inWork(t)) {
          depart(data.job, t);
        } else {
          const here = j.steps[j.step - 1].itemId;
          openSeg(j, { from: here, to: here, t0: t, kind: 'wait', why: 'break' });
          const at = cal.nextWork(t);
          if (Number.isFinite(at)) heap.push(at, { k: 'depart', job: data.job });
        }
        tryStart(si, t);
        break;
      }
      case 'depart': depart(data.job, t); break;
      case 'wake': stations[data.st].wakeAt = -1; tryStart(data.st, t); break;
    }
  }, cal.end);

  // close the day: open segments end at the last shift's end, travel past it is clipped
  const segments: JobSegment[] = [];
  let done = 0, carry = 0, blocked = 0;
  for (const j of jobs) {
    closeSeg(j, cal.end);
    j.info.first = segments.length;
    for (const s of j.segs) {
      if (s.t0 >= cal.end) continue;
      segments.push(s.t1 > cal.end ? { ...s, t1: cal.end } : s);
    }
    j.info.count = segments.length - j.info.first;
    if (j.info.status === 'done') done++;
    else if (j.info.status === 'blocked') blocked++;
    else carry++;
  }

  const trackMap = new Map<Id, StationTrack>();
  for (const st of stations) {
    st.track.summary = summarise(st, cal);
    trackMap.set(st.track.itemId, st.track);
  }

  return {
    scenario, start: cal.start, end: cal.end, windows: cal.windows, workingMinutes: cal.working,
    stations: trackMap, segments, jobs: jobs.map(j => j.info), routes,
    done, carry, blocked,
  };
}

const memo = new WeakMap<Project, Map<string, FactoryLog>>();

/** simulateBuilding cached on project identity and scenario (every edit produces a new project object). */
export function simulateBuildingMemo(project: Project, scenario: Scenario): FactoryLog {
  let byScenario = memo.get(project);
  if (!byScenario) { byScenario = new Map(); memo.set(project, byScenario); }
  const key = scenarioKey(scenario);
  let log = byScenario.get(key);
  if (!log) { log = simulateBuilding(project, scenario); byScenario.set(key, log); }
  return log;
}

// ---------------------------------------------------------------- reading the log at a moment

/** Last change point at or before t (binary search). */
export function pointAt(track: StationTrack, t: number): StationPoint {
  const pts = track.points;
  let lo = 0, hi = pts.length - 1;
  if (t < pts[0].t) return { t, queue: 0, busy: 0 };
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (pts[mid].t <= t) lo = mid; else hi = mid - 1;
  }
  return pts[lo];
}

/** Categorical state at t: idle (nothing to do), flowing (working, no queue), backing (queue), overflow (backlog that never clears or a long queue). */
export function pressureAt(track: StationTrack, p: StationPoint, t: number): Pressure {
  if (p.queue === 0) return p.busy > 0 ? 'flowing' : 'idle';
  if (p.queue >= 3 * track.servers) return 'overflow';
  if (track.summary.pressure === 'overflow' && t >= track.summary.backlogFrom) return 'overflow';
  return 'backing';
}

/** Index of this job's segment active at t, or -1 (binary search within the job's slice). */
export function jobSegmentAt(log: FactoryLog, job: JobInfo, t: number): number {
  let lo = job.first, hi = job.first + job.count - 1;
  if (hi < lo || t < log.segments[lo].t0) return -1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (log.segments[mid].t0 <= t) lo = mid; else hi = mid - 1;
  }
  const s = log.segments[lo];
  return t < s.t1 || (t === s.t1 && t === log.end) ? lo : -1;
}

/** Position and heading at fraction f along a polyline. */
export function alongPath(path: Vec2[], f: number): { pos: Vec2; heading: number } {
  if (path.length === 0) return { pos: { x: 0, y: 0 }, heading: 0 };
  if (path.length === 1) return { pos: path[0], heading: 0 };
  let total = 0;
  for (let i = 1; i < path.length; i++) total += Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
  let want = Math.max(0, Math.min(1, f)) * total;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    if (want <= l || i === path.length - 1) {
      const u = l > 0 ? Math.min(1, want / l) : 0;
      return { pos: { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u }, heading: Math.atan2(b.y - a.y, b.x - a.x) };
    }
    want -= l;
  }
  return { pos: path[path.length - 1], heading: 0 };
}
