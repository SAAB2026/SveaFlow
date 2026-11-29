import { describe, it, expect } from 'vitest';
import { sampleSite } from './sampleSite';
import { PRESETS } from './presets';

// Work saved in the browser is stored by project id: two copies of the same built-in content must never share one.
describe('fresh copies of built-in content', () => {
  it('every sample copy has its own id', () => {
    const a = sampleSite(), b = sampleSite();
    expect(a.id).not.toBe(b.id);
    expect(a.id.startsWith('site-aerostructures-')).toBe(true);
  });
  it('every preset copy has its own id', () => {
    for (const p of PRESETS) expect(p.build().id, p.id).not.toBe(p.build().id);
  });
});
