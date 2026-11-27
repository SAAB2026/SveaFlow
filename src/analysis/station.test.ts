import { describe, it, expect } from 'vitest';
import { sampleWorkshop } from '../data/sampleWorkshop';
import { stationLoad, bottleneck, taktMinutes } from './station';

describe('station', () => {
  const p = sampleWorkshop();
  it('computes load for M1', () => {
    const l = stationLoad(p, 'it_m1')!;
    expect(l.minutesPerDay).toBe(176);
    expect(l.utilisation).toBeCloseTo(176 / 450 / l.operators, 5);
  });
  it('sums multiple flows at one station', () => {
    expect(stationLoad(p, 'it_a5')!.minutesPerDay).toBe(120);
  });
  it('returns null for unused items', () => {
    expect(stationLoad(p, 'nope')).toBeNull();
  });
  it('finds the bottleneck', () => {
    const b = bottleneck(p)!;
    for (const f of p.flows) for (const s of f.steps) expect(stationLoad(p, s.itemId)!.utilisation).toBeLessThanOrEqual(b.utilisation + 1e-9);
  });
  it('takt', () => { expect(taktMinutes(p)).toBeCloseTo(450 / 8); });
});
