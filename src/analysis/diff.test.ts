import { describe, it, expect } from 'vitest';
import { diffDocs, diffSites, sitesDiffer } from './diff';
import type { Building, DocCore, Item, Site, SiteElement } from '../core/types';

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

const bld = (id: string, x: number, y: number, items: Item[] = [], rotation = 0): Building => ({
  id, name: `Hall ${id}`, kind: 'workshop', origin: { x, y }, rotation, color: '#0b5fff', doc: doc(items),
});
const road = (id: string, x: number): SiteElement => ({ id, kind: 'road', path: [{ x, y: 0 }, { x, y: 50 }], width: 6 });
const site = (elements: SiteElement[]): Site => ({ width: 100, depth: 100, elements, flows: [] });

describe('diffSites', () => {
  it('detects moved, rotated, added, removed and edited buildings', () => {
    const a = { site: site([]), buildings: [bld('a', 0, 0), bld('b', 20, 0), bld('c', 40, 0, [item('m1', 1, 1)]), bld('d', 60, 0)] };
    const b = { site: site([]), buildings: [bld('a', 3, 4), bld('b', 20, 0, [], 90), bld('c', 40, 0, [item('m1', 2, 1)]), bld('e', 80, 0)] };
    const d = diffSites(a, b);
    expect(d.moved.map(m => m.id)).toEqual(['a', 'b']);
    expect(d.moved[0].dist).toBeCloseTo(5);
    expect(d.moved[1].drot).toBe(90);
    expect(d.added.map(x => x.id)).toEqual(['e']);
    expect(d.removed.map(x => x.id)).toEqual(['d']);
    expect(d.edited.map(x => x.id)).toEqual(['c']);
    expect(d.edited[0].doc.moved[0].id).toBe('m1');
    expect(sitesDiffer(d)).toBe(true);
  });
  it('detects element changes and reports nothing for identical sites', () => {
    const a = { site: site([road('r1', 10), road('r2', 20)]), buildings: [bld('a', 0, 0)] };
    const b = { site: site([road('r1', 12), road('r3', 30)]), buildings: [bld('a', 0, 0)] };
    const d = diffSites(a, b);
    expect(d.elements.changed.map(e => e.id)).toEqual(['r1']);
    expect(d.elements.added.map(e => e.id)).toEqual(['r3']);
    expect(d.elements.removed.map(e => e.id)).toEqual(['r2']);
    expect(d.moved).toEqual([]);
    const same = diffSites(a, structuredClone(a));
    expect(sitesDiffer(same)).toBe(false);
  });
  it('counts a resized hall as an edit', () => {
    const big = bld('a', 0, 0);
    big.doc = { ...big.doc, hall: { ...big.doc.hall, width: 20 } };
    const d = diffSites({ site: site([]), buildings: [bld('a', 0, 0)] }, { site: site([]), buildings: [big] });
    expect(d.edited.map(x => x.id)).toEqual(['a']);
  });
});
