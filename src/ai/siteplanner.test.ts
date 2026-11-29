import { describe, expect, it } from 'vitest';
import type { Project, Vec2 } from '../core/types';
import { applyOp, useStore } from '../core/store';
import { bounds, polysOverlap } from '../core/geometry';
import { buildingFootprint, resolvedBuildings } from '../core/site';
import { routeSite } from '../analysis/siteRoute';
import { sampleSite } from '../data/sampleSite';
import { parseCommand } from './parse';
import { propose, type PlanProposal } from './planner';

const site = () => sampleSite();
const after = (p: Project, pr: PlanProposal) => pr.ops.reduce(applyOp, p);
const rank = { ok: 0, tight: 1, blocked: 2 } as const;

const ask = (p: Project, text: string) => propose(parseCommand(text, p, { view: 'site' }), p);

function segBoxDist(a: Vec2, b: Vec2, box: { x0: number; y0: number; x1: number; y1: number }): number {
  // Sampled distance from a segment to a box: plenty for a 0.5 m road margin check.
  let best = Infinity;
  const n = Math.max(2, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.1));
  for (let i = 0; i <= n; i++) {
    const p = { x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n };
    best = Math.min(best, Math.hypot(Math.max(0, box.x0 - p.x, p.x - box.x1), Math.max(0, box.y0 - p.y, p.y - box.y1)));
  }
  return best;
}

/** Independent geometric and routing check of an applied site proposal. */
function assertSiteValid(p: Project, pr: PlanProposal) {
  expect(pr.scale).toBe('site');
  expect(pr.feasible).toBe(true);
  const q = after(p, pr);
  const all = resolvedBuildings(q);
  const b = all.find(x => x.id === pr.buildingId)!;
  expect(b, 'proposal names its building').toBeTruthy();
  const bb = bounds(buildingFootprint(b));
  expect(bb.x0).toBeGreaterThanOrEqual(0);
  expect(bb.y0).toBeGreaterThanOrEqual(0);
  expect(bb.x1).toBeLessThanOrEqual(q.site.width);
  expect(bb.y1).toBeLessThanOrEqual(q.site.depth);
  for (const o of all) {
    if (o.id === b.id) continue;
    const ob = bounds(buildingFootprint(o));
    const gap = Math.hypot(Math.max(0, ob.x0 - bb.x1, bb.x0 - ob.x1), Math.max(0, ob.y0 - bb.y1, bb.y0 - ob.y1));
    expect(gap, `${b.name} keeps 4 m from ${o.name}`).toBeGreaterThanOrEqual(4 - 1e-6);
  }
  const fp = buildingFootprint(b);
  for (const e of q.site.elements) {
    if (['parking', 'yard', 'apron'].includes(e.kind) && e.polygon) expect(polysOverlap(fp, e.polygon), `${b.name} off ${e.name}`).toBe(false);
    if (e.kind === 'container' && e.position && e.size) {
      const t = ((e.rotation ?? 0) * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t), { w, d } = e.size, at = e.position;
      const box = [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]].map(([x, y]) => ({ x: at.x + x * c + y * s, y: at.y - x * s + y * c }));
      expect(polysOverlap(fp, box), `${b.name} off ${e.name}`).toBe(false);
    }
  }
  for (const e of q.site.elements) {
    if (!['road', 'runway', 'taxiway'].includes(e.kind) || !e.path) continue;
    const half = (e.width ?? 6) / 2;
    for (let i = 1; i < e.path.length; i++) expect(segBoxDist(e.path[i - 1], e.path[i], bb), `${b.name} off ${e.name}`).toBeGreaterThanOrEqual(half);
  }
  const before = new Map(routeSite(p).map(r => [r.flowId, r.status]));
  for (const r of routeSite(q)) expect(rank[r.status], `${r.name} stays ${before.get(r.flowId)}`).toBeLessThanOrEqual(rank[before.get(r.flowId) ?? 'ok']);
}

describe('site commands', () => {
  const p = site();

  it('reads building, route and crossing requests in the site view', () => {
    expect(parseCommand('Add a warehouse near the gate', p, { view: 'site' })).toMatchObject({ kind: 'sitePlace', template: 'warehouse', target: { kind: 'element', id: 'e_gate' } });
    expect(parseCommand('add a paint shop near parking', p, { view: 'site' })).toMatchObject({ kind: 'sitePlace', template: 'paint', target: { id: 'e_parking' } });
    expect(parseCommand('Move the paint shop next to assembly', p, { view: 'site' })).toMatchObject({ kind: 'siteMove', buildingId: 'b_paint', target: { kind: 'building', id: 'b_assembly' } });
    expect(parseCommand('Where should a new hangar go?', p, { view: 'site' })).toMatchObject({ kind: 'sitePlace', template: 'hangar' });
    expect(parseCommand('Shorten the truck route', p, { view: 'site' })).toMatchObject({ kind: 'siteShorten', flowIds: ['sf_truck'] });
    expect(parseCommand('Fix the crossings', p, { view: 'site' })).toMatchObject({ kind: 'siteCrossings' });
    expect(parseCommand('Turn the warehouse to face the road', p, { view: 'site' })).toMatchObject({ kind: 'siteRotate', buildingId: 'b_warehouse', face: { kind: 'road' } });
  });

  it('adds a building only when the building is what is added', () => {
    expect(parseCommand('put a jet on the office roof', p, { view: 'site' }).kind).not.toBe('sitePlace');
    expect(parseCommand('add a billion pallets to the warehouse', p, { view: 'orbit' }).kind).not.toBe('sitePlace');
    expect(parseCommand('add a pallet rack to the warehouse', p, { view: 'site' }).kind).not.toBe('sitePlace');
    expect(parseCommand('add a new office near the gate', p, { view: 'site' })).toMatchObject({ kind: 'sitePlace', template: 'office' });
    expect(parseCommand('build a second hangar next to the road', p, { view: 'site' })).toMatchObject({ kind: 'sitePlace', template: 'hangar' });
  });

  it('keeps equipment commands working, at the site and inside a building', () => {
    expect(parseCommand('Move M4 next to M3', p, { view: 'site' }).kind).toBe('move');
    expect(parseCommand('Fit a jig near the office', p, { view: 'orbit' }).kind).toBe('place');
    expect(parseCommand('Shorten the flow', p, { view: 'orbit' }).kind).toBe('optimiseFlow');
    expect(parseCommand('Add a warehouse near the gate', p, { view: 'orbit' }).kind).toBe('sitePlace');
  });

  it('offers site examples for text it cannot read at the site', () => {
    const i = parseCommand('make it nicer', p, { view: 'site' });
    expect(i).toMatchObject({ kind: 'unknown', site: true });
    expect(i.kind === 'unknown' && i.suggestions.length).toBeGreaterThan(0);
  });
});

describe('site planner', () => {
  it('adds a building near the gate without touching buildings, roads or routes', () => {
    const p = site();
    const r = ask(p, 'Add an office near the gate');
    expect(r.proposals.length).toBeGreaterThan(0);
    for (const pr of r.proposals) {
      assertSiteValid(p, pr);
      expect(pr.checks.some(c => c.text === 'Routes ok')).toBe(true);
      expect(pr.ops[0]).toMatchObject({ t: 'addBuilding' });
    }
  });

  it('moves a building next to another and keeps every route ok', () => {
    const p = site();
    const r = ask(p, 'Move the paint shop next to assembly');
    expect(r.proposals.length).toBeGreaterThan(0);
    expect(r.proposals.length).toBeLessThanOrEqual(3);
    for (const pr of r.proposals) assertSiteValid(p, pr);
  });

  it('moves a building only where its routes still work, and says why when no spot does', () => {
    const p = site();
    const r = ask(p, 'Move the warehouse next to the main gate');
    expect(r.proposals).toHaveLength(0);
    // By the gate there is only lawn and fence for the warehouse docks to face: trucks could not reach them.
    expect(r.infeasible?.reason).toBe('Every free spot by Main gate makes a route worse');
    const free = { ...p, site: { ...p.site, flows: [] } };
    const moved = ask(free, 'Move the warehouse next to the main gate');
    expect(moved.proposals.length).toBeGreaterThan(0);
    for (const pr of moved.proposals) {
      assertSiteValid(free, pr);
      const bb = bounds(buildingFootprint(resolvedBuildings(after(free, pr)).find(b => b.id === 'b_warehouse')!));
      expect(Math.hypot(Math.max(0, bb.x0 - 30, 30 - bb.x1), Math.max(0, bb.y0 - 129, 129 - bb.y1))).toBeLessThanOrEqual(30);
    }
  });

  it('shortens the truck route with a real routed improvement', () => {
    const p = site();
    const r = ask(p, 'Shorten the truck route');
    expect(r.proposals.length).toBeGreaterThan(0);
    const before = routeSite(p).find(x => x.flowId === 'sf_truck')!.perDay;
    for (const pr of r.proposals) {
      assertSiteValid(p, pr);
      expect(routeSite(after(p, pr)).find(x => x.flowId === 'sf_truck')!.perDay).toBeLessThan(before);
      expect(pr.checks.some(c => c.text === 'Shorter truck route')).toBe(true);
    }
  });

  it('turns a building in place or with a small shift', () => {
    const p = site();
    const r = ask(p, 'Turn the office');
    for (const pr of r.proposals) assertSiteValid(p, pr);
  });

  it('finds room for a hangar on open ground and reports when there is none', () => {
    const full = site();
    const packed = { ...full, site: { ...full.site, depth: 100 } };
    const none = ask(packed, 'Where should a new hangar go?');
    expect(none.proposals).toHaveLength(0);
    expect(none.site).toBe(true);
    expect(none.infeasible?.reason).toBe('No free spot');
    expect(none.infeasible!.reason.length).toBeLessThan(40);

    const roomy = { ...full, site: { ...full.site, width: 330 } };
    expect(ask(full, 'Where should a new hangar go?').proposals.length).toBeGreaterThan(0);
    const r = ask(roomy, 'Where should a new hangar go?');
    expect(r.proposals.length).toBe(3);
    for (const pr of r.proposals) assertSiteValid(roomy, pr);
    const ids = new Set(r.proposals.map(pr => pr.title));
    expect(ids.size).toBe(3);
  });

  it('prefers sheltered gates when the climate is known', () => {
    const p = site();
    // Cold wind only from the south: a gate facing south is blasted, any other is sheltered.
    const cold = Array.from({ length: 16 }, (_, k) => (k === 8 ? 0.2 : 0));
    const climate = { source: 'test', fetched: '2026-01-01', tempMeanC: 2, heatingDegreeDays: 5000, snowDays: 60, stormDays: 2, radiationKWhM2: 900, windRose: Array.from({ length: 16 }, () => [0, 0, 0, 0]), coldWindRose: cold };
    const roomy = { ...p, site: { ...p.site, width: 260 } };
    const r = propose(parseCommand('Where should a new hangar go?', roomy, { view: 'site' }), roomy, { climate });
    expect(r.proposals.length).toBeGreaterThan(0);
    expect(r.proposals[0].checks.some(c => c.text === 'Gates sheltered')).toBe(true);
  });

  it('previews and applies as one undo step', () => {
    const p = site();
    const st = useStore.getState();
    st.load(p);
    const pr = ask(p, 'Add an office near the gate').proposals[0];
    const base = useStore.getState().project;
    useStore.getState().preview(pr.ops);
    useStore.setState({ gestureBase: null });
    expect(useStore.getState().project.buildings.length).toBe(p.buildings.length + 1);
    useStore.setState({ project: base });
    expect(useStore.getState().project).toBe(base);
    useStore.getState().apply(pr.ops, pr.title);
    expect(useStore.getState().project.buildings.length).toBe(p.buildings.length + 1);
    expect(useStore.getState().past.length).toBe(1);
    useStore.getState().undo();
    expect(useStore.getState().project).toBe(base);
  });
});
