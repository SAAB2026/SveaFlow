import { describe, it, expect, beforeEach } from 'vitest';
import { useStore } from './store';
import { sampleWorkshop } from '../data/sampleWorkshop';
import { sampleSite } from '../data/sampleSite';
import type { Item } from './types';

const st = () => useStore.getState();
const mk = (id: string): Item => ({
  id, assetId: 'bench', label: id, name: 'Test', position: { x: 5, y: 5 }, rotation: 0, elevation: 0,
  size: { w: 2, d: 1, h: 1 }, props: {}, provenance: { source: 'user' },
});

beforeEach(() => { st().load(sampleWorkshop()); });

describe('store history', () => {
  it('addItems / updateItems / removeItems', () => {
    const n = st().project.items.length;
    st().apply({ t: 'addItems', items: [mk('x1')] });
    expect(st().project.items).toHaveLength(n + 1);
    st().apply({ t: 'updateItems', patches: [{ id: 'x1', patch: { position: { x: 7, y: 8 }, rotation: 90 } }] });
    const it = st().project.items.find(i => i.id === 'x1')!;
    expect(it.position).toEqual({ x: 7, y: 8 });
    expect(it.rotation).toBe(90);
    st().apply({ t: 'removeItems', ids: ['x1'] });
    expect(st().project.items).toHaveLength(n);
  });

  it('a held key folds its repeats into one step, and a fresh press starts a new one', () => {
    st().apply({ t: 'addItems', items: [mk('x1')] });
    const placed = st().project;
    const nudge = (x: number, merge: boolean) => st().apply({ t: 'updateItems', patches: [{ id: 'x1', patch: { position: { x, y: 5 } } }] }, 'Nudge', merge);
    nudge(5.1, false); nudge(5.2, true); nudge(5.3, true);
    expect(st().pastLabels.slice(-2)).toEqual(['Add', 'Nudge']);
    nudge(5.4, false);
    expect(st().pastLabels.slice(-3)).toEqual(['Add', 'Nudge', 'Nudge']);
    st().undo(); st().undo();
    expect(st().project).toEqual(placed);
  });

  it('undo/redo restore exact state', () => {
    const before = st().project;
    st().apply({ t: 'addItems', items: [mk('x1')] });
    st().apply({ t: 'updateItems', patches: [{ id: 'x1', patch: { size: { w: 3, d: 2, h: 1 }, position: { x: 1.5, y: 2.5 } } }] });
    const after = st().project;
    st().undo(); st().undo();
    expect(st().project).toEqual(before);
    expect(st().project.items.map(i => i.id)).toEqual(before.items.map(i => i.id));
    st().redo(); st().redo();
    expect(st().project).toEqual(after);
    const x = st().project.items.find(i => i.id === 'x1')!;
    expect(x.size).toEqual({ w: 3, d: 2, h: 1 });
    expect(x.position).toEqual({ x: 1.5, y: 2.5 });
  });

  it('preview + endGesture is one undo step', () => {
    const before = st().project;
    const move = (x: number) => ({ t: 'updateItems' as const, patches: [{ id: 'it_m1', patch: { position: { x, y: 3 } } }] });
    st().preview(move(2)); st().preview(move(3)); st().preview(move(4));
    expect(st().past).toHaveLength(0);
    st().endGesture();
    expect(st().past).toHaveLength(1);
    expect(st().project.items.find(i => i.id === 'it_m1')!.position).toEqual({ x: 4, y: 3 });
    st().undo();
    expect(st().project).toEqual(before);
  });

  it('endGesture without a change adds no step', () => {
    st().endGesture();
    expect(st().past).toHaveLength(0);
  });

  it('selection is pruned on undo', () => {
    st().apply({ t: 'addItems', items: [mk('x1')] });
    st().select(['x1', 'it_m1']);
    st().undo();
    expect(st().selection).toEqual(['it_m1']);
  });
});

describe('store history: moving between buildings', () => {
  beforeEach(() => { st().load(sampleSite()); });
  const go = (id: string) => st().apply({ t: 'enterBuilding', id }, 'Open building');

  it('opening or switching a building is not an undo step', () => {
    go('b_assembly');
    go('b_warehouse');
    expect(st().project.activeBuildingId).toBe('b_warehouse');
    expect(st().past).toHaveLength(0);
    st().undo();
    expect(st().project.activeBuildingId).toBe('b_warehouse');
  });

  it('undo reverts the last edit and lands in the building where it was made', () => {
    st().apply({ t: 'addItems', items: [mk('x1')] });
    go('b_assembly');
    st().undo();
    expect(st().project.activeBuildingId).toBe('b_workshop');
    expect(st().project.items.some(i => i.id === 'x1')).toBe(false);
    st().redo();
    expect(st().project.activeBuildingId).toBe('b_workshop');
    expect(st().project.items.some(i => i.id === 'x1')).toBe(true);
  });

  it('an edit made inside a building undoes in that building', () => {
    st().apply({ t: 'addItems', items: [mk('x1')] });
    go('b_assembly');
    const n = st().project.items.length;
    st().apply({ t: 'addItems', items: [mk('x2')] });
    st().undo();
    expect(st().project.activeBuildingId).toBe('b_assembly');
    expect(st().project.items).toHaveLength(n);
    st().undo();
    expect(st().project.activeBuildingId).toBe('b_workshop');
    expect(st().project.items.some(i => i.id === 'x1')).toBe(false);
  });

  it('moving between buildings keeps redo', () => {
    st().apply({ t: 'addItems', items: [mk('x1')] });
    st().undo();
    go('b_paint');
    expect(st().future).toHaveLength(1);
    st().redo();
    expect(st().project.activeBuildingId).toBe('b_workshop');
    expect(st().project.items.some(i => i.id === 'x1')).toBe(true);
  });
});

describe('store: replacing the project', () => {
  it('one undo step brings back an edited project with its own history', () => {
    st().apply({ t: 'removeItems', ids: ['it_m1'] });
    const edited = st().project;
    const next = sampleSite();
    st().replace(next, 'Open preset');
    expect(st().project).toBe(next);
    expect(st().pastLabels.at(-1)).toBe('Open preset');
    st().undo();
    expect(st().project).toBe(edited);
    st().undo();
    expect(st().project.items.some(i => i.id === 'it_m1')).toBe(true);
    st().redo(); st().redo();
    expect(st().project).toBe(next);
  });

  it('an untouched project is replaced without a history step', () => {
    const next = sampleSite();
    st().replace(next, 'Open preset');
    expect(st().project).toBe(next);
    expect(st().past).toHaveLength(0);
  });
});

describe('store: fetched facts', () => {
  it('amend adds to the project and every history step without an undo step', () => {
    st().apply({ t: 'removeItems', ids: ['it_m1'] });
    st().undo();
    st().amend(p => ({ ...p, name: 'Fetched' }));
    expect(st().project.name).toBe('Fetched');
    expect(st().past).toHaveLength(0);
    expect(st().future).toHaveLength(1);
    st().redo();
    expect(st().project.name).toBe('Fetched');
    st().undo();
    expect(st().project.name).toBe('Fetched');
  });
});

describe('store: replacing work brought back from an earlier visit', () => {
  it('keep makes the replace one undo step even with no history', () => {
    const restored = st().project;
    st().replace(sampleSite(), 'Opened Aerostructures plant', true);
    expect(st().past).toHaveLength(1);
    st().undo();
    expect(st().project).toBe(restored);
  });
});

describe('store: undoing a new building from inside it', () => {
  it('lands on the site instead of in another building', async () => {
    st().load(sampleSite());
    const { buildingFromTemplate } = await import('../data/templates');
    const b = { ...buildingFromTemplate('blank', { x: 170, y: 20 }), id: 'b_new' };
    st().apply([{ t: 'addBuilding', building: b }, { t: 'enterBuilding', id: 'b_new' }], 'Add building');
    st().set({ view: 'orbit' });
    st().undo();
    expect(st().project.buildings.some(x => x.id === 'b_new')).toBe(false);
    expect(st().view).toBe('site');
  });
});
