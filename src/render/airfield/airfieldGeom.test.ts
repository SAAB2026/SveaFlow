import { describe, expect, it } from 'vitest';
import type { SiteElement } from '../../core/types';
import {
  CENTRELINE, HOLD_DIST, LOOP, buildField, centrelineDashes, designation, designations, dirOfBearing, headingOf,
  planSortie, runwayDist, runwayOf, sortiePose,
} from './airfieldGeom';

const runwayAt = (heading: number, length = 2500): SiteElement => {
  const d = dirOfBearing(heading);
  return { id: 'rw', kind: 'runway', width: 45, path: [{ x: 0, y: 0 }, { x: d.x * length, y: d.y * length }] };
};

describe('runway designation', () => {
  it('rounds the heading to tens, opposite end 180° away', () => {
    expect(designation(287)).toBe('29');
    expect(designations(287)).toEqual(['29', '11']);
  });
  it('uses 36 for north and pads single digits', () => {
    expect(designation(2)).toBe('36');
    expect(designation(358)).toBe('36');
    expect(designations(90)).toEqual(['09', '27']);
  });
  it('reads the heading from the centreline (site -y is north)', () => {
    expect(headingOf(0, -1)).toBeCloseTo(0);
    expect(headingOf(1, 0)).toBeCloseTo(90);
    const rw = runwayOf(runwayAt(287))!;
    expect(rw.heading).toBeCloseTo(287, 6);
    expect(rw.labels).toEqual(['29', '11']);
  });
  it('honours a rotated site north', () => {
    expect(headingOf(1, 0, 30)).toBeCloseTo(120);
    expect(designation(headingOf(1, 0, 30))).toBe('12');
  });
});

describe('centreline dashes', () => {
  it('fits 30 m on / 20 m off between the numbers', () => {
    // 2500 m: 2362 m usable -> floor(2382 / 50) = 47 dashes.
    expect(centrelineDashes(2500)).toHaveLength(47);
    expect(centrelineDashes(2000)).toHaveLength(37);
    expect(centrelineDashes(100)).toHaveLength(0);
  });
  it('dashes are 30 m long, 20 m apart and centred', () => {
    const d = centrelineDashes(2500);
    for (const [a, b] of d) expect(b - a).toBeCloseTo(CENTRELINE.on);
    for (let i = 1; i < d.length; i++) expect(d[i][0] - d[i - 1][1]).toBeCloseTo(CENTRELINE.off);
    expect(d[0][0]).toBeCloseTo(2500 - d[d.length - 1][1]);
    expect(d[0][0]).toBeGreaterThanOrEqual(CENTRELINE.start);
  });
});

describe('field and sortie', () => {
  const els: SiteElement[] = [
    { id: 'rw', kind: 'runway', width: 45, path: [{ x: -1200, y: 0 }, { x: 1200, y: 0 }] },
    { id: 'tw', kind: 'taxiway', width: 18, path: [{ x: -1150, y: 0 }, { x: -1150, y: 180 }, { x: 200, y: 180 }] },
    { id: 'ap', kind: 'apron', polygon: [{ x: -100, y: 189 }, { x: 150, y: 189 }, { x: 150, y: 260 }, { x: -100, y: 260 }] },
  ];
  const field = buildField(els)!;

  it('places one holding position line 75 m from the runway', () => {
    expect(field.holds).toHaveLength(1);
    expect(runwayDist(field.runways[0], field.holds[0].p).d).toBeCloseTo(HOLD_DIST, 0);
  });
  it('lays out stands on the apron facing the taxiway', () => {
    expect(field.aprons[0].stands.length).toBeGreaterThan(3);
    expect(field.aprons[0].lane).not.toBeNull();
  });
  it('plans a loop that ends airborne past the far end of the roll', () => {
    const s = planSortie(field)!;
    expect(s).not.toBeNull();
    expect(s.roll.dir.x).toBeGreaterThan(0.99); // takes off along the long remaining length
    const start = sortiePose(s, 0), lifted = sortiePose(s, LOOP - 0.5);
    expect(start.alt).toBe(0);
    expect(lifted.alt).toBeGreaterThan(50);
    expect(lifted.opacity).toBeLessThan(0.2);
  });
});
