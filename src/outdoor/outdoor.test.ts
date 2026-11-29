import { beforeEach, describe, expect, it } from 'vitest';
import { useStore } from '../core/store';
import { polysOverlap, pointInPoly } from '../core/geometry';
import { buildingFootprint, resolvedBuildings } from '../core/site';
import { getPreset } from '../data/presets';
import { parseProject, serialize } from '../services/persist';
import { findOutdoorAsset, kindOf } from './assets';
import { checker, polyToPath } from './checks';
import { cleanObjects, makeObject, nextTags, objectFootprint, objectsOf } from './objects';
import { findAreas } from './layout';
import { outdoorSummary, placeOutdoor, wantsOutdoor } from './pilot';

const airfield = () => getPreset('airfield')!.build();
const project = () => useStore.getState().project;
const el = (id: string) => project().site.elements.find(e => e.id === id)!;

beforeEach(() => useStore.getState().load(airfield()));

describe('outdoor assets', () => {
  it('finds assets by name, id and everyday words', () => {
    expect(findOutdoorAsset('jets')?.id).toBe('fighter-complete');
    expect(findOutdoorAsset('aircraft tug')?.id).toBe('aircraft-tug');
    expect(findOutdoorAsset('fuel truck')?.id).toBe('fuel-bowser');
    expect(findOutdoorAsset('trucks')?.id).toBe('truck');
    expect(findOutdoorAsset('40 ft containers')?.id).toBe('container-40');
    expect(findOutdoorAsset('bilar')?.id).toBe('car');
    expect(findOutdoorAsset('Car')?.id).toBe('car');
    expect(findOutdoorAsset('unicorn')).toBeUndefined();
    expect(kindOf(findOutdoorAsset('van')!)).toBe('car');
  });

  it('numbers tags after the highest one', () => {
    expect(nextTags([{ label: 'AC2' }, { label: 'AC7' }, { label: 'P1' }], 'AC', 2)).toEqual(['AC8', 'AC9']);
  });
});

describe('placing outdoors for the pilot', () => {
  it('parks 12 aircraft on the apron stands as one undo step', () => {
    const r = placeOutdoor({ asset: 'Aircraft, complete', count: 12, area: 'apron' });
    expect(r.ok).toBe(true);
    expect(r.partial).toBeFalsy();
    expect(r.result!.length).toBeLessThanOrEqual(800);
    const objs = objectsOf(project().site);
    expect(objs).toHaveLength(12);
    const apron = el('e_apron').polygon!;
    for (const o of objs) expect(objectFootprint(o).every(q => pointInPoly(q, apron))).toBe(true);
    for (let i = 0; i < objs.length; i++) for (let j = i + 1; j < objs.length; j++) {
      expect(polysOverlap(objectFootprint(objs[i]), objectFootprint(objs[j]))).toBe(false);
    }
    expect(useStore.getState().pastLabels.at(-1)).toBe('Place 12 × Aircraft, complete');
    useStore.getState().undo();
    expect(objectsOf(project().site)).toHaveLength(0);
  });

  it('puts 40 cars in the painted bays of the crew parking', () => {
    const r = placeOutdoor({ asset: 'cars', count: 40, area: 'Crew parking' });
    expect(r.ok).toBe(true);
    const objs = objectsOf(project().site);
    expect(objs).toHaveLength(40);
    const lot = el('e_parking').polygon!;
    for (const o of objs) {
      expect(pointInPoly(o.position, lot)).toBe(true);
      // Nose to the aisle: every car stands across the lot's long side.
      expect(o.rotation % 180).toBe(0);
    }
    expect(new Set(objs.map(o => o.label)).size).toBe(40);
    expect(outdoorSummary(project())).toContain('40 cars on Crew parking');
  });

  it('fills what fits and says why the rest did not', () => {
    const r = placeOutdoor({ asset: 'jets', count: 500, area: 'Flight line' });
    expect(r.ok).toBe(true);
    expect(r.partial).toBe(true);
    const n = objectsOf(project().site).length;
    expect(n).toBeGreaterThan(12);
    expect(n).toBeLessThan(500);
    expect(r.result).toMatch(/did not fit/);
  });

  it('keeps runways, roads and buildings clear on open ground', () => {
    const r = placeOutdoor({ asset: 'trucks', count: 30, near: 'Maintenance hangar' });
    expect(r.ok).toBe(true);
    const p = project();
    const runway = el('e_runway');
    const roads = p.site.elements.filter(e => e.kind === 'road' || e.kind === 'walkway');
    const blds = resolvedBuildings(p).map(buildingFootprint);
    for (const o of objectsOf(p.site)) {
      const fp = objectFootprint(o);
      expect(polyToPath(fp, runway.path!)).toBeGreaterThan(runway.width! / 2);
      for (const rd of roads) expect(polyToPath(fp, rd.path!)).toBeGreaterThanOrEqual((rd.width ?? 6) / 2);
      for (const b of blds) expect(polysOverlap(fp, b)).toBe(false);
    }
  });

  it('places on a runway only when asked for it by name', () => {
    const fp = objectFootprint(makeObject(findOutdoorAsset('jets')!, { x: 500, y: 70 }, 90));
    expect(checker(project()).issue(fp)).toBe('runway');
    expect(checker(project(), { allow: ['e_runway'] }).issue(fp)).toBeNull();
  });

  it('lines aircraft up along a named taxiway', () => {
    const r = placeOutdoor({ asset: 'jets', count: 3, area: 'Taxiway A' });
    expect(r.ok).toBe(true);
    for (const o of objectsOf(project().site)) expect(Math.abs(o.position.y - 190)).toBeLessThan(1);
  });

  it('refuses an unknown area or asset with the reason', () => {
    expect(placeOutdoor({ asset: 'cars', count: 2, area: 'Moon base' }).ok).toBe(false);
    expect(placeOutdoor({ asset: 'unicorn', count: 2 }).ok).toBe(false);
    expect(objectsOf(project().site)).toHaveLength(0);
  });

  it('goes to the asset’s home area when none is given', () => {
    placeOutdoor({ asset: 'containers', count: 6 });
    const yards = findAreas(project(), 'yard').areas.map(a => a.el.polygon!);
    for (const o of objectsOf(project().site)) expect(yards.some(y => pointInPoly(o.position, y))).toBe(true);
  });

  it('stages ground equipment on the hard standing closest to a hangar', () => {
    const r = placeOutdoor({ asset: 'ground power unit', count: 3, near: 'Maintenance hangar' });
    expect(r.text).toMatch(/^3 ground power units in Hangar apron\. Room for \d+ more\.$/);
    expect(placeOutdoor({ asset: 'Container 40 ft', count: 2, area: 'Fuel farm' }).text).toMatch(/^2 containers 40 ft in Fuel farm/);
  });

  it('tells outdoor requests from building ones', () => {
    const p = project();
    expect(wantsOutdoor({ building: 'site' }, p)).toBe(true);
    expect(wantsOutdoor({ near: 'Crew parking' }, p)).toBe(true);
    expect(wantsOutdoor({ near: 'apron' }, p)).toBe(true);
    expect(wantsOutdoor({ building: 'Maintenance hangar' }, p)).toBe(false);
  });
});

describe('files', () => {
  it('keeps complete objects, drops broken ones and opens old files unchanged', () => {
    placeOutdoor({ asset: 'cars', count: 3, area: 'parking' });
    const back = parseProject(serialize(project()));
    expect(objectsOf(back.site)).toEqual(objectsOf(project().site));
    expect(cleanObjects([{ id: 'x', assetId: 'car', position: { x: 1 }, size: { w: 1, d: 1, h: 1 } }, 'junk'])).toEqual([]);
    const old = airfield();
    expect(parseProject(serialize(old)).site.objects).toBeUndefined();
  });
});

describe('layouts on other sites', () => {
  it('backs trucks onto the loading docks', () => {
    useStore.getState().load(getPreset('campus')!.build());
    const r = placeOutdoor({ asset: 'trucks', count: 4, area: 'docks' });
    expect(r.ok).toBe(true);
    const objs = objectsOf(project().site);
    expect(objs).toHaveLength(4);
    const blds = resolvedBuildings(project()).map(buildingFootprint);
    for (const o of objs) {
      expect(blds.some(b => polysOverlap(objectFootprint(o), b))).toBe(false);
      // The rear sits at a wall: the footprint grown by a metre touches a building.
      expect(blds.some(b => polysOverlap(objectFootprint(o, 1), b))).toBe(true);
    }
  });

  it('packs containers in pairs of rows with aisles between them', () => {
    const r = placeOutdoor({ asset: 'Container 20 ft', arrange: 'fill', area: 'Hangar apron' });
    expect(r.ok).toBe(true);
    const objs = objectsOf(project().site);
    expect(objs.length).toBeGreaterThan(20);
    const ys = [...new Set(objs.map(o => Math.round(o.position.y * 10) / 10))].sort((a, b) => a - b);
    expect(ys.length).toBeGreaterThanOrEqual(2);
    for (const o of objs) expect(o.rotation % 180).toBe(90);
  });
});
