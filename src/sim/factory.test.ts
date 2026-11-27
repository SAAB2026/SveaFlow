import { describe, expect, it } from 'vitest';
import { sampleWorkshop } from '../data/sampleWorkshop';
import { portPoint, routeFlowsMemo } from '../analysis/route';
import type { Item, Project } from '../core/types';
import { BASE_SCENARIO, Calendar, EventHeap, runEvents } from './engine';
import { jobSegmentAt, pointAt, pressureAt, simulateBuilding, simulateBuildingMemo } from './factory';

const overloaded = (): Project => {
  const p = sampleWorkshop();
  // 60 min x 10 batches = 600 min of work at one single-operator station in a 450 min day
  return { ...p, flows: [{ id: 'f_hot', name: 'Hot', color: '#000', batchesPerDay: 10, steps: [
    { itemId: 'it_p1', op: 'Receive', minutes: 1 },
    { itemId: 'it_m1', op: 'Mill', minutes: 60 },
  ] }] };
};

describe('engine', () => {
  it('orders events by minute, then by scheduling order', () => {
    const h = new EventHeap<string>();
    h.push(5, 'c'); h.push(1, 'a'); h.push(5, 'd'); h.push(1, 'b'); h.push(3, 'x');
    const seen: string[] = [];
    runEvents(h, ev => { seen.push(ev.data); if (ev.data === 'x') h.push(3, 'y'); });
    expect(seen).toEqual(['a', 'b', 'x', 'y', 'c', 'd']);
  });

  it('builds the default day as 450 working minutes around the break', () => {
    const cal = new Calendar([{ start: 360, end: 840, breaks: [{ start: 600, end: 630 }] }]);
    expect(cal.working).toBe(450);
    expect(cal.windows).toEqual([[360, 600], [630, 840]]);
    expect(cal.inWork(610)).toBe(false);
    expect(cal.nextWork(610)).toBe(630);
    expect(cal.consume(590, 20)).toEqual({ pieces: [[590, 600], [630, 640]], end: 640 });
    expect(cal.consume(830, 20).end).toBeNull();
  });
});

describe('simulateBuilding', () => {
  it('gives an identical log for the same input', () => {
    const a = simulateBuilding(sampleWorkshop(), BASE_SCENARIO);
    const b = simulateBuilding(sampleWorkshop(), BASE_SCENARIO);
    const strip = (l: typeof a) => JSON.stringify({ ...l, routes: undefined, stations: [...l.stations] });
    expect(strip(a)).toBe(strip(b));
    expect(a.segments.length).toBeGreaterThan(50);
  });

  it('runs the sample day: every batch released, most finished, work matches step minutes', () => {
    const p = sampleWorkshop();
    const log = simulateBuilding(p, BASE_SCENARIO);
    expect(log.workingMinutes).toBe(450);
    expect(log.jobs).toHaveLength(12);
    expect(log.done + log.carry + log.blocked).toBe(12);
    expect(log.done).toBeGreaterThanOrEqual(10);
    for (const job of log.jobs.filter(j => j.status === 'done')) {
      const flow = p.flows.find(f => f.id === job.flowId)!;
      const segs = log.segments.slice(job.first, job.first + job.count);
      const work = segs.filter(s => s.kind === 'work').reduce((a, s) => a + s.t1 - s.t0, 0);
      expect(work).toBeCloseTo(flow.steps.reduce((a, s) => a + s.minutes, 0), 6);
      for (let i = 1; i < segs.length; i++) expect(segs[i].t0).toBeGreaterThanOrEqual(segs[i - 1].t1 - 1e-9);
    }
    const mill = log.stations.get('it_m1')!;
    expect(mill.summary.utilisation).toBeCloseTo((22 * 8) / 450, 6);
    expect(['flowing', 'backing']).toContain(mill.summary.pressure);
  });

  it('pauses work over the break and resumes after it', () => {
    const log = simulateBuilding(sampleWorkshop(), BASE_SCENARIO);
    const work = log.segments.filter(s => s.kind === 'work');
    for (const s of work) expect(s.t1 <= 600 + 1e-9 || s.t0 >= 630 - 1e-9).toBe(true);
    for (const s of log.segments.filter(s => s.kind === 'travel')) expect(s.t0 < 600 || s.t0 >= 630).toBe(true);
    // a job straddling the break: work, a break wait, then more work at the same station
    const p = sampleWorkshop();
    const long: Project = { ...p, flows: [{ id: 'f_long', name: 'Long', color: '#000', batchesPerDay: 1, steps: [
      { itemId: 'it_m1', op: 'Mill', minutes: 250 },
    ] }] };
    const l2 = simulateBuilding(long, BASE_SCENARIO);
    const segs = l2.segments.map(s => [s.kind, s.why ?? '', s.t0, s.t1]);
    expect(segs).toEqual([['work', '', 360, 600], ['wait', 'break', 600, 630], ['work', '', 630, 640]]);
    expect(l2.jobs[0]).toMatchObject({ status: 'done', finished: 640 });
  });

  it('ends an overloaded station in overflow with a growing queue and carry-over', () => {
    const log = simulateBuilding(overloaded(), BASE_SCENARIO);
    const st = log.stations.get('it_m1')!;
    expect(st.summary.pressure).toBe('overflow');
    expect(st.summary.utilisation).toBeGreaterThan(0.95);
    expect(st.summary.endQueue).toBeGreaterThanOrEqual(2);
    const peak = st.points.find(pt => pt.queue === st.summary.maxQueue)!;
    expect(peak.t).toBeGreaterThan(700);
    const early = pointAt(st, 420).queue, late = pointAt(st, 830).queue;
    expect(late).toBeGreaterThan(early);
    expect(pressureAt(st, pointAt(st, 830), 830)).toBe('overflow');
    expect(log.carry).toBeGreaterThanOrEqual(3);
    expect(log.stations.get('it_p1')!.summary.pressure).toBe('idle');
  });

  it('doubles the demand and halves the load with an extra shift', () => {
    const p = sampleWorkshop();
    const base = simulateBuilding(p, BASE_SCENARIO).stations.get('it_m1')!.summary.utilisation;
    const twice = simulateBuilding(p, { extraShift: false, demandFactor: 2 });
    expect(twice.jobs).toHaveLength(24);
    // the last batches reach the mill late and carry over part of their work
    const u2 = twice.stations.get('it_m1')!.summary.utilisation;
    expect(u2).toBeGreaterThan(base * 1.8);
    expect(u2).toBeLessThanOrEqual(base * 2 + 1e-9);
    const shift = simulateBuilding(p, { extraShift: true, demandFactor: 1 });
    expect(shift.workingMinutes).toBe(900);
    expect(shift.end).toBe(1320);
    expect(shift.stations.get('it_m1')!.summary.utilisation).toBeCloseTo(base / 2, 6);
  });

  it('parks a job when a leg cannot be routed', () => {
    const p = sampleWorkshop();
    const port = portPoint(p.items.find(i => i.id === 'it_a5')!);
    const box: Item = { id: 'it_box', assetId: 'box', label: 'B', name: 'Box', position: port, rotation: 0, elevation: 0,
      size: { w: 6, d: 6, h: 1 }, props: {}, provenance: { source: 'user' } };
    const log = simulateBuilding({ ...p, items: [...p.items, box] }, BASE_SCENARIO);
    expect(log.blocked).toBeGreaterThan(0);
    const parked = log.jobs.find(j => j.status === 'blocked')!;
    const last = log.segments[parked.first + parked.count - 1];
    expect(last).toMatchObject({ kind: 'wait', why: 'blocked', t1: log.end });
  });

  it('reads a job at a moment with a binary search', () => {
    const log = simulateBuilding(sampleWorkshop(), BASE_SCENARIO);
    const job = log.jobs[0];
    for (let k = job.first; k < job.first + job.count; k++) {
      const s = log.segments[k];
      expect(jobSegmentAt(log, job, (s.t0 + s.t1) / 2)).toBe(k);
    }
    expect(jobSegmentAt(log, job, 100)).toBe(-1);
  });

  it('simulates the sample in well under 10 ms and memoises on identity', () => {
    const p = sampleWorkshop();
    routeFlowsMemo(p); // routing is shared with the flow view and cached separately
    simulateBuilding(p, BASE_SCENARIO);
    const runs = 20;
    const t0 = performance.now();
    for (let i = 0; i < runs; i++) simulateBuilding(p, BASE_SCENARIO);
    const ms = (performance.now() - t0) / runs;
    expect(ms).toBeLessThan(10);
    expect(simulateBuildingMemo(p, BASE_SCENARIO)).toBe(simulateBuildingMemo(p, BASE_SCENARIO));
    expect(simulateBuildingMemo(p, { extraShift: true, demandFactor: 1 })).not.toBe(simulateBuildingMemo(p, BASE_SCENARIO));
  });
});
