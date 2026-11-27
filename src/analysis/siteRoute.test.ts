import { describe, expect, it } from 'vitest';
import { sampleSite } from '../data/sampleSite';
import { dist, pointInPoly } from '../core/geometry';
import { buildingFootprint, resolvedBuildings } from '../core/site';
import type { Building, Project, SiteElement, SiteFlow, Vec2 } from '../core/types';
import { routeSite, routeSiteMemo, siteCrossings, siteStatus } from './siteRoute';

function distToSeg(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}
const inBand = (p: Vec2, e: SiteElement) => !!e.path && e.path.some((q, i) => i > 0 && distToSeg(p, e.path![i - 1], q) <= (e.width ?? 0) / 2);

/** Points every 0.25 m along a polyline. */
function samples(path: Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    const n = Math.max(1, Math.ceil(dist(a, b) / 0.25));
    for (let s = 0; s <= n; s++) out.push({ x: a.x + ((b.x - a.x) * s) / n, y: a.y + ((b.y - a.y) * s) / n });
  }
  return out;
}

const withSite = (p: Project, elements: SiteElement[], flows: SiteFlow[]): Project =>
  ({ ...p, site: { ...p.site, elements: [...p.site.elements, ...elements], flows } });

const box = (id: string, x: number, y: number, w: number, d: number): Building => ({
  id, name: id, kind: 'utility', origin: { x, y }, rotation: 0, color: '#64748b',
  doc: {
    hall: {
      width: w, depth: d, height: 6, openings: [],
      walls: [
        { id: 'n', a: { x: 0, y: 0 }, b: { x: w, y: 0 }, thickness: 0.25, height: 6 },
        { id: 'e', a: { x: w, y: 0 }, b: { x: w, y: d }, thickness: 0.25, height: 6 },
        { id: 's', a: { x: w, y: d }, b: { x: 0, y: d }, thickness: 0.25, height: 6 },
        { id: 'w', a: { x: 0, y: d }, b: { x: 0, y: 0 }, thickness: 0.25, height: 6 },
      ],
    },
    zones: [], items: [], flows: [],
  },
});

const footprints = (p: Project) => resolvedBuildings(p).map(buildingFootprint);

describe('routeSite', () => {
  it('routes every sample flow unblocked, outside buildings, with return trips per day', () => {
    const p = sampleSite();
    const routes = routeSite(p);
    expect(routes).toHaveLength(p.site.flows.length);
    const fps = footprints(p);
    for (const r of routes) {
      const flow = p.site.flows.find(f => f.id === r.flowId)!;
      expect(r.blocked).toBe(false);
      expect(r.status).not.toBe('blocked');
      expect(r.legs).toHaveLength(flow.stops.length - 1);
      expect(r.path.length).toBeGreaterThanOrEqual(2);
      expect(r.length).toBeGreaterThan(dist(r.path[0], r.path[r.path.length - 1]) - 1e-6);
      expect(r.perDay).toBeCloseTo(r.length * flow.tripsPerDay * 2, 6);
      for (const s of samples(r.path)) for (const fp of fps) expect(pointInPoly(s, fp)).toBe(false);
    }
    expect(siteStatus(p).routes).not.toBe('blocked');
  });

  it('keeps trucks off the walkway even when it is a shortcut people take', () => {
    // a U-shaped road whose open end is bridged by a walkway
    const road: SiteElement = { id: 'e_u', kind: 'road', path: [{ x: 10, y: 70 }, { x: 10, y: 10 }, { x: 110, y: 10 }, { x: 110, y: 70 }], width: 7 };
    const shortcut: SiteElement = { id: 'e_short', kind: 'walkway', path: [{ x: 10, y: 70 }, { x: 110, y: 70 }], width: 3 };
    const stops = [{ point: { x: 10, y: 66 } }, { point: { x: 110, y: 66 } }];
    const p: Project = { ...sampleSite(), buildings: [], site: { width: 120, depth: 80, elements: [road, shortcut], flows: [
      { id: 'sf_truck', name: 'Truck', mover: 'truck', color: '#475569', tripsPerDay: 4, stops },
      { id: 'sf_walk', name: 'Walk', mover: 'person', color: '#16a34a', tripsPerDay: 4, stops },
    ] } };
    const [t, walker] = routeSite(p);
    expect(t.status).toBe('ok');
    for (const s of samples(t.path)) if (inBand(s, shortcut)) expect(inBand(s, road)).toBe(true);
    expect(t.length).toBeGreaterThan(200);
    expect(walker.status).toBe('ok');
    expect(walker.length).toBeLessThan(t.length - 50);
    expect(samples(walker.path).some(s => inBand(s, shortcut) && !inBand(s, road))).toBe(true);
  });

  it('reroutes or blocks the truck when a building is placed across the ring road', () => {
    const p0 = sampleSite();
    const before = routeSite(p0).find(r => r.mover === 'truck')!;
    const ring = p0.site.elements.find(e => e.id === 'e_ring')!;
    // straddle the west side of the ring road, between the gate and the truck yard
    const west = ring.path![0].x;
    const wall = box('b_block', west - 5, 60, 10, 10);
    const fp = buildingFootprint(wall);
    expect(samples(before.path).some(s => pointInPoly(s, fp))).toBe(true);
    const p = { ...p0, buildings: [...p0.buildings, wall] };
    const after = routeSite(p).find(r => r.mover === 'truck')!;
    if (!after.blocked) {
      expect(after.length).toBeGreaterThan(before.length + 1);
      for (const s of samples(after.path)) expect(pointInPoly(s, fp)).toBe(false);
    }
    // a fence right across the site cuts the gate off from the docks
    const fence: SiteElement = { id: 'e_cut', kind: 'fence', path: [{ x: 0, y: 75 }, { x: p0.site.width, y: 75 }] };
    const sealed = withSite(p0, [fence], p0.site.flows);
    expect(routeSite(sealed).find(r => r.mover === 'truck')!.blocked).toBe(true);
  });

  it('routes people from the staff parking to the workshop exit', () => {
    const p = sampleSite();
    const flow = p.site.flows.find(f => f.mover === 'person')!;
    const staff = routeSite(p).find(r => r.flowId === flow.id)!;
    expect(staff.blocked).toBe(false);
    const parking = p.site.elements.find(e => e.kind === 'parking')!;
    expect(pointInPoly(staff.path[0], parking.polygon!)).toBe(true);
    const k = flow.stops.findIndex(s => s.buildingId === 'b_workshop' && s.openingId === 'o_exit');
    expect(k).toBeGreaterThan(0);
    const leg = staff.legs[k - 1];
    expect(leg.blocked).toBe(false);
    // emergency exit on the west wall at local (0, 6.2); its stop is 1.5 m outside
    const ws = p.buildings.find(b => b.id === 'b_workshop')!;
    const exitStop = { x: ws.origin.x - 1.5, y: ws.origin.y + 6.2 };
    expect(dist(leg.path[leg.path.length - 1], exitStop)).toBeLessThan(0.5);
    for (const s of samples(leg.path)) expect(pointInPoly(s, buildingFootprint(ws))).toBe(false);
  });

  it('finds the hotspot where the staff walkway meets the inner road', () => {
    const p0 = sampleSite();
    const walk = p0.site.elements.find(e => e.id === 'e_walk_staff')!;
    const inner = p0.site.elements.find(e => e.id === 'e_inner')!;
    const routes0 = routeSite(p0);
    const people = new Set(routes0.filter(r => r.mover === 'person').map(r => r.flowId));
    const atRoad = siteCrossings(routes0).filter(h => people.has(h.b) && inBand(h.at, walk) && inBand(h.at, inner));
    expect(atRoad.length).toBeGreaterThan(0);
    for (const h of atRoad) expect(h.severity).toBe(['truck', 'forklift'].includes(routes0.find(r => r.flowId === h.a)!.mover) ? 'blocked' : 'tight');
    expect(siteStatus(p0).crossings).toBe(siteCrossings(routes0).length);

    // an AGV along the inner road is a softer hotspot than a forklift
    const y = inner.path![0].y, x = walk.path![0].x;
    const extra: SiteFlow[] = [
      { id: 'sf_cart', name: 'Cart', mover: 'agv', color: '#0b5fff', tripsPerDay: 8, stops: [{ point: { x: x - 12, y } }, { point: { x: x + 12, y } }] },
      { id: 'sf_lift', name: 'Lift', mover: 'forklift', color: '#f59e0b', tripsPerDay: 8, stops: [{ point: { x: x + 12, y } }, { point: { x: x - 12, y } }] },
    ];
    const p = withSite(p0, [], [...p0.site.flows, ...extra]);
    const hits = siteCrossings(routeSite(p));
    const cart = hits.find(h => h.a === 'sf_cart' && people.has(h.b));
    const lift = hits.find(h => h.a === 'sf_lift' && people.has(h.b));
    expect(cart?.severity).toBe('tight');
    expect(lift?.severity).toBe('blocked');
    expect(dist(cart!.at, { x, y })).toBeLessThan(3);
  });

  it('taxis aircraft from the apron to the runway on airfield paving only, through hangar gates only', () => {
    const base = sampleSite();
    const runway: SiteElement = { id: 'e_rwy', kind: 'runway', path: [{ x: 0, y: 30 }, { x: 400, y: 30 }], width: 45 };
    const taxiways: SiteElement[] = [
      { id: 'e_twy', kind: 'taxiway', path: [{ x: 40, y: 110 }, { x: 360, y: 110 }], width: 18 },
      { id: 'e_twy_w', kind: 'taxiway', path: [{ x: 50, y: 110 }, { x: 50, y: 40 }], width: 18 },
      { id: 'e_twy_e', kind: 'taxiway', path: [{ x: 350, y: 110 }, { x: 350, y: 40 }], width: 18 },
    ];
    const apron: SiteElement = { id: 'e_apron', kind: 'apron', polygon: [{ x: 150, y: 115 }, { x: 250, y: 115 }, { x: 250, y: 170 }, { x: 150, y: 170 }] };
    const lawn: SiteElement = { id: 'e_lawn', kind: 'lawn', polygon: [{ x: 60, y: 55 }, { x: 340, y: 55 }, { x: 340, y: 100 }, { x: 60, y: 100 }] };
    const shell = box('b_hangar', 170, 170, 60, 25);
    const hangar: Building = { ...shell, doc: { ...shell.doc, hall: { ...shell.doc.hall, openings: [
      { id: 'o_door', kind: 'gate', name: 'Hangar door', a: { x: 10, y: 0 }, b: { x: 50, y: 0 }, height: 10 },
      { id: 'o_side', kind: 'door', name: 'Side door', a: { x: 60, y: 5 }, b: { x: 60, y: 15 }, height: 4 },
    ] } } };
    const flows: SiteFlow[] = [
      { id: 'sf_out', name: 'Taxi out', mover: 'aircraft', color: '#0f172a', tripsPerDay: 4, stops: [{ elementId: 'e_apron' }, { point: { x: 300, y: 30 } }] },
      { id: 'sf_tow', name: 'Tow out', mover: 'aircraft', color: '#334155', tripsPerDay: 2, stops: [{ buildingId: 'b_hangar', openingId: 'o_door' }, { point: { x: 120, y: 30 } }] },
      { id: 'sf_side', name: 'Side door', mover: 'aircraft', color: '#334155', tripsPerDay: 1, stops: [{ buildingId: 'b_hangar', openingId: 'o_side' }, { elementId: 'e_apron' }] },
      { id: 'sf_crew', name: 'Crew', mover: 'person', color: '#16a34a', tripsPerDay: 10, stops: [{ point: { x: 140, y: 140 } }, { point: { x: 260, y: 140 } }] },
    ];
    const p: Project = { ...base, site: { width: 400, depth: 200, elements: [runway, ...taxiways, apron, lawn], flows }, buildings: [hangar] };
    const [out, tow, side] = routeSite(p);
    const paved = (s: Vec2) => inBand(s, runway) || taxiways.some(t => inBand(s, t)) || pointInPoly(s, apron.polygon!);
    for (const r of [out, tow]) {
      expect(r.status, r.flowId).toBe('ok');
      for (const s of samples(r.path)) expect(paved(s), `${r.flowId} ${s.x.toFixed(1)},${s.y.toFixed(1)}`).toBe(true);
      expect(r.length).toBeGreaterThan(dist(r.path[0], r.path[r.path.length - 1]) + 50);
    }
    expect(side.blocked).toBe(true);
    const hit = siteCrossings(routeSite(p)).find(h => h.a === 'sf_out' && h.b === 'sf_crew');
    expect(hit?.severity).toBe('blocked');
  });

  it('caches on the site, buildings and active hall and routes the sample fast', () => {
    const p = sampleSite();
    const a = routeSiteMemo(p);
    expect(routeSiteMemo({ ...p, items: [] })).toBe(a);
    expect(routeSiteMemo({ ...p, site: { ...p.site } })).not.toBe(a);
    const times: number[] = [];
    for (let i = 0; i < 3; i++) {
      const fresh = sampleSite();
      const t0 = performance.now();
      routeSite(fresh);
      times.push(performance.now() - t0);
    }
    console.log(`site routing (cold grid) ms: ${times.map(t => t.toFixed(1)).join(', ')}`);
    expect(Math.min(...times)).toBeLessThan(30);
  });
});
