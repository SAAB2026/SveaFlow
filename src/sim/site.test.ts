import { describe, expect, it } from 'vitest';
import { sampleSite } from '../data/sampleSite';
import { routeSiteMemo, siteCrossingsMemo, type SiteCrossing } from '../analysis/siteRoute';
import type { Vec2 } from '../core/types';
import { BASE_SCENARIO } from './engine';
import { poseOnSegment, siteSegmentsAt, simulateSite, type MoverSegment, type SiteTrack } from './site';
import { conflictMoments, indoorTrafficOf, siteConflicts, siteTrafficOf } from './traffic';
import { simulateBuilding } from './factory';
import { moversAt, simulate, stationStateAt, useSimStore } from './simStore';
import { useStore } from '../core/store';

const track = (flowId: string, mover: SiteTrack['mover'], path: Vec2[]): SiteTrack => {
  const cum = [0];
  for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y));
  return { flowId, name: flowId, mover, color: '#000', path, cum, length: cum[cum.length - 1], stopIdx: [0, path.length - 1] };
};

describe('simulateSite', () => {
  it('spreads vehicle trips through the day and bunches people around shift times', () => {
    const p = sampleSite();
    const log = simulateSite(p, BASE_SCENARIO);
    expect(log.skipped).toEqual(routeSiteMemo(p).filter(r => r.blocked).map(r => r.flowId));
    const trucks = log.segments.filter(s => s.flowId === 'sf_truck' && s.kind === 'move' && s.i0 === 0);
    if (log.tracks.has('sf_truck')) {
      expect(trucks).toHaveLength(12);
      const gaps = trucks.slice(1).map((s, i) => s.t0 - trucks[i].t0);
      for (const g of gaps) expect(g).toBeGreaterThan(20);
    }
    if (log.tracks.has('sf_staff')) {
      const people = log.segments.filter(s => s.flowId === 'sf_staff');
      const arrivals = people.filter(s => s.i0 === 0 && s.t1 <= 360);
      expect(arrivals).toHaveLength(60);
      for (const s of arrivals) expect(s.t1).toBeGreaterThan(340);
      const leaving = people.filter(s => s.t0 >= 840);
      expect(leaving).toHaveLength(60);
      expect(people.some(s => s.t0 >= 600 && s.t1 <= 630)).toBe(true);
    }
    for (let i = 1; i < log.segments.length; i++) expect(log.segments[i].t0).toBeGreaterThanOrEqual(log.segments[i - 1].t0);
    expect(JSON.stringify(simulateSite(sampleSite(), BASE_SCENARIO).segments)).toBe(JSON.stringify(log.segments));
  });

  it('finds active movers with a binary search and poses them on the route', () => {
    const log = simulateSite(sampleSite(), BASE_SCENARIO);
    const t = 500;
    const brute = log.segments.filter(s => s.t0 <= t && t < s.t1);
    expect(siteSegmentsAt(log, t)).toEqual(brute);
    const s = log.segments.find(x => x.kind === 'move' && x.i1 > x.i0)!;
    const tr = log.tracks.get(s.flowId)!;
    expect(poseOnSegment(tr, s, s.t0).pos).toEqual(tr.path[s.i0]);
    const end = poseOnSegment(tr, s, s.t1).pos;
    expect(end.x).toBeCloseTo(tr.path[s.i1].x, 6);
    expect(end.y).toBeCloseTo(tr.path[s.i1].y, 6);
  });
});

describe('traffic', () => {
  it('rasters indoor and site traffic per quarter-hour and for the day', () => {
    const p = sampleSite();
    const flog = simulateBuilding(p, BASE_SCENARIO);
    const indoor = indoorTrafficOf(flog, p.hall);
    expect(indoor.cell).toBe(0.25);
    expect(indoor.bins).toHaveLength(Math.ceil((flog.end - flog.start) / 15));
    expect(indoor.peak).toBeGreaterThan(0);
    const site = siteTrafficOf(simulateSite(p, BASE_SCENARIO), p.site);
    expect(site.cell).toBe(1);
    expect(site.w).toBeLessThanOrEqual(256);
    expect(site.peak).toBeGreaterThan(0);
    // the day total covers the same cells the bins do
    const any = new Uint8Array(site.w * site.h);
    for (const b of site.bins) b.forEach((v, i) => { if (v) any[i] = 1; });
    site.total.forEach((v, i) => expect(v > 0).toBe(any[i] === 1));
  });

  it('caps a large compound at 256 x 256 cells', () => {
    const p = sampleSite();
    const big = siteTrafficOf(simulateSite(p, BASE_SCENARIO), { width: 1000, depth: 300 });
    expect(big.w).toBe(256);
    expect(big.h).toBeLessThanOrEqual(256);
    expect(big.cell).toBeCloseTo(1000 / 256, 9);
  });

  it('rates a crossing clear when vehicles and people never pass at the same time', () => {
    const tracks = new Map<string, SiteTrack>([
      ['v', track('v', 'forklift', [{ x: 0, y: 10 }, { x: 20, y: 10 }])],
      ['p', track('p', 'person', [{ x: 10, y: 0 }, { x: 10, y: 20 }])],
    ]);
    const crossing: SiteCrossing = { at: { x: 10, y: 10 }, a: 'v', b: 'p', severity: 'blocked' };
    const seg = (flowId: string, unit: number, t0: number, t1: number): MoverSegment =>
      ({ flowId, mover: flowId === 'v' ? 'forklift' : 'person', unit, t0, t1, i0: 0, i1: 1, kind: 'move' });
    const disjoint = [seg('v', 0, 400, 402), seg('v', 1, 500, 502), seg('p', 0, 450, 452)];
    const [clear] = conflictMoments([crossing], tracks, disjoint);
    expect(clear.level).toBe('clear');
    expect(clear.windows).toEqual([]);
    expect(clear.vehiclePasses).toBe(2);
    expect(clear.personPasses).toBe(1);
    const [once] = conflictMoments([crossing], tracks, [...disjoint, seg('p', 1, 400, 402)]);
    expect(once.level).toBe('occasional');
    expect(once.windows).toHaveLength(1);
    expect(once.windows[0].t0).toBeCloseTo(400.7, 6);
    expect(once.windows[0].t1).toBeCloseTo(401.3, 6);
    const busy = [0, 1, 2, 3, 4].flatMap(k => [seg('v', k, 400 + 10 * k, 402 + 10 * k), seg('p', k, 400 + 10 * k, 402 + 10 * k)]);
    expect(conflictMoments([crossing], tracks, busy)[0].level).toBe('frequent');
  });

  it('rates every crossing of the sample site', () => {
    const p = sampleSite();
    const moments = siteConflicts(p, BASE_SCENARIO);
    expect(moments).toHaveLength(siteCrossingsMemo(routeSiteMemo(p)).length);
    for (const m of moments) expect(['clear', 'occasional', 'frequent']).toContain(m.level);
  });
});

describe('simStore', () => {
  it('toggles, scrubs within the day and reads stations and movers', () => {
    useStore.getState().load(sampleSite());
    const s = useSimStore.getState();
    s.toggle();
    const st = useSimStore.getState();
    expect(st.on).toBe(true);
    const r = st.result!;
    expect(r).toBe(simulate(useStore.getState().project, BASE_SCENARIO));
    st.setT(0);
    expect(useSimStore.getState().t).toBe(r.start);
    st.setT(9999);
    expect(useSimStore.getState().t).toBe(r.end);
    const states = stationStateAt(380);
    expect(states.size).toBe(r.factory.stations.size);
    expect([...states.values()].some(x => x.busy > 0)).toBe(true);
    const movers = moversAt(361);
    for (const m of movers) expect(Number.isFinite(m.pos.x) && Number.isFinite(m.heading)).toBe(true);
    st.setScenario({ demandFactor: 2 });
    expect(useSimStore.getState().result!.factory.jobs).toHaveLength(r.factory.jobs.length * 2);
    useSimStore.getState().toggle();
    expect(useSimStore.getState().on).toBe(false);
  });
});
