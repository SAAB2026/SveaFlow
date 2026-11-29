import { describe, expect, it } from 'vitest';
import type { Item, Project } from '../core/types';
import { rect } from '../core/geometry';
import { sampleWorkshop } from '../data/sampleWorkshop';
import { clearanceZone, corridorWidth, defaultClearance, findConflicts, nearestGaps } from './checks';
import { layoutMetrics } from './metrics';

const corridorOf = (p: Project) => p.zones.find(z => z.kind === 'corridor')!;
const item = (p: Project, label: string) => p.items.find(i => i.label === label)!;
const move = (p: Project, label: string, patch: Partial<Item>): Project => ({
  ...p,
  items: p.items.map(i => (i.label === label ? { ...i, ...patch } : i)),
});

describe('sample workshop', () => {
  const p = sampleWorkshop();

  it('has a 22 × 13 m hall of 286 m²', () => {
    expect(p.hall.width).toBe(22);
    expect(p.hall.depth).toBe(13);
    const mt = layoutMetrics(p);
    expect(mt.hallArea).toBeCloseTo(286, 6);
    expect(mt.itemCount).toBe(p.items.length);
    expect(mt.freeArea).toBeCloseTo(mt.hallArea - mt.footprintArea, 6);
  });

  it('keeps the main corridor at its full 1.9 m', () => {
    const w = corridorWidth(p, corridorOf(p));
    expect(w.min).toBeCloseTo(1.9, 2);
    expect(w.required).toBe(1.9);
    expect(w.ok).toBe(true);
    const mt = layoutMetrics(p);
    expect(mt.corridorMin).toBeCloseTo(1.9, 2);
    expect(mt.corridorOk).toBe(true);
  });

  it('has no errors, only access warnings', () => {
    const cs = findConflicts(p);
    expect(cs.filter(c => c.kind === 'overlap')).toHaveLength(0);
    expect(cs.filter(c => c.severity === 'error')).toHaveLength(0);
    expect(layoutMetrics(p, cs).errors).toBe(0);
  });

  it('measures gaps around the pillar drill', () => {
    const g = Object.fromEntries(nearestGaps(p, 'it_m3').map(x => [x.dir, x]));
    expect(g.w.distance).toBeCloseTo(0.825, 3);
    expect(g.w.toLabel).toBe('M2');
    expect(g.s.distance).toBeCloseTo(0.925, 3);
    expect(g.s.toLabel).toBe('M4');
    expect(g.n.distance).toBeCloseTo(0.8, 3);
    expect(g.n.toLabel).toBe('Wall');
  });

  it('runs fast', () => {
    findConflicts(p);
    const t = performance.now();
    for (let k = 0; k < 20; k++) layoutMetrics(p);
    expect((performance.now() - t) / 20).toBeLessThan(5);
  });
});

describe('edits', () => {
  it('moving M4 into the corridor narrows it and is an error', () => {
    const base = sampleWorkshop();
    const p = move(base, 'M4', { position: { x: item(base, 'M4').position.x, y: 5.6 } });
    const w = corridorWidth(p, corridorOf(p));
    expect(w.min).toBeLessThan(corridorWidth(base, corridorOf(base)).min);
    expect(w.min).toBeCloseTo(1.1, 2);
    expect(w.ok).toBe(false);
    const c = findConflicts(p).find(x => x.kind === 'corridor');
    expect(c?.ids).toEqual(['it_m4']);
    expect(c?.severity).toBe('error');
    expect(c?.message).toBe('Corridor blocked');
    expect(layoutMetrics(p).corridorOk).toBe(false);
  });

  it('overlapping two items reports the shared area', () => {
    const base = sampleWorkshop();
    const p = move(base, 'A1', { position: { x: 2.9, y: item(base, 'A1').position.y } });
    const c = findConflicts(p).find(x => x.kind === 'overlap');
    expect(c).toBeDefined();
    expect(new Set(c!.ids)).toEqual(new Set(['it_v2', 'it_a1']));
    expect(c!.message).toBe('Overlap');
  });

  it('flags items pushed outside the hall', () => {
    const base = sampleWorkshop();
    const p = move(base, 'M1', { position: { x: 1.0, y: 1.7 } });
    expect(findConflicts(p).some(c => c.kind === 'outside' && c.ids[0] === 'it_m1')).toBe(true);
  });

  it('warns when something blocks a machine front', () => {
    const base = sampleWorkshop();
    const p = move(base, 'V1', { position: { x: 1.8, y: 3.0 } }); // 0.1 m in front of M1
    const c = findConflicts(p).find(x => x.kind === 'clearance' && x.ids[0] === 'it_m1');
    expect(c?.severity).toBe('warn');
    expect(c?.message).toBe('Access tight');
  });

  it('stacked items do not overlap', () => {
    const base = sampleWorkshop();
    const p1 = item(base, 'P1');
    const top: Item = { ...p1, id: 'it_box', label: 'B1', assetId: 'crate', elevation: p1.size.h };
    const p = { ...base, items: [...base.items, top] };
    expect(findConflicts(p).some(c => c.kind === 'overlap')).toBe(false);
  });
});

describe('stacking', () => {
  const base = sampleWorkshop();
  const bench = item(base, 'A2');
  const add = (extra: Partial<Item>): Project => ({
    ...base,
    items: [...base.items, { ...bench, id: 'it_x', label: 'X1', assetId: 'x', name: 'X', props: {}, ...extra }],
  });
  const involving = (p: Project, kind: string) => findConflicts(p).filter(c => c.kind === kind && c.ids.includes('it_x'));

  it('a vise on a bench top neither overlaps nor crowds the bench', () => {
    const p = add({ assetId: 'cad-bench-vise', name: 'Bench vise', elevation: bench.size.h - 0.005, size: { w: 0.104, d: 0.188, h: 0.059 } });
    expect(involving(p, 'overlap')).toHaveLength(0);
    expect(involving(p, 'clearance').filter(c => c.ids.includes(bench.id))).toHaveLength(0);
  });

  it('two floor items that overlap conflict', () => {
    const p = add({ position: { x: bench.position.x + 0.5, y: bench.position.y }, size: { w: 0.8, d: 0.6, h: 0.3 } });
    expect(involving(p, 'overlap').map(c => c.ids)).toEqual([[bench.id, 'it_x']]);
  });

  it('a tall item standing in a bench conflicts, on the floor or part way up', () => {
    const tall = { assetId: 'cabinet', name: 'Tool cabinet', size: { w: 0.8, d: 0.6, h: 1.9 } };
    expect(involving(add(tall), 'overlap')).toHaveLength(1);
    expect(involving(add({ ...tall, elevation: 0.5 }), 'overlap')).toHaveLength(1);
  });
});

describe('clearance', () => {
  it('uses category defaults and grows the zone toward the front', () => {
    const p = sampleWorkshop();
    expect(defaultClearance(item(p, 'M1')).front).toBe(1.0);
    expect(defaultClearance(item(p, 'A1')).front).toBe(0.8);
    expect(defaultClearance(item(p, 'V1')).front).toBe(0.6);
    expect(defaultClearance(item(p, 'H1')).front).toBe(1.0);
    expect(defaultClearance(item(p, 'P1'))).toEqual({ front: 0, back: 0, left: 0, right: 0 });
    // A2 is rotated 180°, so its front faces north toward the corridor.
    const ys = clearanceZone(item(p, 'A2')).map(v => v.y);
    expect(Math.min(...ys)).toBeCloseTo(8.05 - 0.8, 6);
    expect(Math.max(...ys)).toBeCloseTo(8.9, 6);
  });

  it('gives parked vehicles no access zone, like forklifts and AGVs', () => {
    const m1 = item(sampleWorkshop(), 'M1');
    const none = { front: 0, back: 0, left: 0, right: 0 };
    for (const [assetId, name] of [['car', 'Car'], ['van', 'Van'], ['forklift', 'Forklift'], ['tool-cart', 'Tool cart']]) {
      expect(defaultClearance({ ...m1, assetId, name })).toEqual(none);
    }
    expect(defaultClearance({ ...m1, assetId: 'cardboard-bin', name: 'Cardboard bin' }).front).toBe(0.5);
  });

  it('prefers the library asset clearance', () => {
    const p = sampleWorkshop();
    const c = { front: 2, back: 0, left: 0, right: 0 };
    const lib = [{ id: 'cnc-mill', name: 'CNC mill', category: 'machine' as const, size: { w: 1, d: 1, h: 1 }, resizable: false, color: '#000', model: { kind: 'procedural' as const, shape: 'box' }, clearance: c, provenance: { source: 'cad' as const } }];
    expect(defaultClearance(item(p, 'M1'), lib)).toEqual(c);
  });
});

describe('decks', () => {
  // A three-deck building, 3 m from deck to deck. Mills are 2.6 x 1.8 m and need 1 m clear in front (+y), 0.5 m behind.
  const base = sampleWorkshop();
  const mill = (id: string, x: number, y: number, elevation = 0, extra: Partial<Item> = {}): Item => ({
    id, assetId: 'cnc-mill', label: id, name: 'CNC mill', position: { x, y }, rotation: 0, elevation,
    size: { w: 2.6, d: 1.8, h: 2.2 }, props: {}, provenance: { source: 'catalog' }, ...extra,
  });
  const garage = (items: Item[], zones: Project['zones'] = []): Project => ({
    ...base, hall: { ...base.hall, width: 30, depth: 20, height: 9, levels: 3, levelHeight: 3, walls: [], openings: [] }, zones, items,
  });
  const kinds = (p: Project) => findConflicts(p).map(c => `${c.kind}:${c.ids.join(',')}`);

  it('never lets items on different decks conflict', () => {
    // a and b stand over each other on decks 2 and 1; c stands in front of both on the ground deck.
    expect(kinds(garage([mill('a', 5, 5, 6), mill('b', 5.5, 5.2, 3), mill('c', 5, 7)]))).toEqual([]);
  });

  it('still reports overlaps and blocked access within a deck', () => {
    const p = garage([mill('a', 5, 5, 3), mill('b', 6, 5, 3), mill('c', 12, 5, 6), mill('d', 12, 7.5, 6)]);
    expect(kinds(p)).toEqual(['overlap:a,b', 'clearance:c,d']);
  });

  it('overlaps only where vertical ranges meet, counted from the deck floor', () => {
    const small = { size: { w: 1, d: 1, h: 0.4 } };
    // Hung 2.5 m above deck 1, over a mill on that deck: their heights do not meet, and it leaves the mill's access free.
    expect(kinds(garage([mill('a', 5, 5, 3), mill('b', 5.5, 5, 5.5, small)]))).toEqual([]);
    // Standing on the same deck floor, the same footprints clash.
    expect(kinds(garage([mill('a', 5, 5, 3), mill('b', 5.5, 5, 3, small)]))).toEqual(['overlap:a,b']);
  });

  it('holds plan zones on every deck and measures corridor width per deck', () => {
    const corridor = { id: 'z', name: 'Aisle', kind: 'corridor' as const, color: '#000', minClearWidth: 1.9, polygon: rect(0, 10, 20, 13) };
    // At the same spot a mill reaches 0.8 m into the aisle from the north on deck 0, another from the south on deck 1.
    const p = garage([mill('a', 5, 9.9), mill('b', 5, 13.1, 3)], [corridor]);
    const w = corridorWidth(p, corridor);
    expect(w.min).toBeCloseTo(2.2, 6);
    expect(w.ok).toBe(true);
    expect(findConflicts(p).filter(c => c.kind === 'corridor').map(c => `${c.ids[0]}:${c.message}`)).toEqual(['a:In corridor', 'b:In corridor']);
    // On one deck the two leave 1.4 m.
    const narrowed = corridorWidth(garage([mill('a', 5, 9.9, 3), mill('b', 5, 13.1, 3)], [corridor]), corridor);
    expect(narrowed.min).toBeCloseTo(1.4, 6);
    expect(narrowed.ok).toBe(false);
  });

  it('measures live gaps only to items on the same deck', () => {
    const p = garage([mill('a', 5, 5), mill('b', 9, 5, 3), mill('c', 12, 5)]);
    expect(nearestGaps(p, 'a').find(g => g.dir === 'e')).toMatchObject({ toLabel: 'c', distance: expect.closeTo(4.4, 6) });
  });
});
