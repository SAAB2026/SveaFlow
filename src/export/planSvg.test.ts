import { describe, it, expect } from 'vitest';
import { planSvg } from './planSvg';
import { sampleWorkshop } from '../data/sampleWorkshop';
import { scheduleCsv } from './schedule';

describe('planSvg', () => {
  it('contains overall dimensions', () => {
    const svg = planSvg(sampleWorkshop());
    expect(svg).toContain('22 000');
    expect(svg).toContain('13 000');
    expect(svg).toContain('Scale 1:100 on A3');
  });
  it('csv has header and rows', () => {
    const p = sampleWorkshop();
    expect(scheduleCsv(p).trim().split('\n').length).toBe(p.items.length + 1);
  });
});

import { sitePlanSvg } from './sitePlanSvg';
import { siteScheduleRows } from './schedule';
import { sampleSite } from '../data/sampleSite';
import { resolvedBuildings } from '../core/site';

describe('site plan', () => {
  it('names every building, has a north arrow, schedules all buildings', () => {
    const p = sampleSite();
    const svg = sitePlanSvg(p);
    for (const b of p.buildings) expect(svg).toContain(b.name.replace(/&/g, '&amp;'));
    expect(svg).toContain('data-north');
    const total = resolvedBuildings(p).reduce((n, b) => n + b.doc.items.length, 0);
    expect(siteScheduleRows(p).length).toBe(total);
  });
});
