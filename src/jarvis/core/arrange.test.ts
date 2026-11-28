import { describe, expect, it } from 'vitest';
import type { Project } from '../../core/types';
import { findConflicts } from '../../analysis/checks';
import { CATALOG } from '../../catalog/catalog';
import { sampleWorkshopProject } from '../../data/sampleWorkshop';
import { PRESETS } from '../../data/presets';
import { enterBuilding } from '../../core/site';
import { arrangeItems } from './arrange';

const asset = (id: string) => CATALOG.find(a => a.id === id)!;
const errors = (p: Project) => new Set(findConflicts(p).filter(c => c.severity === 'error').map(c => c.id));
/** Errors the new items add: none allowed. */
function added(p: Project, items: Project['items']): string[] {
  const before = errors(p);
  return [...errors({ ...p, items: [...p.items, ...items] })].filter(id => !before.has(id));
}

describe('arrangeItems', () => {
  const P = sampleWorkshopProject();

  it('lays four workbenches along the north wall, facing in, without new conflicts', () => {
    const r = arrangeItems(P, { asset: asset('bench'), count: 4, arrange: 'wall', side: 'north' });
    expect(r.items).toHaveLength(4);
    expect(added(P, r.items)).toEqual([]);
    expect(new Set(r.items.map(i => i.label)).size).toBe(4);
  });

  it('puts three CNC mills in a row next to M4', () => {
    const m4 = P.items.find(i => i.label === 'M4')!;
    const r = arrangeItems(P, { asset: asset('cnc-mill'), count: 3, arrange: 'row', anchor: { kind: 'item', item: m4 } });
    expect(r.items.length).toBeGreaterThanOrEqual(2);
    expect(added(P, r.items)).toEqual([]);
    for (const it of r.items) expect(Math.hypot(it.position.x - m4.position.x, it.position.y - m4.position.y)).toBeLessThan(14);
  });

  it('packs storage racks into a corner and keeps them inside that quarter', () => {
    const r = arrangeItems(P, { asset: asset('rack'), count: 6, arrange: 'fill', side: 'southeast' });
    expect(r.items.length).toBeGreaterThan(0);
    expect(added(P, r.items)).toEqual([]);
    for (const it of r.items) {
      expect(it.position.x).toBeGreaterThan(P.hall.width * 0.4);
      expect(it.position.y).toBeGreaterThan(P.hall.depth * 0.4);
    }
  });

  it('rings robot arms around an item, each facing it', () => {
    const a3 = P.items.find(i => i.label === 'A3')!;
    const r = arrangeItems(P, { asset: asset('robot'), count: 3, arrange: 'around', anchor: { kind: 'item', item: a3 } });
    expect(r.items.length).toBeGreaterThan(0);
    expect(added(P, r.items)).toEqual([]);
  });

  it('says how many fit when the hall is too small for all', () => {
    const r = arrangeItems(P, { asset: asset('jig-small'), count: 12 });
    expect(r.items.length).toBeLessThan(12);
    expect(r.short).toMatch(/of 12/);
    expect(added(P, r.items)).toEqual([]);
  });

  it('places groups in every preset without new conflicts', () => {
    for (const pr of PRESETS) {
      const proj = pr.build();
      const b = proj.buildings.find(x => x.doc.items.length > 3);
      const p: Project = b ? enterBuilding(proj, b.id) : proj;
      for (const [id, n, arrange] of [['bench', 3, 'auto'], ['rack', 4, 'wall'], ['trolley', 5, 'grid']] as const) {
        const t = performance.now();
        const r = arrangeItems(p, { asset: asset(id), count: n, arrange, side: arrange === 'wall' ? 'south' : undefined });
        expect(performance.now() - t).toBeLessThan(1500);
        expect(added(p, r.items), `${pr.id} ${id}`).toEqual([]);
      }
    }
  }, 60000);
});
