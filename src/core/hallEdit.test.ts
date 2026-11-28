import { describe, expect, it } from 'vitest';
import type { Hall, Project } from './types';
import { applyOp } from './store';
import { addOpening, nextName, openingAt, openingClash, openingOnWall, removeOpening, resizeHall, resizeOps, roomZone, sideOf, sizeClassOf, snapDimension } from './hallEdit';
import { toSite } from './site';

const wall = (id: string, ax: number, ay: number, bx: number, by: number, thickness = 0.25, height = 6) =>
  ({ id, a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness, height });

function hall(): Hall {
  return {
    width: 20, depth: 10, height: 6,
    walls: [
      wall('w_n', 0, 0, 20, 0), wall('w_e', 20, 0, 20, 10), wall('w_s', 20, 10, 0, 10), wall('w_w', 0, 10, 0, 0),
      wall('w_i', 15, 0, 15, 10, 0.12, 3),
    ],
    openings: [
      { id: 'o_e', kind: 'gate', name: 'Gate 1', a: { x: 20, y: 3 }, b: { x: 20, y: 7 }, height: 4.5 },
      { id: 'o_n', kind: 'door', name: 'Door 1', a: { x: 17, y: 0 }, b: { x: 18, y: 0 }, height: 2.1 },
      { id: 'o_i', kind: 'door', name: 'Door 2', a: { x: 15, y: 4 }, b: { x: 15, y: 5 }, height: 2.1 },
    ],
  };
}

const outer = (h: Hall) => h.walls.filter(w => sideOf(h, w.a, w.b));

describe('resizeHall', () => {
  it('moves the east wall and the gate in it', () => {
    const h = resizeHall(hall(), 'e', 4);
    expect(h.width).toBe(24);
    expect(h.depth).toBe(10);
    expect(outer(h).map(w => w.id).sort()).toEqual(['w_e', 'w_n', 'w_s', 'w_w']);
    const e = h.walls.find(w => w.id === 'w_e')!;
    expect([e.a, e.b]).toEqual([{ x: 24, y: 0 }, { x: 24, y: 10 }]);
    expect(h.walls.find(w => w.id === 'w_n')!.b).toEqual({ x: 24, y: 0 });
    const g = h.openings.find(o => o.id === 'o_e')!;
    expect([g.a.x, g.b.x, g.a.y, g.b.y]).toEqual([24, 24, 3, 7]);
    // Interior partition and its door stay where they were.
    expect(h.walls.find(w => w.id === 'w_i')!.a).toEqual({ x: 15, y: 0 });
    expect(h.openings.find(o => o.id === 'o_i')!.a).toEqual({ x: 15, y: 4 });
  });

  it('shrinking past a partition drops it and slides wall openings inside', () => {
    const h = resizeHall(hall(), 'e', -6); // width 14
    expect(h.width).toBe(14);
    expect(h.walls.some(w => w.id === 'w_i')).toBe(false);
    expect(h.openings.some(o => o.id === 'o_i')).toBe(false);
    const d = h.openings.find(o => o.id === 'o_n')!;
    expect(Math.max(d.a.x, d.b.x)).toBeLessThanOrEqual(14 - 0.2 + 1e-9);
    expect(Math.abs(d.b.x - d.a.x)).toBeCloseTo(1);
    expect(d.a.y).toBe(0);
  });

  it('growing the west side shifts content so it stays on the floor', () => {
    const h = resizeHall(hall(), 'w', 2);
    expect(h.width).toBe(22);
    expect(h.walls.find(w => w.id === 'w_w')!.a).toEqual({ x: 0, y: 10 });
    expect(h.walls.find(w => w.id === 'w_i')!.a).toEqual({ x: 17, y: 0 });
    expect(h.openings.find(o => o.id === 'o_e')!.a).toEqual({ x: 22, y: 3 });
  });

  it('partitions touching the moved wall stretch to meet it', () => {
    const h = resizeHall(hall(), 's', 3);
    expect(h.depth).toBe(13);
    expect(h.walls.find(w => w.id === 'w_i')!.b).toEqual({ x: 15, y: 13 });
  });
});

describe('resizeOps', () => {
  const project = (): Project => ({
    schema: 'sveaflow/1', id: 'p', name: 'P', hall: hall(), library: [], comments: [], proposals: [], flows: [],
    zones: [{ id: 'z', name: 'Z', kind: 'work', color: '#fff', polygon: [{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 2, y: 2 }] }],
    items: [{ id: 'i', assetId: 'a', label: 'M1', name: 'M', position: { x: 5, y: 5 }, rotation: 0, elevation: 0, size: { w: 1, d: 1, h: 1 }, props: {}, provenance: { source: 'user' } }],
    site: { width: 100, depth: 100, elements: [], flows: [] },
    buildings: [{ id: 'b', name: 'B', kind: 'workshop', origin: { x: 10, y: 10 }, rotation: 0, color: '#000', doc: { hall: hall(), zones: [], items: [], flows: [] } }],
    activeBuildingId: 'b',
  });

  it('keeps items and the building fixed on the site when the north side grows', () => {
    const p0 = project();
    const p1 = resizeOps(p0, 'n', 3).reduce(applyOp, p0);
    expect(p1.hall.depth).toBe(13);
    expect(p1.items[0].position).toEqual({ x: 5, y: 8 });
    expect(p1.zones[0].polygon[0]).toEqual({ x: 1, y: 4 });
    const b0 = p0.buildings[0], b1 = p1.buildings[0];
    expect(toSite(b1, p1.items[0].position)).toEqual(toSite(b0, p0.items[0].position));
  });

  it('the east side only changes the hall', () => {
    const ops = resizeOps(project(), 'e', 2);
    expect(ops.map(o => o.t)).toEqual(['setHall']);
  });

  it('is idempotent from the same base, including back to zero', () => {
    const p0 = project();
    const moved = resizeOps(p0, 'w', 4).reduce(applyOp, p0);
    const back = resizeOps(p0, 'w', 0).reduce(applyOp, moved);
    expect(back.items[0].position).toEqual(p0.items[0].position);
    expect(back.buildings[0].origin).toEqual(p0.buildings[0].origin);
    expect(back.hall.width).toBe(20);
  });
});

describe('snapDimension', () => {
  it('snaps to half metres and never goes below 6 m', () => {
    expect(snapDimension(20, 0.1)).toEqual({ value: 20, atMin: false });
    expect(snapDimension(20, 1.3)).toEqual({ value: 21.5, atMin: false });
    expect(snapDimension(20, -30)).toEqual({ value: 6, atMin: true });
  });
});

describe('openings', () => {
  it('places a door centred under the cursor on the nearest wall', () => {
    const o = openingOnWall(hall(), { x: 5, y: 9.8 }, 1, 'door')!;
    expect(o.kind).toBe('door');
    expect(o.height).toBe(2.1);
    expect(o.a.y).toBe(10);
    expect(Math.abs(o.b.x - o.a.x)).toBeCloseTo(1);
    expect((o.a.x + o.b.x) / 2).toBeCloseTo(5);
  });

  it('slides away from corners and refuses walls that are too short', () => {
    const g = openingOnWall(hall(), { x: 0.3, y: 0.1 }, 4, 'gate')!;
    expect(Math.min(g.a.x, g.b.x, g.a.y, g.b.y)).toBeGreaterThanOrEqual(0);
    const tiny: Hall = { ...hall(), walls: [wall('w', 0, 0, 3, 0)], openings: [] };
    expect(openingOnWall(tiny, { x: 1.5, y: 0 }, 4, 'gate')).toBeNull();
    expect(openingOnWall(hall(), { x: 5, y: 5 }, 1)).toBeNull();
  });

  it('caps the gate height at the wall height', () => {
    const o = openingOnWall(hall(), { x: 15.05, y: 7.5 }, 4, 'gate')!;
    expect(o.height).toBe(3);
  });

  it('detects clashes, names new openings and removes them', () => {
    const h = hall();
    const clash = openingOnWall(h, { x: 20, y: 5 }, 1, 'door')!;
    expect(openingClash(h, clash)).toBe(true);
    expect(addOpening(h, clash)).toBe(h);
    const free = openingOnWall(h, { x: 5, y: 0 }, 1, 'door')!;
    const h2 = addOpening(h, free);
    const added = h2.openings[h2.openings.length - 1];
    expect(added.name).toBe('Door 3');
    expect(added.id).not.toBe('');
    expect(openingAt(h2, { x: 5, y: 0.2 })?.id).toBe(added.id);
    expect(removeOpening(h2, added.id).openings).toHaveLength(3);
  });
});

describe('rooms and names', () => {
  it('snaps, clips and names rooms', () => {
    const z = roomZone({ hall: hall(), zones: [] }, { x: 1.2, y: 1.1 }, { x: 25, y: 4.4 })!;
    expect(z.kind).toBe('room');
    expect(z.name).toBe('Room 1');
    expect(z.polygon).toEqual([{ x: 1, y: 1 }, { x: 20, y: 1 }, { x: 20, y: 4.5 }, { x: 1, y: 4.5 }]);
    expect(roomZone({ hall: hall(), zones: [] }, { x: 1, y: 1 }, { x: 1.4, y: 5 })).toBeNull();
  });

  it('numbers past the highest existing name', () => {
    expect(nextName(['Gate 1', 'Gate 4', 'Door 9'], 'Gate')).toBe('Gate 5');
    expect(nextName([], 'Room')).toBe('Room 1');
  });

  it('classifies building sizes', () => {
    expect(sizeClassOf(20, 10)).toBe('S');
    expect(sizeClassOf(40, 25)).toBe('M');
    expect(sizeClassOf(60, 40)).toBe('L');
    expect(sizeClassOf(100, 40)).toBe('XL');
  });
});
