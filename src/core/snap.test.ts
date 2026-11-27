import { describe, expect, it } from 'vitest';
import { asSiteProject } from './site';
import type { Item, Project } from './types';
import { entersZone, firstIssue, moveIssues, nextLabel, placementIssues, snapBox, snapMove, prefixOf } from './snap';
import { rect } from './geometry';

const item = (id: string, x: number, y: number, w: number, d: number, extra: Partial<Item> = {}): Item => ({
  id, assetId: 'a', label: id.toUpperCase(), name: id, position: { x, y }, rotation: 0, elevation: 0,
  size: { w, d, h: 1 }, props: {}, provenance: { source: 'user' }, ...extra,
});

const project = (items: Item[]): Project => asSiteProject({
  schema: 'sveaflow/1', id: 'p', name: 'p',
  hall: { width: 20, depth: 10, height: 5, walls: [], openings: [] },
  zones: [], items, flows: [], library: [], comments: [], proposals: [],
});

const close = (a: number, b: number) => expect(a).toBeCloseTo(b, 6);

describe('snapMove', () => {
  it('snaps the footprint corner to the 5 cm grid when nothing is near', () => {
    const p = project([item('m', 5.0, 5.0, 1, 1)]);
    const r = snapMove(p, ['m'], { x: 0.512, y: -0.237 });
    close(r.delta.x, 0.5);
    close(r.delta.y, -0.25);
    expect(r.guides).toHaveLength(0);
  });

  it('aligns an edge to a neighbour edge within tolerance and returns a guide', () => {
    // b's left edge is at 8.0; moving m's right edge (5.5) by 2.43 lands at 7.93, 7 cm short.
    const p = project([item('m', 5.0, 5.0, 1, 1), item('b', 8.5, 2.0, 1, 1)]);
    const r = snapMove(p, ['m'], { x: 2.43, y: 0.013 });
    close(r.delta.x, 2.5);
    const vertical = r.guides.find(g => Math.abs(g.a.x - g.b.x) < 1e-9);
    expect(vertical).toBeDefined();
    close(vertical!.a.x, 8.0);
    // Guide spans from the target (y 1.5) to the moved box (y 5.5).
    close(Math.min(vertical!.a.y, vertical!.b.y), 1.5);
    close(Math.max(vertical!.a.y, vertical!.b.y), 5.5);
  });

  it('aligns centres', () => {
    const p = project([item('m', 5.0, 5.0, 1, 2), item('b', 9.0, 3.0, 2, 2)]);
    const r = snapMove(p, ['m'], { x: 0.0, y: -1.9 });
    close(r.delta.y, -2.0);
  });

  it('snaps to the hall boundary', () => {
    const p = project([item('m', 5.0, 5.0, 1, 1)]);
    const r = snapMove(p, ['m'], { x: -4.43, y: 0 });
    close(r.delta.x, -4.5);
    expect(r.guides.length).toBeGreaterThan(0);
  });

  it('ignores alignment when disabled and grid when grid is 0', () => {
    const p = project([item('m', 5.0, 5.0, 1, 1), item('b', 8.5, 2.0, 1, 1)]);
    const r = snapMove(p, ['m'], { x: 2.43, y: 0.013 }, { align: false, grid: 0 });
    close(r.delta.x, 2.43);
    close(r.delta.y, 0.013);
  });

  it('moves a multi-selection as one box and never aligns to itself', () => {
    const p = project([item('a', 2, 2, 1, 1), item('b', 4, 2, 1, 1), item('c', 10, 6, 1, 1)]);
    const r = snapMove(p, ['a', 'b'], { x: 4.92, y: 0.03 });
    // Right edge of the pair (4.5 + 4.92 = 9.42) is 8 cm from c's left edge (9.5).
    close(r.delta.x, 5.0);
  });

  it('reports the nearest gap to a neighbour', () => {
    const p = project([item('m', 5.0, 5.0, 1, 1), item('b', 8.0, 5.0, 1, 1)]);
    const r = snapMove(p, ['m'], { x: 0, y: 0 }, { align: false });
    const g = r.gaps.find(x => Math.abs(x.a.y - x.b.y) < 1e-9);
    close(g!.d, 2.0);
  });
});

describe('snapBox', () => {
  it('snaps a free placement box', () => {
    const p = project([]);
    const r = snapBox(p, [], { x0: -0.5, y0: -0.5, x1: 0.5, y1: 0.5 }, { x: 3.02, y: 3.01 }, { align: false });
    close(r.delta.x, 3.0);
    close(r.delta.y, 3.0);
  });
});

describe('moveIssues', () => {
  it('flags overlap with another item', () => {
    const p = project([item('m', 5, 5, 1, 1), item('b', 7, 5, 1, 1)]);
    expect(moveIssues(p, ['m'], { x: 1.5, y: 0 }).overlap).toBe(true);
    expect(moveIssues(p, ['m'], { x: 1.0, y: 0 }).overlap).toBe(false);
  });

  it('ignores items at different heights', () => {
    const p = project([item('m', 5, 5, 1, 1), item('b', 6, 5, 1, 1, { elevation: 2 })]);
    expect(moveIssues(p, ['m'], { x: 1, y: 0 }).overlap).toBe(false);
  });

  it('flags leaving the hall', () => {
    const p = project([item('m', 5, 5, 1, 1)]);
    expect(moveIssues(p, ['m'], { x: -4.6, y: 0 }).outside).toBe(true);
    expect(moveIssues(p, ['m'], { x: -4.5, y: 0 }).outside).toBe(false);
  });
});

describe('placementIssues', () => {
  const withCorridor = (items: Item[]): Project => ({
    ...project(items),
    zones: [{ id: 'c', name: 'Corridor', kind: 'corridor', polygon: rect(0, 4, 20, 6), color: '#fff' }],
  });

  it('blocks footprints that enter a corridor', () => {
    const p = withCorridor([]);
    const r = placementIssues(p, [{ position: { x: 5, y: 3.6 }, rotation: 0, size: { w: 1, d: 1, h: 1 }, elevation: 0 }]);
    expect(r.zone).toBe(true);
    expect(firstIssue(r)).toBe('zone');
    const ok = placementIssues(p, [{ position: { x: 5, y: 3.5 }, rotation: 0, size: { w: 1, d: 1, h: 1 }, elevation: 0 }]);
    expect(ok.zone).toBe(false);
    expect(firstIssue(ok)).toBeNull();
  });

  it('uses the rotated footprint', () => {
    const p = withCorridor([]);
    const placed = { position: { x: 5, y: 3 }, rotation: 0, size: { w: 1, d: 1.6, h: 1 }, elevation: 0 };
    expect(placementIssues(p, [placed]).zone).toBe(false);
    expect(placementIssues(p, [{ ...placed, size: { w: 2.4, d: 1, h: 1 }, rotation: 90 }]).zone).toBe(true);
  });

  it('reports moves into the corridor and ranks outside first', () => {
    const p = withCorridor([item('m', 5, 2, 1, 1)]);
    expect(moveIssues(p, ['m'], { x: 0, y: 2 }).zone).toBe(true);
    expect(firstIssue({ overlap: true, outside: true, zone: true })).toBe('outside');
  });

  it('handles concave zones', () => {
    const L = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 1 }, { x: 1, y: 1 }, { x: 1, y: 4 }, { x: 0, y: 4 }];
    expect(entersZone(rect(2, 2, 3, 3), L)).toBe(false);
    expect(entersZone(rect(0.5, 2, 1.5, 3), L)).toBe(true);
    expect(entersZone(rect(2, 0.5, 3, 1.5), L)).toBe(true);
  });
});

describe('labels', () => {
  it('gives the next free number for a prefix', () => {
    expect(nextLabel([{ label: 'M1' }, { label: 'M11' }, { label: 'MIG' }, { label: 'A5' }], 'M')).toBe('M12');
    expect(nextLabel([{ label: 'M1' }], 'A')).toBe('A1');
    expect(prefixOf('M10')).toBe('M');
  });
});
