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
