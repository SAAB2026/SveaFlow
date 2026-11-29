import { describe, expect, it } from 'vitest';
import type { Item, Project } from '../core/types';
import { sampleWorkshop } from '../data/sampleWorkshop';
import { layoutScore, scoreReason } from './score';

const move = (p: Project, label: string, patch: Partial<Item>): Project => ({
  ...p,
  items: p.items.map(i => (i.label === label ? { ...i, ...patch } : i)),
});
const part = (p: Project, key: string) => layoutScore(p).parts.find(x => x.key === key)!;

describe('layoutScore', () => {
  const p = sampleWorkshop();
  const base = layoutScore(p);

  it('scores the sample between 60 and 100 with five bounded parts', () => {
    expect(base.score).toBeGreaterThanOrEqual(60);
    expect(base.score).toBeLessThanOrEqual(100);
    expect(base.parts.map(x => x.key)).toEqual(['flow', 'conflicts', 'corridor', 'space', 'access']);
    expect(base.parts.reduce((s, x) => s + x.max, 0)).toBe(100);
    for (const x of base.parts) {
      expect(x.points).toBeGreaterThanOrEqual(0);
      expect(x.points).toBeLessThanOrEqual(x.max);
      expect(x.value.length).toBeGreaterThan(0);
    }
    expect(Math.abs(base.parts.reduce((s, x) => s + x.points, 0) - base.score)).toBeLessThanOrEqual(1);
  });

  it('is deterministic', () => {
    expect(layoutScore(sampleWorkshop())).toEqual(base);
  });

  it('gives full corridor points while the corridor keeps its width', () => {
    expect(part(p, 'corridor').points).toBe(25);
  });

  it('drops when an item moves into the corridor', () => {
    const q = move(p, 'A1', { position: { x: 3.875, y: 6.2 } });
    const s = layoutScore(q);
    expect(s.score).toBeLessThan(base.score);
    expect(part(q, 'corridor').points).toBeLessThan(25);
    expect(part(q, 'conflicts').points).toBeLessThan(part(p, 'conflicts').points);
    expect(scoreReason(base, s)).toBe('Corridor blocked');
  });

  it('drops when two items overlap', () => {
    const m1 = p.items.find(i => i.label === 'M1')!;
    const q = move(p, 'M2', { position: { x: m1.position.x + 1, y: m1.position.y } });
    const s = layoutScore(q);
    expect(s.score).toBeLessThan(base.score);
    expect(part(q, 'conflicts').points).toBeLessThanOrEqual(part(p, 'conflicts').points - 10);
  });

  it('gives no flow points to a flow whose route is blocked', () => {
    const port = p.items.find(i => i.id === 'it_a5')!;
    const box: Item = {
      id: 'it_box', assetId: 'box', label: 'B', name: 'Box', position: { x: port.position.x, y: port.position.y - 2 },
      rotation: 0, elevation: 0, size: { w: 6, d: 6, h: 1 }, props: {}, provenance: { source: 'user' },
    };
    const flow = layoutScore({ ...p, items: [...p.items, box] }).parts.find(x => x.key === 'flow')!;
    expect(flow.points).toBe(0);
    expect(flow.value).toMatch(/blocked/);
  });

  it('names a fixed conflict when an overlap is undone', () => {
    const m1 = p.items.find(i => i.label === 'M1')!;
    const bad = layoutScore(move(p, 'M2', { position: { x: m1.position.x + 1, y: m1.position.y } }));
    expect(scoreReason(bad, base)).toMatch(/fixed|clear/);
  });
});

describe('layoutScore: an empty hall', () => {
  it('reads as empty, not as a perfect layout', () => {
    const p = sampleWorkshop();
    expect(layoutScore({ ...p, items: [], flows: [] }).empty).toBe(true);
    expect(layoutScore(p).empty).toBe(false);
  });
});
