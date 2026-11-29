import { describe, expect, it } from 'vitest';
import { placeHint } from './Coach';

const W = 180, H = 36, VW = 1440, VH = 900;
const deckBar = { left: 296, top: 411, right: 334, bottom: 684 };
const sidebar = { left: 0, top: 0, right: 280, bottom: 900 };
const overlaps = (p: { x: number; y: number }, b: typeof deckBar) => p.x < b.right && p.x + W > b.left && p.y < b.bottom && p.y + H > b.top;

describe('placeHint', () => {
  it('sits below and right of the cursor when nothing is in the way', () => {
    expect(placeHint({ x: 700, y: 400 }, W, H, true, [deckBar, sidebar], VW, VH)).toEqual({ x: 716, y: 422 });
  });

  it('keeps clear of the deck bar and the library', () => {
    const p = placeHint({ x: 310, y: 500 }, W, H, true, [deckBar, sidebar], VW, VH);
    expect(overlaps(p, deckBar)).toBe(false);
    expect(overlaps(p, sidebar)).toBe(false);
  });

  it('flips above the cursor near a control below it', () => {
    const dock = { left: 600, top: 430, right: 1000, bottom: 480 };
    expect(placeHint({ x: 700, y: 400 }, W, H, true, [dock], VW, VH)).toEqual({ x: 716, y: 350 });
  });

  it('stays inside the screen and under the top bar', () => {
    const p = placeHint({ x: 1430, y: 10 }, W, H, true, [], VW, VH);
    expect(p.x + W).toBeLessThanOrEqual(VW - 8);
    expect(p.y).toBeGreaterThanOrEqual(64);
  });

  it('places an anchored hint at its anchor', () => {
    expect(placeHint({ x: 1240, y: 544 }, W, H, false, [], VW, VH)).toEqual({ x: 1240, y: 544 });
  });
});
