import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { newQuickJSWASMModuleFromVariant, type QuickJSWASMModule } from 'quickjs-emscripten-core';
import RELEASE_SYNC from '@jitl/quickjs-wasmfile-release-sync';
import { useStore } from '../../core/store';
import { footprint, polysOverlap } from '../../core/geometry';
import { resolvedBuildings } from '../../core/site';
import type { Item } from '../../core/types';
import { sampleSite } from '../../data/sampleSite';
import { runIn } from './sandbox';
import { runScriptWith, SCRIPT_TOOL, type Runner } from './index';
import { elevationFor, levelOf } from '../../core/levels';

let engine: QuickJSWASMModule;
const node: Runner = (code, snap) => Promise.resolve(runIn(engine, code, snap));
const run = (code: string, why = 'test') => runScriptWith({ code, why }, node);
const project = () => useStore.getState().project;
const active = () => project().items;

/** The example program given to the model in the tool description. */
const EXAMPLE = SCRIPT_TOOL.description.split('Example, 500 jets on parking decks:\n')[1];

function overlaps(items: Item[]): number {
  let n = 0;
  for (let i = 0; i < items.length; i++)
    for (let j = i + 1; j < items.length; j++)
      if (Math.abs(items[i].elevation - items[j].elevation) < 0.01 && polysOverlap(footprint(items[i]), footprint(items[j]))) n++;
  return n;
}

beforeAll(async () => { engine = await newQuickJSWASMModuleFromVariant(RELEASE_SYNC); });
beforeEach(() => useStore.getState().load(sampleSite()));

describe('script tool', () => {
  it('runs the documented example: 500 jets on the decks of a new garage, one undo step', async () => {
    const before = project();
    const r = await run(EXAMPLE, '500 jets in a garage');
    expect(r.ok).toBe(true);
    expect(r.edit).toBe(true);
    expect(r.result).toMatch(/Built Jet garage \(parking 140 × 120 m, 9 levels × 6\.1 m\)/);
    expect(r.result).toMatch(/Placed 500 × Aircraft, complete in Jet garage/);
    expect(r.result.length).toBeLessThanOrEqual(900);

    const p = project();
    const garage = resolvedBuildings(p).find(b => b.name === 'Jet garage')!;
    const jets = garage.doc.items;
    expect(jets).toHaveLength(500);
    expect(p.activeBuildingId).toBe(before.activeBuildingId);
    expect(garage.doc.hall.levels).toBe(9);
    for (const j of jets) expect(j.elevation).toBeCloseTo(elevationFor(levelOf(j, garage.doc.hall), garage.doc.hall), 6);
    expect(new Set(jets.map(j => levelOf(j, garage.doc.hall))).size).toBe(9);
    expect(overlaps(jets)).toBe(0);
    // The decks are built around a ramp and a stair core: both stay clear of jets.
    const kept = garage.doc.zones.filter(z => z.kind === 'keepout').map(z => z.name).sort();
    expect(kept).toEqual(['Ramp', 'Stairs']);
    for (const z of garage.doc.zones) expect(jets.some(j => polysOverlap(footprint(j), z.polygon))).toBe(false);
    expect(jets.every(j => j.position.x - 4.4 >= 0 && j.position.x + 4.4 <= 140)).toBe(true);
    expect(p.site.width).toBeGreaterThanOrEqual(garage.origin.x + 140);
    expect(useStore.getState().pastLabels.at(-1)).toBe('Pilot: 500 jets in a garage');

    useStore.getState().undo();
    expect(project()).toBe(before);
  });

  it('places into an existing garage on its decks and rejects what is too tall for them', async () => {
    await run(`building({name: 'Car park', kind: 'parking', w: 60, d: 40, levels: 4, levelHeight: 3})`);
    const r = await run(`
      const g = site.buildings.find(b => b.name === 'Car park');
      const cells = rows({x0: 0, y0: 0, x1: g.w, y1: g.d, asset: 'pallet', gap: 1});
      for (let k = 0; k < g.levels; k++) for (const c of cells.slice(0, 10)) place('pallet', {x: c.x, y: c.y, level: k, building: g});
      place('fighter-complete', {x: 30, y: 20, building: g});
    `);
    expect(r.ok).toBe(true);
    expect(r.result).toMatch(/Placed 40 × EUR pallet in Car park: P1-P40, per level 10,10,10,10/);
    expect(r.result).toMatch(/1 place too tall for the deck \(e\.g\. Aircraft, complete 4\.6 m high, Car park has 2\.7 m clear per deck\)/);
    const park = resolvedBuildings(project()).find(b => b.name === 'Car park')!;
    expect([...new Set(park.doc.items.map(i => i.elevation))].sort((a, b) => a - b)).toEqual([0, 3, 6, 9]);
  });

  it('reports runtime errors with the line number and applies nothing', async () => {
    const before = project();
    const r = await run('const a = 1;\nconst b = 2;\nplace(\'Workbench\', {x: 2, y: 2});\nnotDefined(a + b);');
    expect(r.ok).toBe(false);
    expect(r.result).toMatch(/line 4 \(notDefined\(a \+ b\);\)/);
    expect(r.result).toMatch(/'notDefined' is not defined/);
    expect(r.result).toMatch(/Nothing applied/);
    expect(project()).toBe(before);
  });

  it('names close catalogue entries for an unknown asset, and reports syntax errors by line', async () => {
    const r = await run('\nplace("aircraft", {x: 1, y: 1});');
    expect(r.result).toMatch(/line 2/);
    expect(r.result).toMatch(/unknown asset "aircraft"\. Close: .*fighter-complete/);
    const s = await run('let x = 1;\nlet y = ;');
    expect(s.ok).toBe(false);
    expect(s.result).toMatch(/line 2/);
    expect(s.result).toMatch(/SyntaxError/);
  });

  it('stops endless programs at the time limit', async () => {
    const t = Date.now();
    const r = await run('log("start");\nwhile (true) {}');
    expect(Date.now() - t).toBeLessThan(4000);
    expect(r.ok).toBe(false);
    expect(r.result).toMatch(/Stopped at the 2 s limit\. Nothing applied/);
    expect(r.result).toMatch(/Log: start/);
    const s = await run('function spin() { for (;;) {} }\nspin();');
    expect(s.result).toMatch(/inside spin\(\)/);
  });

  it('caps placements per run and survives deep recursion', async () => {
    const r = await run('for (let i = 0; i < 5001; i++) place("pallet", {x: 1, y: 1});');
    expect(r.result).toMatch(/at most 5000 placements per run/);
    const s = await run('function f(n) { return f(n + 1) + 1; }\nf(0);');
    expect(s.ok).toBe(false);
    expect(s.result).toMatch(/stack overflow/);
  });

  it('has no window, document, network or app objects inside', async () => {
    const r = await run('log([typeof window, typeof document, typeof fetch, typeof XMLHttpRequest, typeof require, typeof process, typeof useStore].join(" "));');
    expect(r.ok).toBe(true);
    expect(r.result).toMatch(/Log: undefined undefined undefined undefined undefined undefined undefined/);
    expect(r.result).toMatch(/No changes recorded/);
    const s = await run('site.items.length = 0; site.width = 1; log(site.width, site.items.length > 0);');
    expect(s.ok).toBe(false);
    expect(s.result).toMatch(/read-only|not writable|TypeError/);
  });

  it('rejects overlaps, items outside the hall and blocked zones, and applies the rest', async () => {
    const s = await run(`
      const g = building({name: 'Test hall', kind: 'utility', w: 20, d: 10});
      zone({name: 'Lane', kind: 'corridor', x0: 0, y0: 4, x1: 20, y1: 6, building: g});
      place('Workbench', {x: 5, y: 2, building: g});
      place('Workbench', {x: 5.5, y: 2, building: g});
      place('Workbench', {x: 19.5, y: 2, building: g});
      place('Workbench', {x: 10, y: 5, building: g});
      log(free({asset: 'Workbench', x: 12, y: 2, building: g}), free({asset: 'Workbench', x: 5, y: 2, building: g}));
    `);
    expect(s.ok).toBe(true);
    expect(s.result).toMatch(/Placed 1 × Workbench in Test hall/);
    expect(s.result).toMatch(/Added 1 zone\./);
    expect(s.result).toMatch(/Rejected 3: 1 place overlapping \(e\.g\. Workbench at 5\.5,2\); 1 place outside the building \(e\.g\. Workbench at 19\.5,2, Test hall is 20 × 10 m\); 1 place in a blocked zone/);
    expect(s.result).toMatch(/Log: true false/);
  });

  it('rings, herringbones and mirrors with the helpers', async () => {
    const r = await run(`
      const h = building({name: 'Rack hall', kind: 'warehouse', w: 60, d: 40});
      const f = footprint('rack', 45);
      let n = 0;
      for (const c of grid({x: 4, y: 4, cols: 12, rows: 5, dx: f.w + 1.5, dy: f.d + 3}))
        { place('rack', {x: c.x, y: c.y, rotation: c.row % 2 ? 135 : 45, building: h}); n++; }
      for (const c of ring({x: 30, y: 20, r: 12, count: 12})) place('pallet', {x: c.x, y: c.y, rotation: c.face, building: h});
      log(n);
    `);
    expect(r.ok).toBe(true);
    expect(r.result).toMatch(/Placed 60 × Storage rack in Rack hall/);
    const hall = resolvedBuildings(project()).find(b => b.name === 'Rack hall')!;
    expect(overlaps(hall.doc.items)).toBe(0);

    const before = active().length;
    const m = await run(`
      const src = site.buildings.find(b => b.id === site.active);
      const copy = building({name: 'Mirror', kind: 'workshop', w: src.w, d: src.d, h: src.h});
      for (const i of site.items.filter(i => i.building === site.active))
        place(i.asset, {x: src.w - i.x, y: i.y, rotation: -i.rotation, z: i.z, building: copy, name: i.name});
    `);
    expect(m.ok).toBe(true);
    const mirror = resolvedBuildings(project()).find(b => b.name === 'Mirror')!;
    const src = active();
    expect(mirror.doc.items).toHaveLength(before);
    const first = src[0], twin = mirror.doc.items.find(i => i.name === first.name && Math.abs(i.position.y - first.position.y) < 1e-6)!;
    expect(twin.position.x).toBeCloseTo(project().hall.width - first.position.x, 3);
  });

  it('moves, turns and removes existing items by tag or test, and keeps locked ones', async () => {
    const [a, b, c] = active().filter(i => !i.locked && i.elevation === 0);
    useStore.getState().apply({ t: 'updateItems', patches: [{ id: c.id, patch: { locked: true } }] });
    const before = active().length;
    const r = await run(`
      move('${a.label}', {dx: 0.001});
      rotate(i => i.id === '${b.id}', 0);
      remove(['${c.label}']);
    `);
    expect(r.result).toMatch(/1 remove locked/);
    expect(active()).toHaveLength(before);
    const s = await run(`remove('${a.label}'); log(remove(i => false));`);
    expect(s.ok).toBe(true);
    expect(s.result).toMatch(/Removed 1/);
    expect(active()).toHaveLength(before - 1);
    expect(active().some(i => i.id === a.id)).toBe(false);
  });

  it('lays rows with paired lanes and faces each row to its lane', async () => {
    const r = await run(`
      const c = rows({x0: 0, y0: 0, x1: 20, y1: 30, w: 2, d: 5, gap: 0, lane: 6});
      log(c.length, [...new Set(c.map(p => p.y))].join(','), [...new Set(c.map(p => p.face))].join(','));
    `);
    // 10 columns; rows 0-5 | lane | 11-16, 16-21 | lane 21-27, centred in the 30 m: a fourth row would not fit.
    expect(r.result).toMatch(/Log: 30 4,15,20 0,180/);
  });

  it('leaves out cells over keep-outs, and knows a garage ramp before it is built', async () => {
    const r = await run(`
      const c = rows({x0: 0, y0: 0, x1: 20, y1: 30, w: 2, d: 5, gap: 0, lane: 6, avoid: [{x0: 0, y0: 0, x1: 4, y1: 30}]});
      const k = keepouts({kind: 'parking', w: 140, d: 120, levels: 2, levelHeight: 6.1});
      const g = building({kind: 'parking', w: 140, d: 120, levels: 3, levelHeight: 6.1});
      log(c.length, k.length, JSON.stringify(k) === JSON.stringify(g.keepouts), keepouts({kind: 'warehouse', w: 40, d: 30}).length,
        free({asset: 'pallet', x: (k[0].x0 + k[0].x1) / 2, y: (k[0].y0 + k[0].y1) / 2, level: 2, building: g}));
    `);
    expect(r.result).toMatch(/Log: 24 2 true 0 false/);
  });

  it('keeps the tool description and schema in the shape the brain expects', () => {
    expect(SCRIPT_TOOL.name).toBe('script');
    expect(SCRIPT_TOOL.input_schema).toMatchObject({ required: ['code', 'why'], additionalProperties: false });
    expect(SCRIPT_TOOL.description.length).toBeLessThan(5000);
  });
});
