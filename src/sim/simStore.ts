import { create } from 'zustand';
import type { Id, Mover, Project, Vec2 } from '../core/types';
import { useStore } from '../core/store';
import { BASE_SCENARIO, scenarioKey, type Scenario } from './engine';
import { alongPath, jobSegmentAt, pointAt, pressureAt, simulateBuildingMemo, type FactoryLog, type Pressure } from './factory';
import { poseOnSegment, siteSegmentsAt, simulateSiteMemo, type SiteLog } from './site';

// Day Reel state: both simulations run once per project + scenario, then the reel scrubs a minute
// cursor over the stored logs. Reading a moment is a binary search, so scrubbing costs nothing.

export type Speed = 1 | 10 | 60;

export interface SimResult {
  project: Project;
  scenario: Scenario;
  factory: FactoryLog;
  site: SiteLog;
  /** Reel range, minutes from midnight, rounded out to quarter-hours. */
  start: number;
  end: number;
}

export interface StationState { queue: number; busy: number; servers: number; pressure: Pressure }

export interface SimMover {
  id: string;
  flowId: Id;
  mover: Mover;
  /** 'hall': plan coordinates of the active building; 'site': compound coordinates. */
  scope: 'hall' | 'site';
  pos: Vec2;
  /** Direction of travel, radians in plan axes (atan2(dy, dx)). */
  heading: number;
  moving: boolean;
}

const resultMemo = new WeakMap<Project, Map<string, SimResult>>();

/** Both day simulations for a project and scenario, cached on project identity. */
export function simulate(project: Project, scenario: Scenario): SimResult {
  let m = resultMemo.get(project);
  if (!m) { m = new Map(); resultMemo.set(project, m); }
  const key = scenarioKey(scenario);
  let r = m.get(key);
  if (!r) {
    const factory = simulateBuildingMemo(project, scenario);
    const site = simulateSiteMemo(project, scenario);
    const start = Math.floor(Math.min(factory.start, site.start) / 15) * 15;
    const end = Math.ceil(Math.max(factory.end, site.end) / 15) * 15;
    r = { project, scenario, factory, site, start, end };
    m.set(key, r);
  }
  return r;
}

/** Every simulated station's queue, busy servers and categorical pressure at minute t. */
export function stationStateAt(t: number, result: SimResult | null = useSimStore.getState().result): Map<Id, StationState> {
  const out = new Map<Id, StationState>();
  if (!result) return out;
  for (const [id, track] of result.factory.stations) {
    const p = pointAt(track, t);
    out.set(id, { queue: p.queue, busy: p.busy, servers: track.servers, pressure: pressureAt(track, p, t) });
  }
  return out;
}

/** Material moving between stations in the hall, plus vehicles and people on site, at minute t. */
export function moversAt(t: number, result: SimResult | null = useSimStore.getState().result): SimMover[] {
  const out: SimMover[] = [];
  if (!result) return out;
  const f = result.factory;
  const legs = new Map(f.routes.map(r => [r.flowId, r.legs]));
  for (const job of f.jobs) {
    const k = jobSegmentAt(f, job, t);
    if (k < 0) continue;
    const s = f.segments[k];
    if (s.kind !== 'travel' || s.leg === undefined) continue;
    const path = legs.get(s.flowId)?.[s.leg]?.path;
    if (!path) continue;
    const { pos, heading } = alongPath(path, (t - s.t0) / (s.t1 - s.t0));
    out.push({ id: job.id, flowId: job.flowId, mover: job.mover, scope: 'hall', pos, heading, moving: true });
  }
  const site = result.site;
  for (const s of siteSegmentsAt(site, t)) {
    const tr = site.tracks.get(s.flowId);
    if (!tr) continue;
    const { pos, heading } = poseOnSegment(tr, s, t);
    out.push({ id: `${s.flowId}:${s.unit}`, flowId: s.flowId, mover: s.mover, scope: 'site', pos, heading, moving: s.kind === 'move' });
  }
  return out;
}

interface SimState {
  on: boolean;
  /** Minutes from midnight. */
  t: number;
  playing: boolean;
  /** Simulated minutes per real second. */
  speed: Speed;
  scenario: Scenario;
  result: SimResult | null;
  toggle: () => void;
  setT: (t: number) => void;
  play: () => void;
  pause: () => void;
  setSpeed: (s: Speed) => void;
  setScenario: (patch: Partial<Scenario>) => void;
  stationStateAt: (t: number) => Map<Id, StationState>;
  moversAt: (t: number) => SimMover[];
}

const clampT = (t: number, r: SimResult | null) => (r ? Math.max(r.start, Math.min(r.end, t)) : t);

let raf = 0;
let lastFrame = 0;

function frame(now: number) {
  const s = useSimStore.getState();
  if (!s.playing || !s.result) { raf = 0; lastFrame = 0; return; }
  const dt = lastFrame ? Math.min(0.25, (now - lastFrame) / 1000) : 0;
  lastFrame = now;
  const t = s.t + dt * s.speed;
  if (t >= s.result.end) {
    useSimStore.setState({ t: s.result.end, playing: false });
    raf = 0; lastFrame = 0;
    return;
  }
  useSimStore.setState({ t });
  raf = requestAnimationFrame(frame);
}

function startTicker() {
  if (raf || typeof requestAnimationFrame === 'undefined') return;
  lastFrame = 0;
  raf = requestAnimationFrame(frame);
}

function stopTicker() {
  if (raf && typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(raf);
  raf = 0; lastFrame = 0;
}

export const useSimStore = create<SimState>((set, get) => ({
  on: false,
  t: 360,
  playing: false,
  speed: 10,
  scenario: BASE_SCENARIO,
  result: null,

  toggle: () => {
    const s = get();
    if (s.on) { stopTicker(); set({ on: false, playing: false }); return; }
    const result = simulate(useStore.getState().project, s.scenario);
    const t = s.t > result.start && s.t < result.end ? s.t : result.start;
    set({ on: true, result, t });
  },
  setT: (t) => set({ t: clampT(t, get().result) }),
  play: () => {
    const s = get();
    if (!s.on || !s.result) return;
    if (s.t >= s.result.end) set({ t: s.result.start });
    set({ playing: true });
    startTicker();
  },
  pause: () => { stopTicker(); set({ playing: false }); },
  setSpeed: (speed) => set({ speed }),
  setScenario: (patch) => {
    const s = get();
    const scenario = { ...s.scenario, ...patch };
    if (scenarioKey(scenario) === scenarioKey(s.scenario)) return;
    const result = s.on ? simulate(useStore.getState().project, scenario) : s.result;
    set({ scenario, result, t: clampT(s.t, result) });
  },
  stationStateAt: (t) => stationStateAt(t, get().result),
  moversAt: (t) => moversAt(t, get().result),
}));

/** Same store under a shorter name. */
export const useSim = useSimStore;

// Re-run when the plan changes while the reel is showing (cheap: both sims are memoised).
useStore.subscribe((s, prev) => {
  if (s.project === prev.project) return;
  const sim = useSimStore.getState();
  if (!sim.on) return;
  const result = simulate(s.project, sim.scenario);
  useSimStore.setState({ result, t: clampT(sim.t, result) });
});
