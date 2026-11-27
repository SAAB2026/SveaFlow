import { describe, it, expect } from 'vitest';
import { sampleWorkshop } from './sampleWorkshop';
import { footprint, polysOverlap, polygonArea, rect } from '../core/geometry';

const p = sampleWorkshop();
const by = (l: string) => p.items.find(i => i.label === l)!;

describe('sample workshop', () => {
  it('hall is 22 x 13, 286 m2', () => {
    expect(p.hall.width).toBe(22);
    expect(p.hall.depth).toBe(13);
    expect(polygonArea(rect(0, 0, p.hall.width, p.hall.depth))).toBeCloseTo(286);
  });
  it('corridor is 1.90 m wide', () => {
    const z = p.zones.find(z => z.kind === 'corridor')!;
    const ys = z.polygon.map(v => v.y);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(1.9);
    expect(z.minClearWidth).toBe(1.9);
  });
  it.each([
    ['M1', 2.6, 1.8], ['M2', 2.8, 1.2], ['A1', 2.0, 0.8], ['A2', 2.4, 0.85], ['A3', 2.4, 1.2],
    ['A4', 2.6, 0.85], ['A5', 2.2, 1.0], ['M5', 2.0, 1.0], ['M6', 2.0, 1.0],
  ])('%s size', (l, w, d) => {
    expect(by(l).size.w).toBeCloseTo(w);
    expect(by(l).size.d).toBeCloseTo(d);
  });
  it('all items inside hall', () => {
    for (const i of p.items) for (const c of footprint(i)) {
      expect(c.x, i.label).toBeGreaterThanOrEqual(-1e-9);
      expect(c.x, i.label).toBeLessThanOrEqual(22 + 1e-9);
      expect(c.y, i.label).toBeGreaterThanOrEqual(-1e-9);
      expect(c.y, i.label).toBeLessThanOrEqual(13 + 1e-9);
    }
  });
  it('no two footprints overlap', () => {
    const bad: string[] = [];
    for (let a = 0; a < p.items.length; a++) for (let b = a + 1; b < p.items.length; b++)
      if (polysOverlap(footprint(p.items[a]), footprint(p.items[b]))) bad.push(`${p.items[a].label}/${p.items[b].label}`);
    expect(bad).toEqual([]);
  });
  it('item ids are unique', () => expect(new Set(p.items.map(i => i.id)).size).toBe(p.items.length));
});
