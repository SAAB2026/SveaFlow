import { describe, it, expect } from 'vitest';
import { applyOp } from './store';
import type { Item, Project } from './types';
import { sampleWorkshop } from '../data/sampleWorkshop';
import { duplicateAction, lineUpAction, lockAction, removeAction, rotateAction, swapAction } from './actions';
import { placementIssues } from './snap';

const run = (p: Project, a: { ops: Parameters<typeof applyOp>[1][] } | null) => (a ? a.ops.reduce(applyOp, p) : p);
const mk = (id: string, x: number, y: number, extra: Partial<Item> = {}): Item => ({
  id, assetId: 'bench', label: id, name: 'Bench', position: { x, y }, rotation: 0, elevation: 0,
  size: { w: 2, d: 1, h: 1 }, props: {}, provenance: { source: 'user' }, ...extra,
});

describe('actions', () => {
  it('duplicate gives every copy a fresh id and a unique label', () => {
    const p = sampleWorkshop();
    const ids = p.items.slice(0, 4).map(i => i.id);
    const a = duplicateAction(p, ids)!;
    const q = run(p, a);
    expect(q.items).toHaveLength(p.items.length + 4);
    const labels = q.items.map(i => i.label);
    expect(new Set(labels).size).toBe(labels.length);
    expect(new Set(q.items.map(i => i.id)).size).toBe(q.items.length);
    expect(a.select).toEqual(a.items.map(i => i.id));
    // A second duplicate on top still finds free labels.
    const q2 = run(q, duplicateAction(q, a.select!));
    const labels2 = q2.items.map(i => i.label);
    expect(new Set(labels2).size).toBe(labels2.length);
  });

  it('duplicate keeps copied groups as new groups', () => {
    const p = { ...sampleWorkshop(), items: [mk('a', 5, 5, { groupId: 'g1' }), mk('b', 8, 5, { groupId: 'g1' })] };
    const a = duplicateAction(p, ['a', 'b'])!;
    const [c1, c2] = a.items;
    expect(c1.groupId).toBeTruthy();
    expect(c1.groupId).toBe(c2.groupId);
    expect(c1.groupId).not.toBe('g1');
  });

  it('remove prunes flow steps that visit removed items, in one step', () => {
    const p = sampleWorkshop();
    const flow = p.flows.find(f => f.steps.length >= 2)!;
    const victim = flow.steps[0].itemId;
    const a = removeAction(p, [victim])!;
    expect(a.ops.map(o => o.t)).toEqual(['removeItems', 'setFlows']);
    const q = run(p, a);
    expect(q.items.some(i => i.id === victim)).toBe(false);
    expect(q.flows.every(f => f.steps.every(st => st.itemId !== victim))).toBe(true);
    expect(q.flows.find(f => f.id === flow.id)!.steps).toHaveLength(flow.steps.length - 1);
  });

  it('remove skips locked items', () => {
    const p = { ...sampleWorkshop(), items: [mk('a', 5, 5, { locked: true })] };
    expect(removeAction(p, ['a'])).toBeNull();
  });

  it('rotate turns items about their common centre', () => {
    const p = { ...sampleWorkshop(), items: [mk('a', 4, 5), mk('b', 8, 5)] };
    const q = run(p, rotateAction(p, ['a', 'b'], 90));
    const [a, b] = q.items;
    // Centre (6, 5): a quarter turn CCW from above sends east to north (y up the plan is negative).
    expect(a.position).toEqual({ x: 6, y: 7 });
    expect(b.position).toEqual({ x: 6, y: 3 });
    expect(a.rotation).toBe(90);
    // Four quarter turns come back home.
    let r = p;
    for (let k = 0; k < 4; k++) r = run(r, rotateAction(r, ['a', 'b'], 90));
    expect(r.items[0].position).toEqual({ x: 4, y: 5 });
    expect(r.items[0].rotation).toBe(0);
  });

  it('line up aligns centres on the dominant axis with even gaps', () => {
    const p = { ...sampleWorkshop(), items: [mk('a', 2, 5), mk('b', 7, 6), mk('c', 14, 4.6)] };
    const q = run(p, lineUpAction(p, ['a', 'b', 'c']));
    const ys = q.items.map(i => i.position.y);
    expect(new Set(ys).size).toBe(1);
    const xs = q.items.map(i => i.position.x).sort((x, y) => x - y);
    expect(xs[1] - xs[0]).toBeCloseTo(xs[2] - xs[1], 6);
  });

  it('lock toggles and swap keeps position and rotation', () => {
    const p = { ...sampleWorkshop(), items: [mk('a', 5, 5, { rotation: 90 })] };
    const locked = run(p, lockAction(p, ['a']));
    expect(locked.items[0].locked).toBe(true);
    expect(run(locked, lockAction(locked, ['a'])).items[0].locked).toBe(false);
    const q = run(p, swapAction(p, 'a', 'welding-table'));
    expect(q.items[0]).toMatchObject({ id: 'a', label: 'a', assetId: 'welding-table', position: { x: 5, y: 5 }, rotation: 90 });
  });
});

describe('duplicate placement', () => {
  it('puts copies where they do not overlap anything when there is room', () => {
    const p = sampleWorkshop();
    for (const it of p.items.filter(i => !i.locked).slice(0, 6)) {
      const a = duplicateAction(p, [it.id])!;
      const issues = placementIssues(p, a.items);
      expect(issues.overlap || issues.outside).toBe(false);
    }
  });
});
