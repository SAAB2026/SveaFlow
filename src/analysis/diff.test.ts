import { describe, it, expect } from 'vitest';
import { diffDocs } from './diff';
import type { DocCore, Item } from '../core/types';

const item = (id: string, x: number, y: number, rot = 0, w = 1): Item => ({
  id, assetId: 'a', label: id.toUpperCase(), name: id, position: { x, y }, rotation: rot, elevation: 0,
  size: { w, d: 1, h: 1 }, props: {}, provenance: { source: 'user' },
});
const doc = (items: Item[]): DocCore => ({
  hall: { width: 10, depth: 10, height: 5, walls: [], openings: [] }, zones: [], items, flows: [],
});

describe('diffDocs', () => {
  it('detects moved, rotated, added, removed, resized', () => {
    const a = doc([item('m1', 1, 1), item('m2', 3, 3), item('m3', 5, 5), item('m4', 7, 7)]);
    const b = doc([item('m1', 4, 5, 90), item('m2', 3, 3), item('m3', 5, 5, 0, 2), item('m5', 8, 8)]);
    const d = diffDocs(a, b);
    expect(d.moved).toHaveLength(1);
    expect(d.moved[0].dist).toBeCloseTo(5);
    expect(d.moved[0].drot).toBe(90);
    expect(d.resized.map(r => r.id)).toEqual(['m3']);
    expect(d.added.map(i => i.id)).toEqual(['m5']);
    expect(d.removed.map(i => i.id)).toEqual(['m4']);
  });
  it('wraps rotation and reports nothing for identical docs', () => {
    const a = doc([item('m1', 0, 0, 350)]);
    expect(diffDocs(a, doc([item('m1', 0, 0, 10)])).moved[0].drot).toBe(20);
    expect(diffDocs(a, a)).toEqual({ moved: [], added: [], removed: [], resized: [] });
  });
});
