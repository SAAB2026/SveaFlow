import type { Id, Project, Vec2, WorkDay } from '../../core/types';
import { stationStateAt, useSimStore, type SimMover, type SimResult, type StationState } from '../../sim/simStore';
import { shiftsFor } from '../../sim/engine';
import { indoorTrafficOf, siteConflicts, siteTrafficOf, type ConflictMoment, type Raster } from '../../sim/traffic';
import { PRESSURE_RANK, type Pressure } from './assets';

// The one place the day-simulation visuals touch the engine. Moments are memoised per sim time, so the
// halos, piles and movers that read the same minute in one frame compute it once.

export { useSimStore };
export type { SimMover, StationState };

export const DAY = 1440;

/** Set while the day simulation is showing; other layers read it to step aside (e.g. looping flow movers). */
export const simActive = { on: false };

const memo = {
  st: { t: NaN, r: null as SimResult | null, v: new Map<Id, StationState>() },
  mv: { t: NaN, r: null as SimResult | null, v: [] as SimMover[] },
};

export function stationsAt(t: number): Map<Id, StationState> {
  const s = useSimStore.getState();
  const m = memo.st;
  if (m.t !== t || m.r !== s.result) { m.t = t; m.r = s.result; m.v = s.stationStateAt(t); }
  return m.v;
}

export function moversAt(t: number): SimMover[] {
  const s = useSimStore.getState();
  const m = memo.mv;
  if (m.t !== t || m.r !== s.result) { m.t = t; m.r = s.result; m.v = s.moversAt(t); }
  return m.v;
}

/** Plan heading (atan2(dy, dx), y south) to Three rotation.y for a model whose forward is +X. */
export const yawOfHeading = (h: number) => -h;

// ---------------------------------------------------------------- worn floor

export type WearRaster = { w: number; h: number; cell: number; origin: Vec2; levels: Uint8Array };

/** Day totals quantised to Quiet (0), Busy (1) and Crowded (2). A few passes never count as crowded. */
function quantise(r: Raster): WearRaster | null {
  if (r.peak <= 0) return null;
  const busy = Math.max(2, r.peak * 0.2), crowded = Math.max(9, r.peak * 0.55);
  const levels = new Uint8Array(r.w * r.h);
  for (let i = 0; i < levels.length; i++) {
    const v = r.total[i];
    levels[i] = v >= crowded ? 2 : v >= busy ? 1 : 0;
  }
  return { w: r.w, h: r.h, cell: r.cell, origin: { x: 0, y: 0 }, levels };
}

const wearMemo = new WeakMap<object, WearRaster | null>();
function cached(key: object, f: () => WearRaster | null) {
  if (!wearMemo.has(key)) wearMemo.set(key, f());
  return wearMemo.get(key)!;
}

export const hallRaster = (p: Project, r: SimResult | null) => (r ? cached(r.factory, () => quantise(indoorTrafficOf(r.factory, p.hall))) : null);
export const siteRaster = (p: Project, r: SimResult | null) => (r ? cached(r.site, () => quantise(siteTrafficOf(r.site, p.site))) : null);

// ---------------------------------------------------------------- crossings

const conflictMemo = new WeakMap<SimResult, ConflictMoment[]>();

/** Crossings where a vehicle and a person are near the same spot at minute t. */
export function conflictsAt(t: number): ConflictMoment[] {
  const r = useSimStore.getState().result;
  if (!r) return [];
  let all = conflictMemo.get(r);
  if (!all) { all = siteConflicts(r.project, r.scenario); conflictMemo.set(r, all); }
  return all.filter(c => c.windows.some(w => t >= w.t0 && t <= w.t1));
}

// ---------------------------------------------------------------- reel marks

export interface DayMarks { shifts: WorkDay[]; breaks: { start: number; end: number }[]; deliveries: number[]; changes: number[] }
const EMPTY: DayMarks = { shifts: [], breaks: [], deliveries: [], changes: [] };

/** Shift band, breaks, truck arrivals and shift changes for the reel, from the simulated day. */
export function dayMarks(r: SimResult | null): DayMarks {
  if (!r) return EMPTY;
  const shifts = shiftsFor(r.project.day, r.scenario.extraShift);
  const breaks = shifts.flatMap(s => s.breaks);
  const changes = [...new Set(shifts.flatMap(s => [s.start, s.end]))].sort((a, b) => a - b);
  const deliveries = r.site.segments
    .filter(s => s.mover === 'truck' && s.kind === 'move' && s.i0 === 0 && s.i1 > 0)
    .map(s => s.t0);
  return { shifts, breaks, deliveries, changes };
}

export interface PressureRun { start: number; end: number; pressure: Pressure; itemId?: Id }
const SAMPLE = 5; // minutes

/** The worst station pressure through the day as runs of equal state, each with the station to look at. */
export function pressureRuns(r: SimResult | null): PressureRun[] {
  if (!r || !r.factory.stations.size) return [];
  const runs: PressureRun[] = [];
  const push = (start: number, end: number, pressure: Pressure, itemId?: Id) => {
    const last = runs[runs.length - 1];
    if (last && last.pressure === pressure && (pressure !== 'overflow' || last.itemId === itemId)) { last.end = end; return; }
    runs.push({ start, end, pressure, itemId });
  };
  if (r.start > 0) push(0, r.start, 'idle');
  for (let t = r.start; t < r.end; t += SAMPLE) {
    let worst: Pressure = 'idle', id: Id | undefined, q = -1;
    for (const [itemId, st] of stationStateAt(t, r)) {
      const k = PRESSURE_RANK[st.pressure], w = PRESSURE_RANK[worst];
      if (k > w || (k === w && st.queue > q)) { worst = st.pressure; id = itemId; q = st.queue; }
    }
    push(t, Math.min(r.end, t + SAMPLE), worst, worst === 'overflow' ? id : undefined);
  }
  if (r.end < DAY) push(r.end, DAY, 'idle');
  return runs;
}
