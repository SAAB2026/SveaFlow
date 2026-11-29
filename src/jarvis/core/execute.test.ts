import { beforeEach, describe, expect, it } from 'vitest';
import { useStore } from '../../core/store';
import { findConflicts } from '../../analysis/checks';
import { resolvedBuildings, enterBuilding } from '../../core/site';
import { levelCount, levelOf } from '../../core/levels';
import { sampleWorkshopProject } from '../../data/sampleWorkshop';
import { sampleSite } from '../../data/sampleSite';
import type { Project } from '../../core/types';
import { useJarvis } from '../contract';
import { execute, RESULT_MAX } from './execute';
import { answer } from './act';
import { bottleneck } from '../../analysis/station';

// The executor against the live store: real planner, real ops, labelled history entries.

beforeEach(() => {
  useStore.getState().load(sampleWorkshopProject());
  useStore.setState({ view: 'plan', selection: [], hover: null });
  useJarvis.getState().set({ gesture: 'idle', target: null });
});

const st = () => useStore.getState();
const errorsOf = (id: string) => findConflicts(st().project).filter(c => c.ids.includes(id) && c.severity === 'error').length;

describe('execute', () => {
  it('places a library item near a target through the planner, with a Pilot label', async () => {
    const before = st().project.items.length;
    const r = await execute({ name: 'place', input: { asset: 'workbench', near: 'M4', why: 'Bench by the saw' } });
    expect(r.ok).toBe(true);
    expect(r.line).toBe('Workbench placed.');
    expect(st().project.items.length).toBe(before + 1);
    expect(st().pastLabels.at(-1)).toBe('Pilot: place workbench');
    const added = st().project.items.at(-1)!;
    expect(errorsOf(added.id)).toBe(0);
    expect(useJarvis.getState().gesture).toBe('nod');
    expect(useJarvis.getState().target).toEqual(added.position);
  });

  it('refuses a catalogue match that only shares a small word with the request', async () => {
    const before = st().project.items.length;
    const r = await execute({ name: 'place', input: { asset: 'crane on the roof', why: 'Crane' } });
    expect(r.ok).toBe(false);
    expect(r.line).toBe('Not in the catalogue.');
    expect(st().project.items.length).toBe(before);
  });

  it('runs a counted command phrase as placements, only where nothing turns Tight', async () => {
    const before = st().project.items.length;
    const r = await execute({ name: 'command', input: { phrase: 'fit two workbenches near storage without reducing the corridor', why: 'Benches' } });
    expect(r.ok).toBe(true);
    expect(r.edit).toBe(true);
    const n = st().project.items.length - before;
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThanOrEqual(2);
    if (n < 2) expect(r.line).toMatch(/^Placed 1 of 2\. ([A-Z][a-z ]+ full|No more room by \w+)\.$/);
  });

  it('places at a plan point', async () => {
    const r = await execute({ name: 'place', input: { asset: 'cabinet', at: { x: 8, y: 10.5 }, why: 'Cabinet there' } });
    expect(r.ok).toBe(true);
    const added = st().project.items.at(-1)!;
    expect(Math.hypot(added.position.x - 8, added.position.y - 10.5)).toBeLessThan(4);
  });

  it('moves by dx/dy and refuses a move into a wall', async () => {
    const ok = await execute({ name: 'move', input: { target: 'A5', dy: 0.5, why: 'Make room' } });
    expect(ok.ok).toBe(true);
    expect(st().project.items.find(i => i.id === 'it_a5')!.position.y).toBeCloseTo(9.375, 3);
    expect(st().pastLabels.at(-1)).toBe('Pilot: move A5');
    const bad = await execute({ name: 'move', input: { target: 'M1', dx: -5, why: 'Test' } });
    expect(bad.ok).toBe(false);
    expect(useJarvis.getState().gesture).toBe('shake');
  });

  it('moves next to a named item and turns', async () => {
    const r = await execute({ name: 'move', input: { target: 'A2', to: 'A3', why: 'Closer' } });
    expect(r.ok).toBe(true);
    expect(st().pastLabels.at(-1)).toBe('Pilot: move A2');
    const t = await execute({ name: 'move', input: { target: 'M4', rotation: 90, why: 'Turn' } });
    expect(t.ok).toBe(true);
    expect(st().pastLabels.at(-1)).toBe('Pilot: rotate M4');
  });

  it('removes by tag and drops its flow steps', async () => {
    const r = await execute({ name: 'remove', input: { target: 'P3', why: 'Unused' } });
    expect(r.ok).toBe(true);
    expect(st().project.items.some(i => i.id === 'it_p3')).toBe(false);
    expect(st().project.flows.every(f => f.steps.every(s => s.itemId !== 'it_p3'))).toBe(true);
    expect(st().pastLabels.at(-1)).toBe('Pilot: remove P3');
  });

  it('runs app commands through the same path as the reflex', async () => {
    const r = await execute({ name: 'command', input: { phrase: 'move M4 1 m left', why: 'Nudge' } });
    expect(r.ok).toBe(true);
    expect(st().project.items.find(i => i.id === 'it_m4')!.position.x).toBeCloseTo(7.175, 3);
    const v = await execute({ name: 'command', input: { phrase: 'plan view', why: 'Overview' } });
    expect(v).toMatchObject({ ok: true, line: 'Plan view.' });
    const u = await execute({ name: 'command', input: { phrase: 'undo', why: 'Back' } });
    expect(u.ok).toBe(true);
    expect(st().project.items.find(i => i.id === 'it_m4')!.position.x).toBeCloseTo(8.175, 3);
  });

  it('focuses an item and points at it', async () => {
    const r = await execute({ name: 'focus', input: { target: 'M9', why: 'Show compressor' } });
    expect(r.ok).toBe(true);
    expect(st().focus).toMatchObject({ kind: 'item', id: 'it_m9' });
    expect(useJarvis.getState()).toMatchObject({ gesture: 'point', target: { x: 19.676, y: 5.6 } });
  });

  it('fails cleanly on unknown names and tools', async () => {
    expect((await execute({ name: 'remove', input: { target: 'Z99' } })).ok).toBe(false);
    expect((await execute({ name: 'place', input: { asset: 'spaceship' } })).ok).toBe(false);
    expect((await execute({ name: 'fly', input: {} })).ok).toBe(false);
  });
});

// ---- results for the loop, buildings, bulk edits and inspection ----

const building = (name: string) => resolvedBuildings(st().project).find(b => b.name === name)!;
/** A building's items as they stand now, whichever building is open. */
const itemsIn = (name: string) => building(name).doc.items;
const onSite = () => { useStore.getState().load(sampleSite()); useStore.setState({ view: 'site', selection: [], hover: null }); };
const errorsIn = (p: Project) => findConflicts(p).filter(c => c.severity === 'error').length;

describe('results', () => {
  it('gives every call a compact account of what changed, and failures with the reason', async () => {
    const r = await execute({ name: 'place', input: { asset: 'workbench', count: 3, arrange: 'wall', side: 'north', why: 'Benches' } });
    expect(r.ok).toBe(true);
    expect(r.result!.length).toBeLessThanOrEqual(RESULT_MAX);
    expect(r.result).toMatch(/Workbench/);
    expect(r.result).toMatch(/Changes: .*\+/);
    expect(r.result).toMatch(/\d+(\.\d)?,\d+(\.\d)?/);
    const bad = await execute({ name: 'remove', input: { targets: ['Z99'], why: 'x' } });
    expect(bad.ok).toBe(false);
    expect(bad.result).toMatch(/^Failed: Nothing called Z99/);
    const unknown = await execute({ name: 'fly', input: {} });
    expect(unknown.result).toMatch(/No tool named fly/);
    const junk = await execute({ name: 'place', input: { asset: 42 as unknown as string, count: 'many' as unknown as number } });
    expect(junk.ok).toBe(false);
    expect(typeof junk.result).toBe('string');
  });

  it('reports undo with what was taken back', async () => {
    await execute({ name: 'place', input: { asset: 'cabinet', why: 'Cabinet' } });
    const u = await execute({ name: 'undo', input: { steps: 1, why: 'Back' } });
    expect(u.result).toMatch(/Undid place cabinet/);
    expect(u.result).toMatch(/-V\d+/);
  });

  it('returns a failed result instead of throwing when the script runtime cannot start here', async () => {
    const r = await execute({ name: 'script', input: { code: 'log(1)', why: 'Script' } });
    expect(typeof r.result).toBe('string');
    expect(r.ok).toBe(false);
  });
});

describe('placing where it was asked, as the audit saw it', () => {
  it('"six workbenches along the north wall" in the busy workshop: against the wall, nothing turns Tight, says the wall is full', async () => {
    onSite();
    useStore.setState({ view: 'plan' });
    const p0 = st().project;
    const tight0 = new Set(findConflicts(p0).map(c => c.id));
    const r = await execute({ name: 'place', input: { asset: 'workbench', count: 6, arrange: 'wall', side: 'north', why: 'Benches' } });
    expect(r.ok).toBe(true);
    expect(r.line).toMatch(/North wall full\./);
    expect(r.partial).toBe(true);
    const fresh = st().project.items.filter(i => !p0.items.some(o => o.id === i.id));
    expect(fresh.length).toBeLessThan(6);
    const added = findConflicts(st().project).filter(c => !tight0.has(c.id));
    expect(added.filter(c => c.severity === 'error')).toEqual([]);
    // No existing machine turns Tight: no new item stands in anyone's access zone.
    expect(added.filter(c => c.kind === 'clearance' && fresh.some(f => f.id === c.ids[1]) && !fresh.some(f => f.id === c.ids[0]))).toEqual([]);
  });
});

describe('the local bottleneck answer, in words like the score card', () => {
  const withLoad = async (factor: number) => {
    const p = sampleWorkshopProject();
    useStore.getState().load({ ...p, flows: p.flows.map(f => ({ ...f, batchesPerDay: Math.max(1, Math.round(f.batchesPerDay * factor)) })) });
    const u = bottleneck(st().project)!.utilisation;
    return { u, line: (await answer('bottleneck')).line };
  };

  it('has room under 85%, is tight up to 100% and a bottleneck beyond, without a raw percentage', async () => {
    const low = await withLoad(1);
    expect(low.u).toBeLessThan(0.85);
    expect(low.line).toBe('No bottleneck. M1 is the busiest and has room.');
    let f = 0.9 / low.u;
    let mid = await withLoad(f);
    for (let k = 0; k < 6 && (mid.u < 0.85 || mid.u > 1); k++) { f *= 0.92 / mid.u; mid = await withLoad(f); }
    expect(mid.u).toBeGreaterThanOrEqual(0.85);
    expect(mid.u).toBeLessThanOrEqual(1);
    expect(mid.line).toMatch(/^[A-Z]+\d+ is tight\.$/);
    const high = await withLoad(4 / low.u);
    expect(high.u).toBeGreaterThan(1);
    expect(high.line).toMatch(/^[A-Z]+\d+ is the bottleneck\.$/);
    for (const l of [low.line, mid.line, high.line]) expect(l).not.toMatch(/\d+ ?(%|percent)/);
  });
});

describe('moving several items', () => {
  it('moves the benches just placed 2 m east as one rigid set, ignoring overlaps among themselves', async () => {
    onSite();
    await execute({ name: 'building', input: { action: 'create', kind: 'utility', name: 'Bench hall', why: 'Hall' } });
    await execute({ name: 'building', input: { action: 'enter', name: 'Bench hall', why: 'Inside' } });
    useStore.setState({ view: 'plan' });
    const placed = await execute({ name: 'place', input: { asset: 'workbench', count: 4, arrange: 'wall', side: 'north', why: 'Benches' } });
    expect(placed.ok).toBe(true);
    const ids = [...st().selection];
    expect(ids).toHaveLength(4);
    const before = new Map(st().project.items.filter(i => ids.includes(i.id)).map(i => [i.id, { ...i.position }]));
    const steps = st().past.length;
    const r = await execute({ name: 'move', input: { target: 'them', dx: 2, why: 'Shift east' } });
    expect(r.ok, r.result).toBe(true);
    expect(st().past.length).toBe(steps + 1);
    for (const id of ids) {
      const it = st().project.items.find(i => i.id === id)!;
      expect(it.position.x).toBeCloseTo(before.get(id)!.x + 2, 3);
      expect(it.position.y).toBeCloseTo(before.get(id)!.y, 3);
    }
    expect(r.result).toMatch(/4 items moved 2,0 m as one set/);
    expect(r.result).toMatch(/Changes: Bench hall: moved A\d+ [0-9.]+,[0-9.]+->/);
  });

  it('takes a tag range and refuses a move that runs into something else, naming it', async () => {
    await execute({ name: 'place', input: { asset: 'workbench', count: 3, arrange: 'wall', side: 'north', why: 'Benches' } });
    const tags = st().project.items.filter(i => st().selection.includes(i.id)).map(i => i.label).sort();
    const range = `${tags[0]}-${tags[tags.length - 1].replace(/^[A-Z]+/, '')}`;
    const far = await execute({ name: 'move', input: { target: range, dy: -5, why: 'Into the wall' } });
    expect(far.ok).toBe(false);
    expect(far.result).toMatch(/: outside hall at|would hit/);
    const east = await execute({ name: 'move', input: { target: tags.join(' '), dx: 3, why: 'East' } });
    expect(east.ok).toBe(false);
    expect(east.result).toMatch(/A\d+: across wall at [0-9.]+,[0-9.]+/);
  });
});

describe('buildings', () => {
  beforeEach(onSite);

  it('puts 500 fighter jets in a new parking garage: sized to fit, decks filled, one step each', async () => {
    const before = st().project.buildings.length;
    const c = await execute({ name: 'building', input: { action: 'create', kind: 'parking', name: 'Jet garage', fit_asset: 'Aircraft, complete', fit_count: 500, why: 'Garage for jets' } });
    expect(c.ok).toBe(true);
    expect(st().project.buildings.length).toBe(before + 1);
    const g = building('Jet garage');
    expect(g.kind).toBe('parking');
    expect(levelCount(g.doc.hall)).toBeGreaterThan(1);
    expect(c.result).toMatch(/Jet garage created: parking/);
    expect(c.result).toMatch(/Holds \d+ Aircraft, complete/);
    expect(st().selection).toEqual([`b:${g.id}`]);

    const steps = st().past.length;
    const t = performance.now();
    const r = await execute({ name: 'place', input: { asset: 'fighter jets', count: 500, building: 'Jet garage', why: 'Fill the garage' } });
    expect(performance.now() - t).toBeLessThan(2000);
    expect(r.ok).toBe(true);
    expect(st().past.length).toBe(steps + 1);
    const jets = itemsIn('Jet garage');
    expect(jets).toHaveLength(500);
    expect(new Set(jets.map(i => levelOf(i, g.doc.hall))).size).toBeGreaterThan(1);
    expect(r.result).toMatch(/^500 Aircraft, complete placed in Jet garage on decks 1-\d/);
    expect(r.result).toMatch(/Each deck holds \d+|Decks hold/);
    expect(r.line).toBe('500 aircraft placed.');
    expect(r.partial).toBeFalsy();
    // Open decks still keep the ramp and stair core the garage is drawn with.
    expect(g.doc.zones.map(z => z.name).sort()).toEqual(['Ramp', 'Stairs']);
    // Site view: the open building stays open, the garage is selected and framed.
    expect(st().project.activeBuildingId).toBe('b_workshop');
    expect(st().selection).toEqual([`b:${g.id}`]);
    expect(errorsIn(enterBuilding(st().project, g.id))).toBe(0);

    await execute({ name: 'undo', input: { steps: 1, why: 'Back' } });
    expect(itemsIn('Jet garage')).toHaveLength(0);
  });

  it('places what fits in an existing building and says how many did not and why', async () => {
    await execute({ name: 'building', input: { action: 'create', kind: 'hangar', name: 'Hangar 3', why: 'Hangar' } });
    const r = await execute({ name: 'place', input: { asset: 'Aircraft, complete', count: 40, building: 'Hangar 3', why: 'Jets' } });
    expect(r.ok).toBe(true);
    const n = itemsIn('Hangar 3').length;
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThan(40);
    expect(r.result).toMatch(new RegExp(`^${n} of 40 Aircraft, complete placed in Hangar 3`));
    expect(r.result).toMatch(new RegExp(`${40 - n} did not fit: Hangar 3 full`));
    expect(r.partial).toBe(true);
    expect(r.line).toBe(`Placed ${n} of 40.`);
    const none = await execute({ name: 'place', input: { asset: 'Aircraft, complete', count: 5, building: 'Paint & surface shop', why: 'Jets' } });
    expect(none.ok).toBe(false);
    expect(none.result).toMatch(/No Aircraft, complete fit in Paint & surface shop: no free floor\. A building sized for them/);
  });

  it('switches into the target building when the user is inside another one', async () => {
    useStore.setState({ view: 'orbit' });
    const r = await execute({ name: 'place', input: { asset: 'rack', count: 30, building: 'warehouse', arrange: 'fill', why: 'Racks' } });
    expect(r.ok).toBe(true);
    expect(st().project.activeBuildingId).toBe('b_warehouse');
    expect(r.result).toMatch(/Now inside Warehouse/);
    expect(st().selection.length).toBeGreaterThan(0);
  });

  it('fills one deck when asked, parks cars in the bays and refuses decks that do not exist', async () => {
    await execute({ name: 'building', input: { action: 'create', kind: 'parking', name: 'Car park', levels: 3, why: 'Garage' } });
    const g = building('Car park');
    const r = await execute({ name: 'place', input: { asset: 'car', count: 50, building: 'Car park', level: 2, why: 'Cars upstairs' } });
    expect(r.ok).toBe(true);
    const cars = itemsIn('Car park');
    expect(cars).toHaveLength(50);
    expect(cars.every(i => levelOf(i, g.doc.hall) === 1)).toBe(true);
    expect(r.result).toMatch(/in the bays/);
    expect(errorsIn(enterBuilding(st().project, g.id))).toBe(0);
    const bad = await execute({ name: 'place', input: { asset: 'car', count: 5, building: 'Car park', level: 7, why: 'x' } });
    expect(bad.ok).toBe(false);
    expect(bad.result).toMatch(/Car park has 3 decks/);
  });

  it('builds next to a named thing on a side, then moves, turns, resizes, renames and removes it', async () => {
    const c = await execute({ name: 'building', input: { action: 'create', kind: 'hangar', name: 'Hangar 2', near: 'paint shop', side: 'east', why: 'Hangar' } });
    expect(c.ok).toBe(true);
    const paint = building('Paint & surface shop');
    expect(building('Hangar 2').origin.x).toBeGreaterThanOrEqual(paint.origin.x + paint.doc.hall.width - 1);
    expect(c.result).toMatch(/east of Paint & surface shop/);

    const m = await execute({ name: 'building', input: { action: 'move', name: 'Hangar 2', dx: -1000, why: 'x' } });
    expect(m.ok).toBe(false);
    expect(m.result).toMatch(/would stand on the site edge/);

    const t = await execute({ name: 'building', input: { action: 'rotate', name: 'Hangar 2', angle: 90, why: 'Turn' } });
    expect(t.ok).toBe(true);
    expect(building('Hangar 2').rotation % 180).toBe(90);

    const s = await execute({ name: 'building', input: { action: 'resize', name: 'Hangar 2', w: 50, why: 'Bigger' } });
    expect(s.ok).toBe(true);
    expect(building('Hangar 2').doc.hall.width).toBe(50);

    const n = await execute({ name: 'building', input: { action: 'rename', name: 'Hangar 2', new_name: 'Flight line', why: 'Name' } });
    expect(n.ok).toBe(true);
    expect(n.result).toMatch(/Flight line: renamed from Hangar 2/);

    const count = st().project.buildings.length;
    const x = await execute({ name: 'building', input: { action: 'remove', name: 'Flight line', why: 'Gone' } });
    expect(x.ok).toBe(true);
    expect(st().project.buildings.length).toBe(count - 1);
  });

  it('grows the site when nothing that big fits inside it', async () => {
    const W = st().project.site.width;
    const r = await execute({ name: 'building', input: { action: 'create', kind: 'warehouse', name: 'Mega store', w: 300, d: 200, why: 'Huge' } });
    expect(r.ok).toBe(true);
    expect(st().project.site.width).toBeGreaterThan(W);
    expect(r.result).toMatch(/the site grew to|Site now/);
  });

  it('enters a building', async () => {
    const r = await execute({ name: 'building', input: { action: 'enter', name: 'paint shop', why: 'Inside' } });
    expect(r.ok).toBe(true);
    expect(st().project.activeBuildingId).toBe('b_paint');
  });
});

describe('bulk', () => {
  beforeEach(onSite);

  it('removes every match in another building as one step that one undo restores', async () => {
    await execute({ name: 'building', input: { action: 'create', kind: 'hangar', name: 'Jet hangar', fit_asset: 'jets', fit_count: 60, why: 'Hangar' } });
    await execute({ name: 'place', input: { asset: 'jets', count: 60, building: 'Jet hangar', why: 'Jets' } });
    expect(itemsIn('Jet hangar')).toHaveLength(60);
    const steps = st().past.length;
    const r = await execute({ name: 'bulk', input: { action: 'remove', where: { asset: 'jets', building: 'jet hangar' }, why: 'No jets' } });
    expect(r.ok).toBe(true);
    expect(st().past.length).toBe(steps + 1);
    expect(itemsIn('Jet hangar')).toHaveLength(0);
    expect(r.result).toMatch(/^60 jets removed in Jet hangar/);
    await execute({ name: 'undo', input: { steps: 1, why: 'Back' } });
    expect(itemsIn('Jet hangar')).toHaveLength(60);
  });

  it('selects, recolours, turns, locks and shifts by filter, keeping locked items and blocked moves in place', async () => {
    const sel = await execute({ name: 'bulk', input: { action: 'select', where: { asset: 'machines' }, why: 'Show machines' } });
    expect(sel.ok).toBe(true);
    const machines = st().project.items.filter(i => st().selection.includes(i.id));
    expect(machines.length).toBeGreaterThan(2);

    const rc = await execute({ name: 'bulk', input: { action: 'recolour', where: { asset: 'machines' }, color: 'red', why: 'Red' } });
    expect(rc.ok).toBe(true);
    expect(machines.every(m => st().project.items.find(i => i.id === m.id)!.color === '#dc2626' || m.locked)).toBe(true);

    await execute({ name: 'bulk', input: { action: 'lock', where: { tags: [machines[0].label] }, why: 'Lock' } });
    const turn = await execute({ name: 'bulk', input: { action: 'rotate', where: { asset: 'machines' }, angle: 180, why: 'Turn' } });
    expect(turn.ok).toBe(true);
    expect(st().project.items.find(i => i.id === machines[0].id)!.rotation).toBe(machines[0].rotation);
    expect(turn.result).toMatch(/1 stayed \(locked\)/);

    const shift = await execute({ name: 'bulk', input: { action: 'move', where: { asset: 'all' }, dx: -50, why: 'Shift' } });
    expect(shift.ok).toBe(false);
    expect(shift.result).toMatch(/leave the hall/);
  });

  it('re-packs matches onto another deck and into another building', async () => {
    await execute({ name: 'building', input: { action: 'create', kind: 'parking', name: 'Deck park', levels: 2, why: 'Garage' } });
    await execute({ name: 'place', input: { asset: 'car', count: 12, building: 'Deck park', why: 'Cars' } });
    const r = await execute({ name: 'bulk', input: { action: 'move', where: { asset: 'cars', building: 'Deck park' }, level: 2, why: 'Upstairs' } });
    expect(r.ok).toBe(true);
    const g = building('Deck park');
    expect(g.doc.items.filter(i => i.assetId === 'car').every(i => levelOf(i, g.doc.hall) === 1)).toBe(true);
    await execute({ name: 'building', input: { action: 'create', kind: 'utility', name: 'Spare hall', why: 'Hall' } });
    const out = await execute({ name: 'bulk', input: { action: 'move', where: { asset: 'cars', building: 'Deck park' }, to: 'Spare hall', why: 'Away' } });
    expect(out.ok).toBe(true);
    expect(building('Deck park').doc.items).toHaveLength(0);
    expect(itemsIn('Spare hall')).toHaveLength(12);
    expect(out.result).toMatch(/Spare hall: \+12 Car/);
  });

  it('needs a filter or a selection, and says where else matches are', async () => {
    const r = await execute({ name: 'bulk', input: { action: 'remove', why: 'x' } });
    expect(r.ok).toBe(false);
    expect(r.result).toMatch(/Give a filter/);
    await execute({ name: 'building', input: { action: 'create', kind: 'utility', name: 'Spare hall', why: 'Hall' } });
    await execute({ name: 'place', input: { asset: 'car', count: 3, building: 'Spare hall', why: 'Cars' } });
    const none = await execute({ name: 'bulk', input: { action: 'remove', where: { asset: 'cars' }, why: 'x' } });
    expect(none.ok).toBe(false);
    expect(none.result).toMatch(/Found in Spare hall \(3\)/);
  });
});

describe('inspect', () => {
  beforeEach(onSite);

  it('counts by building and deck, lists items, measures free floor, capacity, distances, widths and extents', async () => {
    const counts = await execute({ name: 'inspect', input: { what: 'counts', why: 'Count' } });
    expect(counts.ok).toBe(true);
    expect(counts.result).toMatch(/Mechanical workshop: \d+/);
    expect(counts.result).toMatch(/Site: \d+/);
    const items = await execute({ name: 'inspect', input: { what: 'items', where: { tags: ['M4'] }, why: 'Where' } });
    expect(items.result).toMatch(/M4 .* \d+(\.\d)?,\d+(\.\d)?/);
    const free = await execute({ name: 'inspect', input: { what: 'free', where: { building: 'warehouse' }, asset: 'rack', why: 'Room' } });
    expect(free.result).toMatch(/m² free/);
    expect(free.result).toMatch(/Room for \d+ more Storage rack/);
    const cap = await execute({ name: 'inspect', input: { what: 'capacity', asset: 'jets', where: { building: 'assembly hall' }, why: 'Fit' } });
    expect(cap.result).toMatch(/Room for \d+ more Aircraft, complete/);
    const d = await execute({ name: 'inspect', input: { what: 'distance', from: 'M1', to: 'M4', why: 'Gap' } });
    expect(d.result).toMatch(/M1 to M4: \d+(\.\d)? m centre to centre, \d+(\.\d)? m clear/);
    const site = await execute({ name: 'inspect', input: { what: 'distance', from: 'warehouse', to: 'paint shop', why: 'Gap' } });
    expect(site.result).toMatch(/Warehouse to Paint & surface shop/);
    const widths = await execute({ name: 'inspect', input: { what: 'widths', why: 'Widths' } });
    expect(widths.result).toMatch(/m clear/);
    const box = await execute({ name: 'inspect', input: { what: 'bbox', where: { asset: 'machines' }, why: 'Extent' } });
    expect(box.result).toMatch(/x \d+(\.\d)?-\d+(\.\d)?, y/);
    expect(st().past.length).toBe(0);
  });

  it('fails cleanly on unknown buildings, zones and decks', async () => {
    const r = await execute({ name: 'inspect', input: { what: 'counts', where: { building: 'moon base' }, why: 'x' } });
    expect(r.result).toMatch(/No building called "moon base". Buildings:/);
    const z = await execute({ name: 'bulk', input: { action: 'select', where: { zone: 'Nowhere' }, why: 'x' } });
    expect(z.ok).toBe(false);
    expect(z.result).toMatch(/No zone called "Nowhere"/);
  });
});
