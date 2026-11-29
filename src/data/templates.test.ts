import { describe, it, expect } from 'vitest';
import type { BuildingDoc, Project, Vec2 } from '../core/types';
import { bounds, footprint, polysOverlap } from '../core/geometry';
import { buildingFootprint, resolvedBuildings } from '../core/site';
import { CATALOG } from '../catalog/catalog';
import { findConflicts } from '../analysis/checks';
import { routeFlows } from '../analysis/route';
import { routeSite, siteCrossings, siteStatus } from '../analysis/siteRoute';
import { TEMPLATES, buildingFromTemplate, templateDoc } from './templates';
import { sampleSite } from './sampleSite';
import { sampleWorkshop } from './sampleWorkshop';

const asProject = (doc: BuildingDoc): Project => ({ ...sampleWorkshop(), ...doc, library: [] });
const unique = (xs: string[]) => new Set(xs).size === xs.length;
const E = 1e-6;

/** Rectangle covering a polyline segment of the given width (no end caps). */
function band(a: Vec2, b: Vec2, width: number): Vec2[] {
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const nx = (-(b.y - a.y) / len) * (width / 2), ny = ((b.x - a.x) / len) * (width / 2);
  return [{ x: a.x + nx, y: a.y + ny }, { x: b.x + nx, y: b.y + ny }, { x: b.x - nx, y: b.y - ny }, { x: a.x - nx, y: a.y - ny }];
}

describe('building templates', () => {
  it('have unique ids and the seven expected kinds of building', () => {
    expect(unique(TEMPLATES.map(t => t.id))).toBe(true);
    expect(TEMPLATES.map(t => t.id).sort()).toEqual(['assembly', 'blank', 'machining', 'office', 'paint', 'parking', 'warehouse']);
  });

  it('give each new building a fresh id and its own copy of the contents', () => {
    const a = buildingFromTemplate('assembly', { x: 1, y: 2 });
    const b = buildingFromTemplate('assembly', { x: 1, y: 2 });
    expect(a.id).not.toBe(b.id);
    expect(a.origin).toEqual({ x: 1, y: 2 });
    expect(a.rotation).toBe(0);
    expect(a.doc.items).not.toBe(b.doc.items);
    expect(() => buildingFromTemplate('nope', { x: 0, y: 0 })).toThrow();
  });

  it('copy the measured workshop exactly', () => {
    const ws = sampleWorkshop();
    expect(templateDoc('machining')).toEqual({ hall: ws.hall, zones: ws.zones, items: ws.items, flows: ws.flows, underlay: ws.underlay });
  });

  describe.each(TEMPLATES.map(t => [t.id, t] as const))('%s', (id, t) => {
    const doc = templateDoc(id);
    const { width: W, depth: D } = doc.hall;

    it('matches its listed size', () => {
      expect([W, D, doc.hall.height]).toEqual([t.size.w, t.size.d, t.size.h]);
      expect(buildingFromTemplate(id, { x: 0, y: 0 }).kind).toBe(t.kind);
    });

    it('uses catalog assets only, with unique ids', () => {
      if (id === 'machining') return; // the measured drawing keeps its CAD bench
      for (const i of doc.items) expect(CATALOG.some(a => a.id === i.assetId), i.assetId).toBe(true);
      expect(unique(doc.items.map(i => i.id))).toBe(true);
      expect(unique(doc.zones.map(z => z.id))).toBe(true);
      expect(unique(doc.hall.openings.map(o => o.id))).toBe(true);
    });

    it('keeps every item inside the hall', () => {
      for (const i of doc.items) {
        const b = bounds(footprint(i));
        expect(b.x0 >= -E && b.y0 >= -E && b.x1 <= W + E && b.y1 <= D + E, i.label).toBe(true);
      }
    });

    it('has no overlapping footprints', () => {
      const bad: string[] = [];
      for (let a = 0; a < doc.items.length; a++) {
        for (let b = a + 1; b < doc.items.length; b++) {
          const p = doc.items[a], q = doc.items[b];
          const stacked = p.elevation >= q.elevation + q.size.h || q.elevation >= p.elevation + p.size.h;
          if (!stacked && polysOverlap(footprint(p), footprint(q))) bad.push(`${p.label}/${q.label}`);
        }
      }
      expect(bad).toEqual([]);
    });

    it('passes the layout checks with no errors', () => {
      const errors = findConflicts(asProject(doc)).filter(c => c.severity === 'error');
      expect(errors.map(c => c.message)).toEqual([]);
    });

    it('puts every opening on a wall line', () => {
      for (const o of doc.hall.openings) {
        const onWall = doc.hall.walls.some(w => {
          const ux = w.b.x - w.a.x, uy = w.b.y - w.a.y, L = Math.hypot(ux, uy);
          const off = (p: Vec2) => Math.abs((p.x - w.a.x) * uy - (p.y - w.a.y) * ux) / L;
          const t = (p: Vec2) => ((p.x - w.a.x) * ux + (p.y - w.a.y) * uy) / (L * L);
          return off(o.a) < 1e-6 && off(o.b) < 1e-6 && [t(o.a), t(o.b)].every(v => v > -1e-6 && v < 1 + 1e-6);
        });
        expect(onWall, o.id).toBe(true);
      }
    });

    it('routes every flow without a blocked leg', () => {
      for (const f of doc.flows) for (const s of f.steps) expect(doc.items.some(i => i.id === s.itemId), s.itemId).toBe(true);
      for (const r of routeFlows(asProject(doc))) expect(r.blockedCount, r.flowId).toBe(0);
    });
  });

  it('assembly hall seats 2–3 operators at every jig', () => {
    const doc = templateDoc('assembly');
    const jigs = doc.items.filter(i => i.assetId.startsWith('jig-'));
    expect(jigs.length).toBe(6);
    for (const j of jigs) {
      const ops = doc.items.filter(i => i.assetId === 'person' && i.name.endsWith(j.label)).length;
      expect(ops, j.label).toBeGreaterThanOrEqual(2);
      expect(ops, j.label).toBeLessThanOrEqual(3);
    }
  });
});

describe('sample site', () => {
  const p = sampleSite();
  const buildings = resolvedBuildings(p);

  it('keeps the measured workshop active and live at the top level', () => {
    const ws = sampleWorkshop();
    const active = p.buildings.find(b => b.id === p.activeBuildingId)!;
    expect(active.id).toBe('b_workshop');
    expect(active.rotation).toBe(0);
    expect({ hall: p.hall, zones: p.zones, items: p.items, flows: p.flows, underlay: p.underlay })
      .toEqual({ hall: ws.hall, zones: ws.zones, items: ws.items, flows: ws.flows, underlay: ws.underlay });
    expect(active.doc).toEqual({ hall: ws.hall, zones: ws.zones, items: ws.items, flows: ws.flows, underlay: ws.underlay });
  });

  it('has unique building and element ids', () => {
    expect(unique(p.buildings.map(b => b.id))).toBe(true);
    expect(unique(p.site.elements.map(e => e.id))).toBe(true);
  });

  it('places every building inside the site without overlaps', () => {
    for (const b of buildings) {
      const bb = bounds(buildingFootprint(b));
      expect(bb.x0 >= 0 && bb.y0 >= 0 && bb.x1 <= p.site.width && bb.y1 <= p.site.depth, b.name).toBe(true);
    }
    for (let i = 0; i < buildings.length; i++) {
      for (let j = i + 1; j < buildings.length; j++) {
        expect(polysOverlap(buildingFootprint(buildings[i]), buildingFootprint(buildings[j])), `${buildings[i].name}/${buildings[j].name}`).toBe(false);
      }
    }
  });

  it('keeps roads, walkways and yards off the buildings', () => {
    const fps = buildings.map(buildingFootprint);
    for (const e of p.site.elements) {
      const shapes: Vec2[][] = [];
      if ((e.kind === 'road' || e.kind === 'walkway') && e.path) {
        for (let k = 1; k < e.path.length; k++) shapes.push(band(e.path[k - 1], e.path[k], e.width ?? 2));
      }
      if ((e.kind === 'yard' || e.kind === 'parking' || e.kind === 'lawn') && e.polygon) shapes.push(e.polygon);
      for (const s of shapes) for (const fp of fps) expect(polysOverlap(s, fp), e.id).toBe(false);
    }
  });

  it('resolves every site flow stop to a real opening or element', () => {
    for (const f of p.site.flows) {
      expect(f.stops.length, f.id).toBeGreaterThanOrEqual(2);
      for (const s of f.stops) {
        if (s.buildingId) {
          const b = buildings.find(x => x.id === s.buildingId);
          expect(b, `${f.id} ${s.buildingId}`).toBeDefined();
          expect(b!.doc.hall.openings.some(o => o.id === s.openingId), `${f.id} ${s.openingId}`).toBe(true);
        } else {
          expect(p.site.elements.some(e => e.id === s.elementId), `${f.id} ${s.elementId}`).toBe(true);
        }
      }
    }
  });

  it('routes every vehicle on roads and yards, with one staff crossing', () => {
    const routes = routeSite(p);
    expect(routes.map(r => [r.flowId, r.status])).toEqual(p.site.flows.map(f => [f.id, 'ok']));
    expect(siteStatus(p).routes).toBe('ok');
    const crossings = siteCrossings(routes);
    expect(crossings.length).toBe(1);
    expect(crossings[0].b).toBe('sf_staff');
  });
});
