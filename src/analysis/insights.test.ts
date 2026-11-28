import { describe, expect, it } from 'vitest';
import { sampleSite } from '../data/sampleSite';
import type { ClimateSummary } from '../core/types';
import { siteInsights } from './insights';

const climate: ClimateSummary = { source: 'test', fetched: '2026-01-01', tempMeanC: 7.4, heatingDegreeDays: 3400, snowDays: 40, stormDays: 3, radiationKWhM2: 950, windRose: [] };

describe('siteInsights', () => {
  it('derives cards from the sample site', () => {
    const cards = siteInsights(sampleSite());
    expect(cards.length).toBeGreaterThan(3);
    expect(cards.length).toBeLessThanOrEqual(8);
    expect(new Set(cards.map(c => c.id)).size).toBe(cards.length);
    for (const c of cards) {
      expect(c.headline.split(/\s+/).length).toBeLessThanOrEqual(6);
      expect(c.detail).toMatch(/\d/);
      expect(c.assumption.length).toBeGreaterThan(10);
    }
    const ids = cards.map(c => c.id);
    expect(ids).toContain('vehicle-km');
    expect(ids).toContain('daylight');
  });
  it('omits climate cards without climate and adds them with it', () => {
    const p = sampleSite();
    expect(siteInsights(p).some(c => c.id === 'heating' || c.id === 'solar')).toBe(false);
    const q = { ...p, site: { ...p.site, location: { ...p.site.location!, climate } } };
    expect(siteInsights(q).map(c => c.id)).toContain('solar');
  });
  it('is empty without location or flows', () => {
    const p = sampleSite();
    expect(siteInsights({ ...p, site: { ...p.site, flows: [], location: undefined } })).toEqual([]);
  });
  it('flags a dark morning start in Nordic winter', () => {
    const d = siteInsights(sampleSite()).find(c => c.id === 'daylight')!;
    expect(d.headline).toMatch(/darkness/);
  });
});
