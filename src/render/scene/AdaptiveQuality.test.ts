import { describe, expect, it } from 'vitest';
import { dprRange, nextStep, STEPS } from './AdaptiveQuality';

describe('adaptive quality', () => {
  it('keeps the full range at the top step', () => {
    expect(dprRange(0)).toEqual([1, 1.5]);
  });

  it('ignores a single slow window, steps down on two', () => {
    const run = { slow: 0, fast: 0 };
    expect(nextStep(0, 30, run)).toBe(0);
    expect(nextStep(0, 30, run)).toBe(1);
  });

  it('never steps past the lowest step', () => {
    const run = { slow: 5, fast: 0 };
    expect(nextStep(STEPS.length - 1, 50, run)).toBe(STEPS.length - 1);
  });

  it('a 60 Hz frame time holds the step, clear headroom steps back up', () => {
    const run = { slow: 0, fast: 0 };
    for (let i = 0; i < 5; i++) expect(nextStep(2, 16.7, run)).toBe(2);
    expect(nextStep(2, 8, run)).toBe(2);
    expect(nextStep(2, 8, run)).toBe(2);
    expect(nextStep(2, 8, run)).toBe(1);
  });
});
