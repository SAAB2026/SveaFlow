import { describe, expect, it } from 'vitest';
import type { Building, ClimateSummary, Opening } from '../core/types';
import type { SiteRoute } from '../analysis/siteRoute';
import { sampleSite } from '../data/sampleSite';
import {
  bestGateSide, EXPOSURE_RULE, exposureShare, facadeExposures, funFacts, gateExposure, heatingClass, openingBearing, roofSolarYield,
} from './exposure';

// Synthetic climate: cold wind comes almost only from the west, a little from the north and south.
function westerly(): ClimateSummary {
  const cold = Array.from({ length: 16 }, () => 0.002);
  cold[12] = 0.12; cold[11] = 0.04; cold[13] = 0.04;   // W, WSW, WNW
  cold[0] = 0.03;                                       // N
  cold[8] = 0.01;                                       // S
  const rose = Array.from({ length: 16 }, () => [0.01, 0.03, 0.015, 0.0075]);
  rose[12] = [0.01, 0.05, 0.08, 0.04];
  return {
    source: 'test', fetched: '2026-01-01', tempMeanC: 7.2, heatingDegreeDays: 3900, snowDays: 35, stormDays: 4,
    radiationKWhM2: 1000, windRose: rose, coldWindRose: cold,
  };
}

function building(rotation = 0): Building {
  return {
    id: 'b', name: 'Hall', kind: 'workshop', origin: { x: 10, y: 10 }, rotation, color: '#0b5fff',
    doc: { hall: { width: 40, depth: 20, height: 8, walls: [], openings: [] }, zones: [], items: [], flows: [] },
  };
}

const door = (a: [number, number], b: [number, number]): Opening =>
  ({ id: 'o', kind: 'gate', name: 'Gate', a: { x: a[0], y: a[1] }, b: { x: b[0], y: b[1] }, height: 4 });

const WEST = door([0, 5], [0, 10]);
const EAST = door([40, 10], [40, 5]);
const NORTH = door([10, 0], [15, 0]);
const SOUTH = door([10, 20], [15, 20]);

describe('gateExposure', () => {
  it('finds the outward direction of each wall', () => {
    const b = building();
    expect(openingBearing(WEST, b)).toBeCloseTo(270, 6);
    expect(openingBearing(EAST, b)).toBeCloseTo(90, 6);
    expect(openingBearing(NORTH, b)).toBeCloseTo(0, 6);
    expect(openingBearing(SOUTH, b)).toBeCloseTo(180, 6);
  });

  it('classifies a westerly climate', () => {
    const c = westerly(), b = building();
    expect(gateExposure(WEST, b, c)).toBe('blasted');     // about 20% of hours
    expect(gateExposure(NORTH, b, c)).toBe('exposed');    // about 3.6%
    expect(gateExposure(EAST, b, c)).toBe('sheltered');   // about 0.8%
    expect(gateExposure(SOUTH, b, c)).toBe('sheltered');  // about 1.6%
  });

  it('splits the measured Linköping cold-wind rose into sheltered and exposed sides', () => {
    // coldWindRose measured from Open-Meteo hourly data 2021-2025 at 58.41 N, 15.62 E (share of all hours)
    const measured = [0.34, 0.19, 0.16, 0.22, 0.19, 0.08, 0.17, 0.18, 0.3, 0.35, 0.67, 0.95, 1.08, 0.5, 0.58, 0.34].map(v => v / 100);
    const c = { ...westerly(), coldWindRose: measured };
    const b = building();
    expect(exposureShare(0, c)).toBeCloseTo(0.0124, 4);
    expect(exposureShare(270, c)).toBeCloseTo(0.03155, 5);
    expect(gateExposure(NORTH, b, c)).toBe('sheltered');
    expect(gateExposure(EAST, b, c)).toBe('sheltered');
    expect(gateExposure(SOUTH, b, c)).toBe('sheltered');
    expect(gateExposure(WEST, b, c)).toBe('exposed');
    expect(EXPOSURE_RULE).toContain('2%');
  });

  it('weights sectors by overlap with the ±45° window', () => {
    const c = westerly();
    // W window: W, WSW, WNW fully, SW and NW (exactly 45° off) half
    expect(exposureShare(270, c)).toBeCloseTo(0.12 + 0.04 + 0.04 + 0.5 * 0.002 * 2, 9);
  });

  it('reads uniform moderate cold wind as exposed everywhere', () => {
    const c = { ...westerly(), coldWindRose: Array.from({ length: 16 }, () => 0.008) }; // 3.2% per facade
    const b = building();
    for (const o of [WEST, EAST, NORTH, SOUTH]) expect(gateExposure(o, b, c)).toBe('exposed');
  });

  it('follows building rotation and site north', () => {
    const c = westerly();
    // rotated 90° CCW: the local west wall now faces south
    expect(openingBearing(WEST, building(90))).toBeCloseTo(180, 6);
    expect(gateExposure(WEST, building(90), c)).toBe('sheltered');
    // site rotated so +x points north: the local north wall (site -y) faces west
    expect(openingBearing(NORTH, building(), 90)).toBeCloseTo(270, 6);
    expect(gateExposure(NORTH, building(), c, 90)).toBe('blasted');
  });

  it('falls back to all windy hours without cold-hour data', () => {
    const c = { ...westerly(), coldWindRose: undefined };
    expect(gateExposure(WEST, building(), c)).toBe('blasted');
  });
});

describe('bestGateSide', () => {
  it('picks the calmest facade', () => {
    const best = bestGateSide(building(), westerly());
    expect(best.side).toBe('right');
    expect(best.compass).toBe('E');
    expect(best.exposure).toBe('sheltered');
    const all = facadeExposures(building(), westerly());
    expect(all.find(f => f.side === 'left')!.exposure).toBe('blasted');
  });
  it('accounts for rotation', () => {
    // rotated 90° CCW: local top faces west, local bottom faces east
    expect(bestGateSide(building(90), westerly()).side).toBe('bottom');
  });
});

describe('roof solar and heating', () => {
  it('computes the roof estimate from area and radiation', () => {
    const y = roofSolarYield(building(), westerly());
    expect(y.roofM2).toBe(800);
    expect(y.kWhYear).toBeCloseTo(800 * 0.6 * 1000 * 0.21 * 0.8, 6);
    expect(y.class).toBe('good');
  });
  it('classifies heating demand', () => {
    expect(heatingClass({ heatingDegreeDays: 1500 })).toBe('mild');
    expect(heatingClass({ heatingDegreeDays: 3900 })).toBe('cold');
    expect(heatingClass({ heatingDegreeDays: 6200 })).toBe('harsh');
  });
});

describe('funFacts', () => {
  const project = () => {
    const p = sampleSite();
    return { ...p, site: { ...p.site, location: { lat: 58.41, lon: 15.62, name: 'Test', northDeg: 0 } } };
  };
  const route = (mover: SiteRoute['mover'], perDay: number): SiteRoute =>
    ({ flowId: mover, name: mover, mover, color: '#000', path: [], legs: [], length: perDay / 10, blocked: false, perDay, status: 'ok' });

  it('lists categorical facts with numbers kept in details', () => {
    const facts = funFacts(project(), westerly());
    const ids = facts.map(f => f.id);
    expect(ids).toEqual(expect.arrayContaining(['summer-sun', 'winter-sun', 'heating', 'snow', 'wind', 'solar']));
    expect(facts.find(f => f.id === 'heating')!.text).toBe('Cold winters');
    expect(facts.find(f => f.id === 'wind')!.text).toBe('Wind mostly from the W');
    for (const f of facts) expect(f.text).not.toMatch(/\d/);
  });

  it('adds traffic facts only when routes are given', () => {
    expect(funFacts(project(), null).some(f => f.id === 'trucks')).toBe(false);
    // 20 km a day over 250 days = 5000 km a year: around the Earth every 8 years
    const facts = funFacts(project(), null, [route('truck', 20000), route('person', 12000)]);
    expect(facts.find(f => f.id === 'trucks')!.text).toBe('Trucks drive around the Earth every 8 years');
    expect(facts.find(f => f.id === 'walk')).toBeTruthy();
  });

  it('works without a location or climate', () => {
    const p = sampleSite();
    expect(funFacts({ ...p, site: { ...p.site, location: undefined } }, null)).toEqual([]);
  });
});
