import { describe, expect, it } from 'vitest';
import type { Project } from '../../core/types';
import { insideItem, spotFree } from './space';

// A 20 x 12 m hall with a dividing wall at x = 10 (door from y = 5 to 7), a bench, a tall machine and a crane.
const project = {
  hall: {
    width: 20, depth: 12, height: 6,
    walls: [{ id: 'w', a: { x: 10, y: 0 }, b: { x: 10, y: 12 }, thickness: 0.2, height: 4 }],
    openings: [{ id: 'o', kind: 'door', name: 'Door', a: { x: 10, y: 5 }, b: { x: 10, y: 7 }, height: 2.1 }],
  },
  items: [
    { id: 'b', position: { x: 4, y: 3 }, rotation: 0, elevation: 0, size: { w: 2, d: 1, h: 0.9 } },
    { id: 'm', position: { x: 4, y: 8 }, rotation: 0, elevation: 0, size: { w: 1.5, d: 1.5, h: 2.2 } },
    { id: 'crane', position: { x: 6, y: 6 }, rotation: 0, elevation: 4, size: { w: 1, d: 1, h: 0.5 } },
  ],
} as unknown as Project;

describe('companion free floor', () => {
  const eye = { x: 1, y: 6 };

  it('accepts open floor in view', () => {
    expect(spotFree(project, false, eye, { x: 7, y: 6 })).toBe(true);
  });

  it('rejects standing in or right beside equipment', () => {
    expect(spotFree(project, false, eye, { x: 4, y: 3 })).toBe(false);
    expect(spotFree(project, false, eye, { x: 5.2, y: 3 })).toBe(false);
  });

  it('lets him stand under equipment hung overhead', () => {
    expect(spotFree(project, false, eye, { x: 6, y: 6 })).toBe(true);
  });

  it('rejects spots outside the hall, on a wall, or hidden behind it', () => {
    expect(spotFree(project, false, eye, { x: -1, y: 6 })).toBe(false);
    expect(spotFree(project, false, eye, { x: 10, y: 2 })).toBe(false);
    expect(spotFree(project, false, { x: 8, y: 2 }, { x: 12, y: 2 })).toBe(false);
  });

  it('sees through a doorway', () => {
    expect(spotFree(project, false, { x: 8, y: 6 }, { x: 12.5, y: 6 })).toBe(true);
  });

  it('rejects spots hidden behind a tall machine but not behind a low bench', () => {
    expect(spotFree(project, false, { x: 4, y: 10.5 }, { x: 4, y: 5.5 })).toBe(false);
    expect(spotFree(project, false, { x: 4, y: 0.6 }, { x: 4, y: 5.2 })).toBe(true);
  });

  it('knows when he is passing through equipment', () => {
    expect(insideItem(project, false, { x: 4, y: 3 })).toBe(true);
    expect(insideItem(project, false, { x: 7, y: 6 })).toBe(false);
  });
});
