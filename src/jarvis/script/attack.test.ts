import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { newQuickJSWASMModuleFromVariant, type QuickJSWASMModule } from 'quickjs-emscripten-core';
import RELEASE_SYNC from '@jitl/quickjs-wasmfile-release-sync';
import { useStore } from '../../core/store';
import { footprint, polysOverlap } from '../../core/geometry';
import { resolvedBuildings } from '../../core/site';
import type { Item, Project } from '../../core/types';
import { sampleSite } from '../../data/sampleSite';
import { newJob, useJarvis } from '../contract';
import { execute } from '../core/execute';
import { runIn } from './sandbox';
import { runScriptWith, type Runner } from './index';
import { plan } from './plan';
import type { Intents } from './protocol';

// The script tool under attack: hostile programs, broken records, cancels and races. Every run either applies
// exactly what passed the checks as one undo step, or applies nothing and says why.

let engine: QuickJSWASMModule;
const node: Runner = (code, snap) => Promise.resolve(runIn(engine, code, snap));
const run = (code: string, why = 'attack') => runScriptWith({ code, why }, node);
const project = () => useStore.getState().project;
const st = () => useStore.getState();

/** Pairs of items on the same floor whose footprints overlap. */
function overlaps(items: Item[]): number {
  let n = 0;
  for (let i = 0; i < items.length; i++)
    for (let j = i + 1; j < items.length; j++)
      if (Math.abs(items[i].elevation - items[j].elevation) < 0.01 && polysOverlap(footprint(items[i]), footprint(items[j]))) n++;
  return n;
}

/** A record as a program would leave it, for driving the host checks directly. */
const record = (r: Partial<Intents>): Intents => ({ buildings: [], places: [], edits: [], zones: [], logs: [], ...r });

beforeAll(async () => { engine = await newQuickJSWASMModuleFromVariant(RELEASE_SYNC); });
beforeEach(() => {
  st().load(sampleSite());
  useStore.setState({ view: 'plan', selection: [] });
  newJob();
});

describe('hostile programs apply nothing and say why', () => {
  const nothing = async (code: string, expectText: RegExp) => {
    const before = project();
    const r = await run(code);
    expect(r.ok).toBe(false);
    expect(r.result).toMatch(expectText);
    expect(r.result).toMatch(/Nothing applied/);
    expect(project()).toBe(before);
    return r;
  };

  it('throws of every kind', async () => {
    await nothing('place("pallet", {x: 2, y: 2});\nthrow 42;', /Error: 42/);
    await nothing('throw null;', /Error.*null/);
    await nothing('throw undefined;', /Error.*undefined/);
    await nothing('throw {code: 7};', /threw \{"code":7\}, not an Error/);
    await nothing('throw "plain text";', /plain text/);
    await nothing('throw new TypeError("bad");', /TypeError: bad/);
  });

  it('a thrown object with a getter that never returns', async () => {
    const r = await nothing('throw { get message() { for (;;) {} }, get stack() { for (;;) {} } };', /./);
    expect(r.result.length).toBeLessThanOrEqual(900);
    // The engine is still usable afterwards.
    const ok = await run('log("alive")');
    expect(ok.result).toMatch(/Log: alive/);
  });

  it('endless loops inside callbacks the API runs', async () => {
    await nothing('remove(i => { for (;;) {} });', /Stopped at the 2 s limit/);
    await nothing('[1, 2].sort(() => { for (;;) {} });', /Stopped at the 2 s limit/);
  });

  it('giant arrays and strings', async () => {
    await nothing('const a = []; for (;;) a.push(new Array(1e5).fill(1));', /memory|limit/);
    await nothing('let s = "x"; for (;;) s += s;', /string too long|memory/);
    await nothing('new Array(1e10);', /RangeError|memory|Invalid array length/);
    const ok = await run('log(1 + 1)');
    expect(ok.result).toMatch(/Log: 2/);
  });

  it('syntax errors at odd places', async () => {
    await nothing('}', /SyntaxError|Error/);
    await nothing('place("pallet", {x: 1, y: 1});\n/* never closed', /Error/);
    await nothing('const x = 1;\nfunction (', /line 2/);
    // Breaking out of the wrapper still runs sandboxed, with nothing reachable.
    const r = await run('}); log(typeof window, typeof fetch); (function () {');
    expect(r.result).not.toMatch(/function/);
    const t = await run('return;\nplace("pallet", {x: 1, y: 1});');
    expect(t.ok).toBe(true);
    expect(t.result).toMatch(/No changes recorded/);
  });

  it('helpers fed garbage fail with the helper and the field', async () => {
    await nothing('rows({});', /rows: (w|x0) must be a number/);
    await nothing('grid({x: 0, y: 0, cols: 1e6, rows: 1e6, dx: 1});', /grid: at most/);
    await nothing('line({x0: 0, y0: 0, x1: 1, y1: 1, count: 1e9});', /line: count must be/);
    await nothing('ring({x: 0, y: 0, r: 1, count: 1e9});', /ring: count must be/);
    await nothing('around({x0: 0, y0: 0, x1: 9, y1: 9, count: 1e9});', /around: count must be/);
    await nothing('place("pallet", 5);', /options must be an object/);
    await nothing('place("pallet", {x: NaN, y: 1});', /x must be a number/);
    await nothing('place("pallet", {x: 1, y: 1, level: 3});', /level 3 does not exist/);
    await nothing('place("pallet", {x: 1, y: 1, building: "Nowhere"});', /no building "Nowhere"/);
    await nothing('move("NOPE1", {dx: 1});', /no item "NOPE1"/);
    await nothing('rotate("M1", "ninety");', /degrees must be a number/);
    await nothing('free({x: 1, y: 1});', /free: w must be a number/);
    await nothing('building({kind: "castle", w: 20, d: 20});', /kind must be one of/);
    await nothing('building({w: 20, d: 20, levels: 1.5});', /levels must be a whole number/);
    await nothing('for (let i = 0; i < 11; i++) building({w: 20, d: 20});', /at most 10 new buildings/);
  });
});

describe('what a program records is checked again and counted', () => {
  it('overlapping everything: one lands, the rest are counted as rejected, partial', async () => {
    const r = await run('for (let i = 0; i < 1000; i++) place("pallet", {x: 3, y: 3});');
    expect(r.ok).toBe(true);
    expect(r.partial).toBe(true);
    expect(r.line).toBe('1 of 1000 placed.');
    expect(r.result).toMatch(/Rejected 999: 999 place overlapping/);
    expect(overlaps(project().items)).toBe(0);
  });

  it('a whole row moved by one metre moves as a set, whatever the order', async () => {
    const before = project().items.length;
    const cells = await run(`
      const g = building({name: 'Row hall', kind: 'utility', w: 40, d: 12});
      for (let i = 0; i < 10; i++) place('pallet', {x: 4 + i * 1.25, y: 6, building: g});
    `);
    expect(cells.ok).toBe(true);
    const hall = () => resolvedBuildings(project()).find(b => b.name === 'Row hall')!;
    expect(hall().doc.items).toHaveLength(10);
    const xs = hall().doc.items.map(i => i.position.x);
    const r = await run(`move(i => i.building === site.buildings.find(b => b.name === 'Row hall').id, {dx: 1});`);
    expect(r.ok).toBe(true);
    expect(r.partial).toBeFalsy();
    expect(r.result).toMatch(/Moved 10/);
    expect(hall().doc.items.map(i => i.position.x)).toEqual(xs.map(x => x + 1));
    expect(project().items.length).toBe(before);
  });

  it('a set move where one item cannot go keeps that one and whoever would land on it', async () => {
    await run(`
      const g = building({name: 'Edge hall', kind: 'utility', w: 20, d: 10});
      for (const x of [10, 17.6, 18.8]) place('pallet', {x, y: 5, building: g});
    `);
    const hall = () => resolvedBuildings(project()).find(b => b.name === 'Edge hall')!;
    const r = await run(`move(i => i.building === site.buildings.find(b => b.name === 'Edge hall').id, {dx: 1});`);
    expect(r.ok).toBe(true);
    expect(r.partial).toBe(true);
    expect(r.line).toBe('1 of 3 moved.');
    expect(r.result).toMatch(/1 move outside the building/);
    expect(r.result).toMatch(/1 move overlapping/);
    expect(hall().doc.items.map(i => i.position.x).sort((a, b) => a - b)).toEqual([11, 17.6, 18.8]);
    expect(overlaps(hall().doc.items)).toBe(0);
  });

  it('records past the limits or with broken entries are refused whole', async () => {
    const before = project();
    const r = await run('JSON.stringify = () => JSON_BAD; var JSON_BAD = "{\\"buildings\\":[],\\"places\\":[null],\\"edits\\":[],\\"zones\\":[],\\"logs\\":[]}";');
    expect(r.ok).toBe(false);
    expect(project()).toBe(before);
    const flood = await run(`
      const real = JSON.stringify;
      const many = Array.from({length: 6000}, () => ({a: 'pallet', b: site.active, x: 1, y: 1, level: 0, z: 0, r: 0}));
      JSON.stringify = () => real({buildings: [], places: many, edits: [], zones: [], logs: []});
    `);
    expect(flood.ok).toBe(false);
    expect(flood.result).toMatch(/recorded 6000 placements; the limit per run is 5000/);
    expect(project()).toBe(before);
    const huge = await run(`
      const real = JSON.stringify;
      JSON.stringify = () => real({buildings: [], places: [], edits: [], zones: [], logs: ['x'.repeat(5e6)]});
    `);
    expect(huge.ok).toBe(false);
    expect(huge.result).toMatch(/record is 5\.0 MB; the limit is 4 MB/);
    expect(project()).toBe(before);
    const p = project();
    const capped = plan(p, record({ places: Array.from({ length: 6000 }, (_, k) => ({ a: 'pallet', b: p.activeBuildingId, x: 1 + (k % 40), y: 1, level: 0, z: 0, r: 0 })) }));
    expect(capped.placed.reduce((s, g) => s + g.count, 0) + capped.rejected.reduce((s, r) => s + r.count, 0)).toBe(5000);
  });

  it('host checks normalise values the sandbox would have cleaned', () => {
    const p: Project = project();
    const pl = plan(p, record({
      places: [{ a: 'pallet', b: p.activeBuildingId, x: 2, y: 9.5, level: 0, z: 0, r: 1e9 + 90, name: 'n'.repeat(5000) }],
      buildings: [{ ref: 'new:1', name: 'b'.repeat(5000), kind: 'utility', w: 20, d: 20, h: 8, levels: 1, levelHeight: 3.2 }],
      zones: [{ b: p.activeBuildingId, name: 'z'.repeat(5000), kind: 'work', x0: 1, y0: 1, x1: 3, y1: 3 }],
    }));
    const added = pl.ops.flatMap(o => (o.t === 'addItems' ? o.items : []));
    expect(added[0].rotation).toBeGreaterThanOrEqual(0);
    expect(added[0].rotation).toBeLessThan(360);
    expect(added[0].name.length).toBeLessThanOrEqual(60);
    expect(pl.built[0].name.length).toBeLessThanOrEqual(60);
    const zones = pl.ops.flatMap(o => (o.t === 'setZones' ? o.zones : []));
    expect(zones.every(z => z.name.length <= 60)).toBe(true);
  });

  it('a building with its corner far outside the site is refused, the site does not balloon', async () => {
    const before = project().site;
    const r = await run('building({name: "Far", w: 20, d: 20, x: 1e9, y: 5});');
    expect(r.ok).toBe(false);
    expect(r.result).toMatch(/Building Far refused: corner outside the site/);
    expect(project().site).toBe(before);
  });

  it('places on missing decks of a new building, and onto a multi-deck garage', async () => {
    const r = await run(`
      const g = building({name: 'Deck test', kind: 'parking', w: 60, d: 40, levels: 3, levelHeight: 3});
      place('car', {x: 10, y: 10, level: 2, building: g});
      place('car', {x: 10, y: 10, level: 5, building: g});
    `);
    expect(r.ok).toBe(false);
    expect(r.result).toMatch(/level 5 does not exist; Deck test has levels 0-2/);
  });
});

describe('cancel, back-to-back runs and races', () => {
  it('cancel mid-run applies nothing and later calls in the request do not run', async () => {
    const before = project();
    let started = false;
    const hanging: Runner = (_c, _s, signal) => new Promise(resolve => {
      started = true;
      signal.addEventListener('abort', () => resolve({ ok: false, kind: 'cancelled', message: 'Cancelled.', logs: [], ms: 0 }));
    });
    const p = runScriptWith({ code: 'place("pallet", {x: 2, y: 2})', why: 'hang' }, hanging);
    await Promise.resolve();
    expect(started).toBe(true);
    useJarvis.getState().cancel();
    const r = await p;
    expect(r.ok).toBe(false);
    expect(r.line).toBe('Cancelled.');
    expect(project()).toBe(before);
    const next = await run('place("pallet", {x: 2, y: 2})');
    expect(next.ok).toBe(false);
    expect(next.result).toMatch(/cancelled/);
    expect(useJarvis.getState().progress).toBeNull();
  });

  it('a run that finishes after its request was replaced applies nothing', async () => {
    const before = project();
    let finish!: () => void;
    const slow: Runner = (code, snap) => new Promise(resolve => { finish = () => resolve(runIn(engine, code, snap)); });
    const p = runScriptWith({ code: 'place("pallet", {x: 2, y: 2})', why: 'slow' }, slow);
    await Promise.resolve();
    newJob();
    finish();
    const r = await p;
    expect(r.ok).toBe(false);
    expect(project()).toBe(before);
  });

  it('two runs back to back: the second sees the first', async () => {
    const a = await run('place("pallet", {x: 3, y: 9.5});');
    expect(a.ok).toBe(true);
    const b = await run('place("pallet", {x: 3, y: 9.5});');
    expect(b.ok).toBe(false);
    expect(b.result).toMatch(/overlapping/);
  });

  it('a run racing another tool never leaves overlaps: whoever lands second re-checks', async () => {
    useStore.setState({ view: 'plan' });
    const spot = { x: 3, y: 9.5 };
    const [placed, scripted] = await Promise.all([
      execute({ name: 'place', input: { asset: 'pallet', at: spot, why: 'race' } }),
      run(`place("pallet", {x: ${spot.x}, y: ${spot.y}});`),
    ]);
    expect(placed.ok || scripted.ok).toBe(true);
    expect(overlaps(project().items.filter(i => i.elevation < 0.1))).toBe(0);
  });

  it('what a run builds is shown and selected on the site', async () => {
    const r = await run('building({name: "Shown", kind: "warehouse", w: 30, d: 20});');
    expect(r.ok).toBe(true);
    const b = resolvedBuildings(project()).find(x => x.name === 'Shown')!;
    expect(st().selection).toEqual([`b:${b.id}`]);
    expect(st().view).toBe('site');
    expect(st().focus).toMatchObject({ kind: 'building', id: b.id });
  });

  it('undo right after a big script restores the exact project', async () => {
    const before = project();
    const r = await run('const g = building({name: "Bulk", kind: "warehouse", w: 80, d: 60}); for (const c of rows({x0: 1, y0: 1, x1: 79, y1: 59, asset: "pallet", gap: 0.3})) place("pallet", {x: c.x, y: c.y, building: g});');
    expect(r.ok).toBe(true);
    expect(resolvedBuildings(project()).find(b => b.name === 'Bulk')!.doc.items.length).toBeGreaterThan(1000);
    st().undo();
    expect(project()).toBe(before);
  });
});
