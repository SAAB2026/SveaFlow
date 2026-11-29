import { describe, it, expect } from 'vitest';
import type { Hall, Item, Project } from './types';
import {
  BAY, MAX_LEVELS, activeDeck, cleanLevels, clearHeight, deckFrame, elevationFor, levelCount, levelHeight, levelOf, parkingLayout,
  type Rect,
} from './levels';
import { bounds, footprint, polysOverlap } from './geometry';
import { placementIssues } from './snap';
import { findConflicts } from '../analysis/checks';
import { buildingFromTemplate, templateDoc } from '../data/templates';
import { sampleWorkshop } from '../data/sampleWorkshop';

const hall = (extra: Partial<Hall> = {}): Hall => ({ width: 60, depth: 32, height: 15, walls: [], openings: [], ...extra });
const garage = hall({ levels: 5, levelHeight: 3 });
const item = (id: string, x: number, y: number, elevation: number, assetId = 'car'): Item => ({
  id, assetId, label: id, name: 'Car', position: { x, y }, rotation: 0, elevation, size: { w: 1.85, d: 4.6, h: 1.5 },
  props: {}, provenance: { source: 'catalog' },
});
const inside = (r: Rect, x: number, y: number) => x > r.x0 + 1e-6 && x < r.x1 - 1e-6 && y > r.y0 + 1e-6 && y < r.y1 - 1e-6;

describe('deck counts and heights', () => {
  it('counts decks, one by default, within limits', () => {
    expect(levelCount(hall())).toBe(1);
    expect(levelCount(garage)).toBe(5);
    expect(levelCount(hall({ levels: 0 }))).toBe(1);
    expect(levelCount(hall({ levels: 2.7 }))).toBe(2);
    expect(levelCount(hall({ levels: NaN }))).toBe(1);
    expect(levelCount(hall({ levels: 999 }))).toBe(MAX_LEVELS);
  });

  it('spaces decks by levelHeight, else splits the hall height', () => {
    expect(levelHeight(garage)).toBe(3);
    expect(levelHeight(hall({ levels: 3 }))).toBe(5);
    expect(levelHeight(hall())).toBe(15);
    expect(levelHeight(hall({ levels: 2, levelHeight: -1 }))).toBe(7.5);
    expect(clearHeight(garage)).toBeCloseTo(2.7);
    expect(clearHeight(hall())).toBe(15);
  });

  it('puts deck k at k × levelHeight, clamped to the decks', () => {
    expect([0, 1, 2, 3, 4].map(k => elevationFor(k, garage))).toEqual([0, 3, 6, 9, 12]);
    expect(elevationFor(-2, garage)).toBe(0);
    expect(elevationFor(9, garage)).toBe(12);
    expect(elevationFor(3, hall())).toBe(0);
  });

  it('finds the deck an item stands on', () => {
    for (let k = 0; k < 5; k++) expect(levelOf({ elevation: elevationFor(k, garage) }, garage)).toBe(k);
    expect(levelOf({ elevation: 9.9 }, garage)).toBe(3);      // on a bench on deck 3
    expect(levelOf({ elevation: 8.9995 }, garage)).toBe(3);   // rounding just under the floor
    expect(levelOf({ elevation: 40 }, garage)).toBe(4);
    expect(levelOf({ elevation: 9 }, hall())).toBe(0);        // a single deck has only the floor
  });

  it('shows the top deck until one is picked', () => {
    const at = (activeLevel: number | null, h: Hall = garage) => activeDeck({ activeLevel, project: { hall: h } });
    expect(at(null)).toBe(4);
    expect(at(2)).toBe(2);
    expect(at(7)).toBe(4);
    expect(at(-1)).toBe(0);
    expect(at(null, hall())).toBe(0);
  });

  it('opens on the highest deck that holds anything', () => {
    const at = (items: { elevation: number }[], activeLevel: number | null = null) => activeDeck({ activeLevel, project: { hall: garage, items } });
    expect(at([{ elevation: 0 }])).toBe(0);
    expect(at([{ elevation: 0 }, { elevation: elevationFor(2, garage) }])).toBe(2);
    expect(at([])).toBe(4);
    expect(at([{ elevation: 0 }], 3)).toBe(3);
    const t = templateDoc('parking');
    expect(activeDeck({ activeLevel: null, project: { hall: t.hall, items: t.items } })).toBe(0);
  });
});

describe('deck frame', () => {
  const base = { ...sampleWorkshop(), hall: garage, zones: [], flows: [] } as Project;

  it('leaves a single-deck hall as it is', () => {
    const p = { ...base, hall: hall(), items: [item('a', 5, 5, 0)] };
    expect(deckFrame(p, 0)).toBe(p);
  });

  it('keeps one deck, with heights from its floor', () => {
    const p = { ...base, items: [item('a', 5, 5, 0), item('b', 5, 5, 6), item('c', 9, 5, 6.9)] };
    const f = deckFrame(p, 2);
    expect(f.items.map(i => [i.id, i.elevation])).toEqual([['b', 0], ['c', 0.9]]);
    expect(p.items[1].elevation).toBe(6);
  });

  it('lets a car stand over a car on another deck, never in an aisle on any deck', () => {
    const p = { ...base, items: [item('a', 10, 20, 0)], zones: [{ id: 'z', name: 'Aisle', kind: 'corridor' as const, polygon: [{ x: 0, y: 5 }, { x: 60, y: 5 }, { x: 60, y: 11 }, { x: 0, y: 11 }], color: '#fef08a', hard: true }] };
    const car = { position: { x: 10, y: 20 }, rotation: 0, size: { w: 1.85, d: 4.6, h: 1.5 }, elevation: 0 };
    expect(placementIssues(deckFrame(p, 0), [car]).overlap).toBe(true);
    expect(placementIssues(deckFrame(p, 2), [car]).overlap).toBe(false);
    expect(placementIssues(deckFrame(p, 2), [{ ...car, position: { x: 10, y: 8 } }]).zone).toBe(true);
  });
});

describe('layout checks across decks', () => {
  it('never report items on different decks as overlapping', () => {
    const p = { ...sampleWorkshop(), hall: garage, zones: [], flows: [], items: [0, 1, 2, 3, 4].map(k => item(`c${k}`, 10, 20, elevationFor(k, garage))) } as Project;
    expect(findConflicts(p).filter(c => c.kind === 'overlap')).toEqual([]);
    const clash = { ...p, items: [...p.items, item('x', 10.5, 20, 6)] };
    expect(findConflicts(clash).filter(c => c.kind === 'overlap').map(c => c.ids.sort())).toEqual([['c2', 'x']]);
  });
});

describe('parking layout', () => {
  const lay = parkingLayout(garage);

  it('fills the garage with bays off two-way aisles, a ramp and stairs', () => {
    expect(lay.bays.length).toBe(61);
    expect(lay.ramp).toEqual({ x0: 6, y0: 12.5, x1: 26, y1: 19.5 });
    expect(lay.stairs).toEqual({ x0: 52.5, y0: 0, x1: 60, y1: 5 });
    expect(lay.aisles.length).toBeGreaterThanOrEqual(4);
  });

  it('keeps every parked car inside the hall, clear of aisles, ramp, stairs and the other bays', () => {
    const cars = lay.bays.map((b, i) => ({ ...item(`p${i}`, b.position.x, b.position.y, 0), rotation: b.rotation }));
    for (const c of cars) {
      const b = bounds(footprint(c));
      expect(b.x0 >= 0 && b.y0 >= 0 && b.x1 <= 60 && b.y1 <= 32, c.id).toBe(true);
      for (const r of [...lay.aisles, lay.ramp!, lay.stairs!]) expect(inside(r, c.position.x, c.position.y), c.id).toBe(false);
    }
    for (let i = 0; i < cars.length; i++) for (let j = i + 1; j < cars.length; j++) {
      expect(polysOverlap(footprint(cars[i]), footprint(cars[j])), `${i}/${j}`).toBe(false);
    }
    expect(new Set(lay.bays.map(b => b.rotation))).toEqual(new Set([0, 180]));
    expect(lay.rows.every(r => Math.abs((r.x1 - r.x0) / BAY.w - Math.round((r.x1 - r.x0) / BAY.w)) < 1e-9)).toBe(true);
  });

  it('has no ramp in a single-deck hall (its inner rows run on) and nothing in a hall too small for a module', () => {
    expect(parkingLayout(hall()).ramp).toBeNull();
    expect(parkingLayout(hall()).bays.length).toBe(83);
    expect(parkingLayout(hall({ width: 10, depth: 10, levels: 3 }))).toEqual({ rows: [], bays: [], aisles: [], ramp: null, stairs: null });
  });

  it('puts a one-module garage’s ramp beside its aisle', () => {
    const narrow = parkingLayout(hall({ depth: 16, levels: 3, levelHeight: 3 }));
    expect(narrow.ramp).toEqual({ x0: 6, y0: 11, x1: 26, y1: 16 });
    for (const b of narrow.bays) expect(inside(narrow.ramp!, b.position.x, b.position.y)).toBe(false);
  });
});

describe('parking garage template', () => {
  it('stacks four 3 m decks by default and restacks on request', () => {
    expect(templateDoc('parking').hall).toMatchObject({ levels: 4, levelHeight: 3, height: 12 });
    const b = buildingFromTemplate('parking', { x: 0, y: 0 }, { levels: 5 });
    expect(b.kind).toBe('parking');
    expect(b.doc.hall).toMatchObject({ levels: 5, levelHeight: 3, height: 15 });
    expect(buildingFromTemplate('parking', { x: 0, y: 0 }, { levels: 99 }).doc.hall.levels).toBe(MAX_LEVELS);
    expect(buildingFromTemplate('office', { x: 0, y: 0 }, { levels: 5 }).doc.hall.levels).toBeUndefined();
  });

  it('parks its cars on the ground deck, in bays', () => {
    const doc = templateDoc('parking');
    const cars = doc.items.filter(i => i.assetId === 'car');
    expect(cars.length).toBeGreaterThan(20);
    expect(cars.every(c => levelOf(c, doc.hall) === 0)).toBe(true);
  });
});

describe('saved deck fields', () => {
  it('keeps sensible values and drops the rest', () => {
    expect(cleanLevels(hall({ levels: 5, levelHeight: 3 }))).toMatchObject({ levels: 5, levelHeight: 3 });
    expect(cleanLevels(hall())).toEqual(hall());
    for (const levels of [1, 0, -2, 2.5, 999, NaN]) expect('levels' in cleanLevels(hall({ levels }))).toBe(false);
    expect('levelHeight' in cleanLevels(hall({ levelHeight: 3 }))).toBe(false);
    expect('levelHeight' in cleanLevels(hall({ levels: 3, levelHeight: 0.5 }))).toBe(false);
  });
});
