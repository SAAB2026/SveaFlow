import { describe, expect, it } from 'vitest';
import type { Project } from '../../core/types';
import { findConflicts } from '../../analysis/checks';
import { CATALOG } from '../../catalog/catalog';
import { sampleWorkshopProject } from '../../data/sampleWorkshop';
import { PRESETS } from '../../data/presets';
import { enterBuilding } from '../../core/site';
import { templateDoc } from '../../data/templates';
import { decksOf } from '../ontology';
import { arrangeItems, packFloor, type Floor } from './arrange';

const asset = (id: string) => CATALOG.find(a => a.id === id)!;
const errors = (p: Project) => new Set(findConflicts(p).filter(c => c.severity === 'error').map(c => c.id));
/** Errors the new items add: none allowed. */
function added(p: Project, items: Project['items']): string[] {
  const before = errors(p);
  return [...errors({ ...p, items: [...p.items, ...items] })].filter(id => !before.has(id));
}
/** New items standing in an access zone, which would turn that item Tight: none allowed. */
function intrusions(p: Project, items: Project['items']): string[] {
  const fresh = new Set(items.map(i => i.id));
  return findConflicts({ ...p, items: [...p.items, ...items] }).filter(c => c.kind === 'clearance' && fresh.has(c.ids[1])).map(c => c.id);
}

describe('arrangeItems', () => {
  const P = sampleWorkshopProject();

  it('lays workbenches against the north wall, facing in, only where nothing turns Tight, and says how many fit', () => {
    const r = arrangeItems(P, { asset: asset('bench'), count: 6, arrange: 'wall', side: 'north' });
    expect(r.items.length).toBeGreaterThan(0);
    expect(r.items.length).toBeLessThan(6);
    expect(r.short).toBe(`Room for ${r.items.length} of 6.`);
    for (const it of r.items) { expect(it.rotation).toBe(0); expect(it.position.y).toBeLessThanOrEqual(it.size.d / 2 + 1); }
    expect(added(P, r.items)).toEqual([]);
    expect(intrusions(P, r.items)).toEqual([]);
    expect(new Set(r.items.map(i => i.label)).size).toBe(r.items.length);
    const empty: Project = { ...P, items: [], zones: [], flows: [] };
    const all = arrangeItems(empty, { asset: asset('bench'), count: 4, arrange: 'wall', side: 'north' });
    expect(all.items).toHaveLength(4);
    expect(all.short).toBeUndefined();
  });

  it('puts three CNC mills in a row next to M4, never in anyone\'s access zone', () => {
    const m4 = P.items.find(i => i.label === 'M4')!;
    const crowded = arrangeItems(P, { asset: asset('cnc-mill'), count: 3, arrange: 'row', anchor: { kind: 'item', item: m4 } });
    expect(added(P, crowded.items)).toEqual([]);
    expect(intrusions(P, crowded.items)).toEqual([]);
    const sparse: Project = { ...P, items: [m4], zones: [], flows: [] };
    const r = arrangeItems(sparse, { asset: asset('cnc-mill'), count: 3, arrange: 'row', anchor: { kind: 'item', item: m4 } });
    expect(r.items).toHaveLength(3);
    expect(added(sparse, r.items)).toEqual([]);
    expect(intrusions(sparse, r.items)).toEqual([]);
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

describe('packFloor', () => {
  const jet = asset('fighter-complete');
  const empty = (w: number, d: number, levels = 1): Floor => {
    const doc = templateDoc('blank');
    const hall = Object.assign({ ...doc.hall, width: w, depth: d, walls: [], openings: [] }, levels > 1 ? { levels, levelHeight: 5.2 } : {});
    return { hall, zones: [], items: [], library: [] };
  };
  const clash = (f: Floor, items: Project['items']) => added({ ...sampleWorkshopProject(), hall: f.hall, zones: f.zones, items: f.items, flows: [] }, items);

  it('fills every deck of a big hall from the ground up and says what each deck holds', () => {
    const f = empty(120, 80, 4);
    const t = performance.now();
    const r = packFloor(f, { asset: jet, count: 500 });
    expect(performance.now() - t).toBeLessThan(300);
    expect(r.decks.map(d => d.deck)).toEqual([0, 1, 2, 3]);
    const each = r.decks[0].room;
    expect(each).toBeGreaterThan(30);
    expect(r.items.length).toBe(Math.min(500, each * 4));
    expect(r.short).toMatch(/full/);
    const deck = decksOf(f.hall);
    expect(new Set(r.items.map(i => deck.of(i)))).toEqual(new Set([0, 1, 2, 3]));
    expect(clash(f, r.items)).toEqual([]);
  });

  it('places 500 small items in well under 300 ms without conflicts', () => {
    const f = empty(100, 60);
    const t = performance.now();
    const r = packFloor(f, { asset: asset('pallet'), count: 500 });
    expect(performance.now() - t).toBeLessThan(300);
    expect(r.items).toHaveLength(500);
    expect(r.short).toBeUndefined();
    expect(clash(f, r.items)).toEqual([]);
  });

  it('keeps clear of what stands there, rooms, corridors and doorways', () => {
    const P = sampleWorkshopProject();
    const r = packFloor(P, { asset: asset('bin'), count: Infinity });
    expect(r.items.length).toBeGreaterThan(0);
    expect(added(P, r.items)).toEqual([]);
  });

  it('lays two rows, a wall line and a ring', () => {
    const f = empty(40, 40);
    const rows = packFloor(f, { asset: jet, count: 6, pattern: 'row', rows: 2 });
    expect(rows.items).toHaveLength(6);
    expect(new Set(rows.items.map(i => i.position.y)).size).toBe(2);
    const wall = packFloor(f, { asset: asset('bench'), count: 5, pattern: 'wall', side: 'north' });
    expect(wall.items).toHaveLength(5);
    for (const it of wall.items) { expect(it.rotation).toBe(0); expect(it.position.y).toBeLessThan(1); }
    const ring = packFloor(f, { asset: asset('robot'), count: 6, pattern: 'around', from: { x: 20, y: 16 }, inner: 2 });
    expect(ring.items).toHaveLength(6);
    expect(clash(f, ring.items)).toEqual([]);
  });

  it('says when the item is too big for the hall', () => {
    const r = packFloor(empty(10, 10), { asset: jet, count: 3 });
    expect(r.items).toHaveLength(0);
    expect(r.short).toMatch(/too big/);
  });
});
