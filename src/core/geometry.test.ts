import { describe, it, expect } from 'vitest';
import { footprint, polysOverlap, polygonArea, pointInPoly, rect } from './geometry';

const item = (rotation: number) => ({ position: { x: 0, y: 0 }, rotation, size: { w: 4, d: 2, h: 1 } });
const close = (pts: { x: number; y: number }[], exp: number[][]) =>
  pts.forEach((p, i) => { expect(p.x).toBeCloseTo(exp[i][0]); expect(p.y).toBeCloseTo(exp[i][1]); });

describe('footprint', () => {
  it('rotation 0', () => close(footprint(item(0)), [[-2, -1], [2, -1], [2, 1], [-2, 1]]));
  it('rotation 90', () => close(footprint(item(90)), [[-1, 2], [-1, -2], [1, -2], [1, 2]]));
  it('rotation 180', () => close(footprint(item(180)), [[2, 1], [-2, 1], [-2, -1], [2, -1]]));
  it('applies position and pad', () => {
    const f = footprint({ ...item(0), position: { x: 10, y: 5 } }, 0.5);
    close(f, [[7.5, 3.5], [12.5, 3.5], [12.5, 6.5], [7.5, 6.5]]);
  });
});

describe('polysOverlap', () => {
  it('overlapping', () => expect(polysOverlap(rect(0, 0, 2, 2), rect(1, 1, 3, 3))).toBe(true));
  it('separate', () => expect(polysOverlap(rect(0, 0, 2, 2), rect(3, 3, 4, 4))).toBe(false));
  it('touching edges is not overlap', () => expect(polysOverlap(rect(0, 0, 2, 2), rect(2, 0, 4, 2))).toBe(false));
  it('rotated footprints', () => {
    expect(polysOverlap(footprint(item(90)), footprint({ ...item(0), position: { x: 2.5, y: 0 } }))).toBe(true);
    expect(polysOverlap(footprint(item(90)), footprint({ ...item(0), position: { x: 4, y: 0 } }))).toBe(false);
  });
});

describe('polygonArea / pointInPoly', () => {
  it('22x13 hall is 286', () => expect(polygonArea(rect(0, 0, 22, 13))).toBeCloseTo(286));
  it('inside / outside', () => {
    const r = rect(0, 0, 4, 4);
    expect(pointInPoly({ x: 2, y: 2 }, r)).toBe(true);
    expect(pointInPoly({ x: 5, y: 2 }, r)).toBe(false);
    expect(pointInPoly({ x: -1, y: -1 }, r)).toBe(false);
  });
});
