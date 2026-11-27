import { describe, it, expect } from 'vitest';
import { bounds, polysOverlap } from '../../core/geometry';
import { buildingFootprint, enterBuilding, resolvedBuildings } from '../../core/site';
import { findConflicts } from '../../analysis/checks';
import { routeSite, siteStatus } from '../../analysis/siteRoute';
import { PRESETS, getPreset } from './index';

const E = 1e-6;

describe('presets', () => {
  it('have unique ids and a story chain that resolves', () => {
    expect(new Set(PRESETS.map(p => p.id)).size).toBe(PRESETS.length);
    for (const p of PRESETS) {
      expect(p.story.length).toBeGreaterThan(0);
      if (p.next) expect(getPreset(p.next), `${p.id} → ${p.next}`).toBeTruthy();
    }
  });

  for (const preset of PRESETS) {
    describe(preset.name, () => {
      const p = preset.build();

      it('builds a fresh project with a location', () => {
        expect(p.schema).toBe('sveaflow/1');
        expect(p.buildings.length).toBeGreaterThan(0);
        expect(p.buildings.some(b => b.id === p.activeBuildingId)).toBe(true);
        expect(p.site.location?.lat).toBeCloseTo(preset.location.lat, 5);
        expect(p.site.location?.lon).toBeCloseTo(preset.location.lon, 5);
        expect(preset.build()).not.toBe(p);
        expect(new Set(p.buildings.map(b => b.id)).size).toBe(p.buildings.length);
        expect(new Set(p.site.elements.map(e => e.id)).size).toBe(p.site.elements.length);
      });

      it('keeps buildings inside the site and apart', () => {
        const fps = resolvedBuildings(p).map(b => ({ id: b.id, fp: buildingFootprint(b) }));
        for (const { id, fp } of fps) {
          const bb = bounds(fp);
          expect(bb.x0, id).toBeGreaterThanOrEqual(-E);
          expect(bb.y0, id).toBeGreaterThanOrEqual(-E);
          expect(bb.x1, id).toBeLessThanOrEqual(p.site.width + E);
          expect(bb.y1, id).toBeLessThanOrEqual(p.site.depth + E);
        }
        for (let i = 0; i < fps.length; i++)
          for (let j = i + 1; j < fps.length; j++)
            expect(polysOverlap(fps[i].fp, fps[j].fp), `${fps[i].id} / ${fps[j].id}`).toBe(false);
      });

      it('resolves every site flow stop', () => {
        const buildings = resolvedBuildings(p);
        for (const f of p.site.flows) {
          expect(f.stops.length, f.id).toBeGreaterThanOrEqual(2);
          for (const s of f.stops) {
            if (s.buildingId) {
              const b = buildings.find(x => x.id === s.buildingId);
              expect(b, `${f.id}: ${s.buildingId}`).toBeTruthy();
              if (s.openingId) expect(b!.doc.hall.openings.some(o => o.id === s.openingId), `${f.id}: ${s.openingId}`).toBe(true);
            } else if (s.elementId) {
              expect(p.site.elements.some(e => e.id === s.elementId), `${f.id}: ${s.elementId}`).toBe(true);
            } else {
              expect(s.point, f.id).toBeTruthy();
              expect(s.point!.x).toBeGreaterThan(0);
              expect(s.point!.y).toBeGreaterThan(0);
              expect(s.point!.x).toBeLessThan(p.site.width);
              expect(s.point!.y).toBeLessThan(p.site.depth);
            }
          }
        }
      });

      it('has no overlaps, items outside or blocked corridors in any building', () => {
        for (const b of p.buildings) {
          const inside = enterBuilding(p, b.id);
          const errors = findConflicts(inside).filter(c => c.severity === 'error');
          expect(errors.map(c => `${b.id}: ${c.message} ${c.ids.join(', ')}`)).toEqual([]);
          const ids = inside.items.map(it => it.id);
          expect(new Set(ids).size, b.id).toBe(ids.length);
          for (const fl of inside.flows) for (const st of fl.steps) expect(ids, `${b.id}: ${fl.id}`).toContain(st.itemId);
        }
      });

      it('routes every site flow on roads, yards and walkways', () => {
        const routes = routeSite(p);
        expect(routes.map(r => `${r.flowId}: ${r.status}`)).toEqual(routes.map(r => `${r.flowId}: ok`));
        expect(siteStatus(p).routes).toBe('ok');
      });
    });
  }
});
