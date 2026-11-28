import { describe, expect, it } from 'vitest';
import { asSiteProject } from './site';
import type { Building, Item, Project } from './types';
import {
  buildingCentre, canSupport, entersZone, firstIssue, kerbs, moveIssues, nextLabel, placementIssues, quarterTurn, ridersOf, shareHeight,
  snapBox, snapBuilding, snapBuildingAt, snapMove, snapSiteBox, stackMove, surfaceUnder, prefixOf,
} from './snap';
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

describe('stacking', () => {
  const bench = item('bench', 5, 5, 2, 0.8, { assetId: 'bench', name: 'Workbench', size: { w: 2, d: 0.8, h: 0.9 } });
  const mill = item('mill', 10, 5, 2.6, 1.8, { assetId: 'cnc-mill', name: 'CNC mill', size: { w: 2.6, d: 1.8, h: 2.2 } });
  const vise = { size: { w: 0.104, d: 0.188, h: 0.059 } };
  const box = { size: { w: 0.6, d: 0.4, h: 0.5 } };

  it('treats an item resting on another top as apart, but not one sunk into it', () => {
    const lo = { elevation: 0, size: { w: 1, d: 1, h: 0.9 } };
    expect(shareHeight(lo, { elevation: 0.9, size: vise.size })).toBe(false);
    expect(shareHeight(lo, { elevation: 0.895, size: vise.size })).toBe(false);
    expect(shareHeight(lo, { elevation: 0.85, size: vise.size })).toBe(true);
    expect(shareHeight(lo, { elevation: 0, size: { w: 1, d: 1, h: 0.005 } })).toBe(true);
  });

  it('finds a bench under the centre, and only for items smaller than its top', () => {
    const p = project([bench, mill]);
    expect(surfaceUnder(p, { x: 5.7, y: 5.2 }, vise)?.id).toBe('bench');
    expect(surfaceUnder(p, { x: 7.5, y: 5 }, vise)).toBeNull();
    expect(surfaceUnder(p, { x: 5, y: 5 }, { size: { w: 2.4, d: 0.6, h: 0.3 } })).toBeNull();
    expect(surfaceUnder(p, { x: 5, y: 5 }, { size: { w: 0.8, d: 0.6, h: 1.9 } })).toBeNull();
  });

  it('keeps everyday items off tall machines but lets tiny ones sit there', () => {
    expect(canSupport(mill, box)).toBe(false);
    expect(canSupport(mill, vise)).toBe(true);
    expect(canSupport({ ...mill, assetId: 'robot', name: 'Robot cell' }, vise)).toBe(false);
  });

  it('lifts a dragged item onto a bench, raises its overlap check, and drops it off again', () => {
    const p = project([bench, item('v', 2, 5, 0.104, 0.188, { size: vise.size })]);
    const on = stackMove(p, ['v'], { x: 3.4, y: 0.1 });
    expect(on.elevation.get('v')).toBeCloseTo(0.9, 6);
    expect(on.surfaces.map(s => s.id)).toEqual(['bench']);
    expect(moveIssues(p, ['v'], { x: 3.4, y: 0.1 }, on.elevation).overlap).toBe(false);
    expect(moveIssues(p, ['v'], { x: 3.4, y: 0.1 }).overlap).toBe(true);
    const stacked = project([bench, item('v', 5.4, 5.1, 0.104, 0.188, { size: vise.size, elevation: 0.9 })]);
    const off = stackMove(stacked, ['v'], { x: 3, y: 0 });
    expect(off.elevation.get('v')).toBe(0);
    expect(off.surfaces).toHaveLength(0);
  });

  it('keeps mounted items at their height', () => {
    const p = project([bench, item('lamp', 2, 5, 0.3, 0.3, { elevation: 2.5, size: { w: 0.3, d: 0.3, h: 0.2 } })]);
    expect(stackMove(p, ['lamp'], { x: 3, y: 0 }).elevation.get('lamp')).toBe(2.5);
  });

  it('carries what stands on a bench along with it', () => {
    const p = project([bench, item('v', 5.4, 5.1, 0.104, 0.188, { size: vise.size, elevation: 0.9 }), item('f', 8, 8, 1, 1)]);
    expect(ridersOf(p, ['bench'])).toEqual(['v']);
    const r = stackMove(p, ['bench', 'v'], { x: 0, y: 2 });
    expect(r.elevation.get('bench')).toBe(0);
    expect(r.elevation.get('v')).toBeCloseTo(0.9, 6);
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

describe('site snapping', () => {
  const bld = (id: string, x: number, y: number, w: number, d: number, rotation = 0): Building => ({
    id, name: id, kind: 'workshop', origin: { x, y }, rotation, color: '#000',
    doc: { hall: { width: w, depth: d, height: 6, walls: [], openings: [] }, zones: [], items: [], flows: [] },
  });
  const siteProject = (buildings: Building[]): Project => ({
    ...project([]),
    site: {
      width: 100, depth: 80, flows: [],
      elements: [{ id: 'r', kind: 'road', path: [{ x: 10, y: 0 }, { x: 10, y: 80 }], width: 6 }],
    },
    // The active building's live hall is the project's top-level one.
    hall: buildings[0].doc.hall, buildings, activeBuildingId: buildings[0].id,
  });

  it('finds both kerbs of a straight road', () => {
    const { xs, ys } = kerbs(siteProject([bld('a', 40, 40, 10, 10)]).site);
    expect(xs.map(k => k.v).sort((a, b) => a - b)).toEqual([7, 13]);
    expect(ys).toHaveLength(0);
  });

  it('lands a box edge on the nearby kerb, outside the road, and snaps the other axis to the grid', () => {
    const p = siteProject([bld('a', 40, 40, 10, 10)]);
    const r = snapSiteBox(p.site, { x0: 0, y0: 0, x1: 4, y1: 4 }, { x: 14.2, y: 20.4 });
    close(r.delta.x, 13); // west edge on the east kerb
    close(r.delta.y, 20);
    expect(r.guides).toHaveLength(1);
    close(r.guides[0].a.x, 13);
    const west = snapSiteBox(p.site, { x0: 0, y0: 0, x1: 4, y1: 4 }, { x: 4.4, y: 20 });
    close(west.delta.x + 4, 7); // east edge on the west kerb
  });

  it('ignores kerbs that are far away or not alongside', () => {
    const p = siteProject([bld('a', 40, 40, 10, 10)]);
    const far = snapSiteBox(p.site, { x0: 0, y0: 0, x1: 4, y1: 4 }, { x: 20.3, y: 20 });
    close(far.delta.x, 20);
    expect(far.guides).toHaveLength(0);
    const below = snapSiteBox(p.site, { x0: 0, y0: 0, x1: 4, y1: 4 }, { x: 14.2, y: 90 });
    close(below.delta.x, 14);
  });

  it('moves a building by its centre on the 1 m grid and blocks overlap', () => {
    const p = siteProject([bld('a', 40, 40, 10, 10), bld('b', 60, 40, 10, 10)]);
    const ok = snapBuilding(p, 'a', { x: 45.4, y: 20.3 }, 0)!;
    close(ok.origin.x, 40);
    close(ok.origin.y, 15);
    expect(ok.blocked).toBe(false);
    expect(snapBuilding(p, 'a', { x: 62, y: 45 }, 0)!.blocked).toBe(true);
    // Wall to wall is allowed.
    expect(snapBuilding(p, 'a', { x: 55, y: 45 }, 0)!.blocked).toBe(false);
  });

  it('turns a building about its centre in quarter turns', () => {
    const p = siteProject([bld('a', 40, 40, 20, 10)]);
    const c = buildingCentre(p.buildings[0]);
    const r = snapBuilding(p, 'a', c, 95)!;
    expect(r.rotation).toBe(90);
    const turned = { ...p.buildings[0], origin: r.origin, rotation: r.rotation };
    close(buildingCentre(turned).x, c.x);
    close(buildingCentre(turned).y, c.y);
    expect(quarterTurn(-90)).toBe(270);
  });

  it('places a new building that is not on the site yet', () => {
    const p = siteProject([bld('a', 40, 40, 10, 10)]);
    const r = snapBuildingAt(p, bld('new', 0, 0, 8, 6), { x: 17.3, y: 30 }, 0);
    close(r.origin.x, 13); // pulled onto the kerb
    expect(r.blocked).toBe(false);
    expect(snapBuildingAt(p, bld('new', 0, 0, 8, 6), { x: 44, y: 44 }, 0).blocked).toBe(true);
  });

  it('blocks leaving the compound', () => {
    const p = siteProject([bld('a', 40, 40, 10, 10)]);
    const r = snapBuilding(p, 'a', { x: 97, y: 40 }, 0)!;
    expect(r.outside).toBe(true);
    expect(r.overlap).toBe(false);
    expect(r.blocked).toBe(true);
  });
});
