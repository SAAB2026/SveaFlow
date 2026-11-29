import { describe, expect, it } from 'vitest';
import type { Item, Project } from '../core/types';
import { sampleWorkshop } from '../data/sampleWorkshop';
import { findConflicts } from './checks';
import { allStatuses, clearanceSides, corridorStretches, hallStatus, itemStatus, REASON_LABEL, SIZE_HINT, sizeClass } from './status';

const byLabel = (p: Project, label: string) => p.items.find(i => i.label === label)!;
const move = (p: Project, label: string, patch: Partial<Item>): Project => ({
  ...p,
  items: p.items.map(i => (i.label === label ? { ...i, ...patch } : i)),
});

describe('sample statuses', () => {
  const p = sampleWorkshop();
  const st = allStatuses(p);
  const notOk = [...st].filter(([, s]) => s.status !== 'ok').map(([id]) => id).sort();

  it('marks two racks tight on access and the press brake tight at the tool store door; the rest is ok', () => {
    expect(notOk).toEqual(['it_h1', 'it_h2', 'it_m8']);
    expect(st.get('it_h1')).toEqual({ status: 'tight', reasons: ['access'] });
    expect(st.get('it_h2')).toEqual({ status: 'tight', reasons: ['access'] });
    expect(st.get('it_h3')).toEqual({ status: 'ok', reasons: [] });
    expect(st.get('it_m8')).toEqual({ status: 'tight', reasons: ['door'] });
    expect(st.size).toBe(p.items.length);
  });

  it('summarises the hall', () => {
    const h = hallStatus(p);
    expect(h.status).toBe('tight');
    expect(h.counts).toEqual({ ok: p.items.length - 3, tight: 3, blocked: 0 });
    expect(h.total).toBe(p.items.length);
  });

  it('reuses precomputed conflicts', () => {
    expect(allStatuses(p, findConflicts(p))).toEqual(st);
  });

  it('shows a free corridor and colours access sides', () => {
    expect(corridorStretches(p)).toEqual([]);
    const h1 = clearanceSides(p, byLabel(p, 'H1'));
    expect(h1.map(s => s.status)).toEqual(['tight']);
    expect(clearanceSides(p, byLabel(p, 'H3')).map(s => s.status)).toEqual(['ok']);
    expect(clearanceSides(p, byLabel(p, 'P1'))).toEqual([]);
  });
});

describe('edits', () => {
  it('moving an item into the corridor blocks it with reason corridor', () => {
    const base = sampleWorkshop();
    const p = move(base, 'M4', { position: { x: byLabel(base, 'M4').position.x, y: 5.6 } });
    const s = itemStatus(p, 'it_m4');
    expect(s.status).toBe('blocked');
    expect(s.reasons).toContain('corridor');
    expect(hallStatus(p).status).toBe('blocked');
    const stretch = corridorStretches(p);
    expect(stretch).toHaveLength(1);
    expect(stretch[0].status).toBe('blocked');
    expect(stretch[0].zoneId).toBe('z_corridor');
  });

  it('overlap blocks both items', () => {
    const base = sampleWorkshop();
    const p = move(base, 'A1', { position: { x: 2.9, y: byLabel(base, 'A1').position.y } });
    const st = allStatuses(p);
    expect(st.get('it_a1')?.status).toBe('blocked');
    expect(st.get('it_v2')?.reasons).toContain('overlap');
  });

  it('something flush against a machine front blocks that access side', () => {
    const base = sampleWorkshop();
    const p = move(base, 'V1', { position: { x: 1.8, y: 2.9 } }); // touching M1's front edge
    expect(itemStatus(p, 'it_m1')).toEqual({ status: 'tight', reasons: ['access'] });
    const sides = clearanceSides(p, byLabel(p, 'M1'));
    expect(sides[0].status).toBe('blocked');
  });
});

describe('labels and size classes', () => {
  it('uses one word per reason', () => {
    for (const l of Object.values(REASON_LABEL)) expect(l).toMatch(/^[A-Z][a-z]+$/);
  });

  it('sorts footprints into S, M, L and XL', () => {
    expect(sizeClass({ w: 0.8, d: 0.6 })).toBe('S');
    expect(sizeClass({ w: 1, d: 1 })).toBe('M');
    expect(sizeClass({ w: 2.6, d: 1.8, h: 2 })).toBe('L');
    expect(sizeClass({ w: 4, d: 3 })).toBe('XL');
    expect(sizeClass(byLabel(sampleWorkshop(), 'M1'))).toBe('L');
  });

  it('explains every size class in its tooltip', () => {
    for (const c of ['S', 'M', 'L', 'XL'] as const) expect(SIZE_HINT[c]).toMatch(/^Size: footprint .*m²/);
  });
});

describe('decks', () => {
  const base = sampleWorkshop();
  const mill = (id: string, x: number, y: number, elevation: number): Item => ({
    id, assetId: 'cnc-mill', label: id, name: 'CNC mill', position: { x, y }, rotation: 0, elevation,
    size: { w: 2.6, d: 1.8, h: 2.2 }, props: {}, provenance: { source: 'catalog' },
  });
  const garage = (items: Item[]): Project => ({
    ...base, hall: { ...base.hall, width: 30, depth: 20, height: 9, levels: 3, levelHeight: 3, walls: [], openings: [] }, zones: [], items,
  });

  it('keeps access sides free of equipment on other decks', () => {
    const a = mill('a', 5, 5, 3);
    expect(clearanceSides(garage([a, mill('b', 5, 6.5, 0)]), a).map(s => s.status)).toEqual(['ok', 'ok', 'ok', 'ok']);
    expect(clearanceSides(garage([a, mill('b', 5, 6.5, 3)]), a)[0].status).toBe('blocked');
    expect(allStatuses(garage([a, mill('b', 5, 5, 0), mill('c', 5, 5, 6)])).get('a')).toEqual({ status: 'ok', reasons: [] });
  });
});
