import { beforeEach, describe, expect, it } from 'vitest';
import { useStore } from '../../core/store';
import { resolvedBuildings } from '../../core/site';
import { footprint, polysOverlap, toPlan } from '../../core/geometry';
import { itemStatus } from '../../analysis/status';
import { sampleWorkshopProject } from '../../data/sampleWorkshop';
import { sampleSite } from '../../data/sampleSite';
import type { Item, Project } from '../../core/types';
import { newJob, useJarvis } from '../contract';
import { JARVIS_TOOLS } from '../tools';
import { execute } from './execute';
import { layoutScore } from '../../analysis/score';

// The executor under attack: inputs a confused model might send, odd states, and races. Every call returns a
// result that says what happened; nothing claims a change the store does not show.

const st = () => useStore.getState();
const project = () => st().project;
const building = (name: string) => resolvedBuildings(project()).find(b => b.name === name)!;
const call = (name: string, input: Record<string, unknown>) => execute({ name, input: { why: 'attack', ...input } });

function overlaps(items: Item[]): number {
  let n = 0;
  for (let i = 0; i < items.length; i++)
    for (let j = i + 1; j < items.length; j++)
      if (Math.abs(items[i].elevation - items[j].elevation) < 0.01 && polysOverlap(footprint(items[i]), footprint(items[j]))) n++;
  return n;
}

beforeEach(() => {
  st().load(sampleWorkshopProject());
  useStore.setState({ view: 'plan', selection: [], hover: null });
  useJarvis.getState().set({ gesture: 'idle', target: null, progress: null });
  newJob();
});

describe('garbage in, a clear result out', () => {
  const GARBAGE: unknown[] = [undefined, null, NaN, Infinity, -1, 0, 1e9, '', 'x'.repeat(10000), [], {}, true];

  it('every tool, every field, garbage values: no throw, a result that fits, the hall intact', async () => {
    for (const tool of JARVIS_TOOLS) {
      if (tool.name === 'script' || tool.name === 'clear' || tool.name === 'app') continue;
      const props = Object.keys((tool.input_schema as { properties: Record<string, unknown> }).properties).filter(k => k !== 'why');
      for (const key of props) {
        for (const v of GARBAGE) {
          st().load(sampleWorkshopProject());
          const r = await call(tool.name, { [key]: v });
          expect(typeof r.result, `${tool.name}.${key}`).toBe('string');
          expect(r.result!.length, `${tool.name}.${key}`).toBeLessThanOrEqual(900);
          expect(r.line.length, `${tool.name}.${key}`).toBeLessThanOrEqual(120);
          expect(r.result, `${tool.name}.${key}`).not.toMatch(/undefined|NaN|\[object/);
          if (!r.ok) expect(r.result, `${tool.name}.${key}`).toMatch(/^Failed: /);
        }
      }
    }
  }, 120_000);

  it('count 0 or below places nothing and says so; a count as text still counts', async () => {
    const before = project().items.length;
    for (const count of [0, -5, -0.4]) {
      const r = await call('place', { asset: 'pallet', count });
      expect(r.ok).toBe(false);
      expect(r.result).toMatch(/places nothing/);
    }
    expect(project().items.length).toBe(before);
    const r = await call('place', { asset: 'pallet', count: '3', arrange: 'fill' });
    expect(r.ok).toBe(true);
    expect(project().items.length).toBe(before + 3);
  });

  it('a spot outside the hall is refused with the hall size', async () => {
    const before = project();
    const r = await call('place', { asset: 'Workbench', at: { x: 1e9, y: -4 } });
    expect(r.ok).toBe(false);
    expect(r.result).toMatch(/outside .*plan x 0-/);
    expect(project()).toBe(before);
  });

  it('huge rotations land as a normal angle', async () => {
    const r = await call('place', { asset: 'pallet', count: 2, rotation: 1e9 + 90, arrange: 'fill' });
    expect(r.ok).toBe(true);
    for (const it of project().items.slice(-2)) { expect(it.rotation).toBeGreaterThanOrEqual(0); expect(it.rotation).toBeLessThan(360); }
    const m = await call('move', { target: `${project().items.at(-2)!.label} ${project().items.at(-1)!.label}`, rotation: 3600 + 180 });
    if (m.ok) expect(m.result).toMatch(/turned 180°/);
  });

  it('undo of 0 steps undoes nothing; more than 50 is capped and said', async () => {
    for (let k = 0; k < 55; k++) st().apply({ t: 'updateItems', patches: [{ id: project().items[0].id, patch: { name: `n${k}` } }] }, `edit ${k}`);
    const past = st().past.length;
    const zero = await call('undo', { steps: 0 });
    expect(zero.ok).toBe(false);
    expect(st().past.length).toBe(past);
    const many = await call('undo', { steps: 100 });
    expect(many.ok).toBe(true);
    expect(many.partial).toBe(true);
    expect(st().past.length).toBe(past - 50);
    expect(many.result).toMatch(/At most 50 per call; 5 more can be undone/);
  });

  it('names of 10 000 characters are cut to a label everywhere they land', async () => {
    const long = 'Q'.repeat(10000);
    const z = await call('zone', { action: 'add', name: long, kind: 'work', at: { x: 5, y: 5 } });
    expect(z.ok).toBe(true);
    expect(project().zones.at(-1)!.name.length).toBeLessThanOrEqual(60);
    expect(st().pastLabels.at(-1)!.length).toBeLessThanOrEqual(80);
    const n = await call('note', { text: long });
    expect(n.ok).toBe(true);
    expect(project().comments.at(-1)!.text.length).toBeLessThanOrEqual(280);
    const e = await call('edit', { action: 'rename', targets: ['M1'], name: long });
    expect(e.ok).toBe(true);
    expect(project().items.find(i => i.label === 'M1')!.name.length).toBeLessThanOrEqual(60);
  });
});

describe('odd states', () => {
  it('an empty hall: look, select, remove and place all answer sensibly', async () => {
    const p = project();
    st().load({ ...p, items: [], zones: [], flows: [] } as Project);
    const counts = await call('inspect', { what: 'counts' });
    expect(counts.ok).toBe(true);
    expect(counts.result).toMatch(/: 0/);
    expect((await call('bulk', { action: 'select', where: { asset: 'all' } })).ok).toBe(false);
    expect((await call('remove', { targets: ['M1'] })).ok).toBe(false);
    expect((await call('bulk', { action: 'remove' })).result).toMatch(/Say which items|select items first/);
    const placed = await call('place', { asset: 'Workbench', count: 4, arrange: 'row' });
    expect(placed.ok).toBe(true);
    expect(project().items).toHaveLength(4);
  });

  it('removing a building needs its name, so a vague call never removes the open one', async () => {
    st().load(sampleSite());
    const n = project().buildings.length;
    const r = await call('building', { action: 'remove' });
    expect(r.ok).toBe(false);
    expect(r.result).toMatch(/needs the building's name/);
    expect(project().buildings).toHaveLength(n);
  });

  it('5001 asked: one call places 5000 and says how to place the rest', async () => {
    st().load(sampleSite());
    useStore.setState({ view: 'site' });
    const b = await call('building', { action: 'create', kind: 'warehouse', name: 'Big store', w: 200, d: 150 });
    expect(b.ok).toBe(true);
    const r = await call('place', { asset: 'pallet', count: 5001, building: 'Big store' });
    expect(r.ok).toBe(true);
    expect(r.partial).toBe(true);
    expect(r.line).toBe('Placed 5000 of 5001.');
    expect(r.result).toMatch(/at most 5000: place the other 1 with another call/);
    expect(building('Big store').doc.items).toHaveLength(5000);
  }, 60_000);

  it('2000 items: one bulk turn is one step, one undo restores the exact project; locked ones stay and are counted', async () => {
    st().load(sampleSite());
    useStore.setState({ view: 'site' });
    await call('building', { action: 'create', kind: 'warehouse', name: 'Store', w: 120, d: 100 });
    const placed = await call('place', { asset: 'pallet', count: 2000, building: 'Store' });
    expect(placed.ok).toBe(true);
    expect(building('Store').doc.items).toHaveLength(2000);
    const tags = building('Store').doc.items.slice(0, 3).map(i => i.label);
    const lock = await call('bulk', { action: 'lock', where: { building: 'Store', tags } });
    expect(lock.ok).toBe(true);
    const before = project();
    const r = await call('bulk', { action: 'rotate', angle: 90, where: { building: 'Store', asset: 'all' } });
    expect(r.ok).toBe(true);
    expect(r.partial).toBe(true);
    expect(r.result).toMatch(/1997 items turned in Store\. 3 stayed \(locked\)/);
    st().undo();
    expect(project()).toBe(before);
  }, 60_000);

  it('the same big request twice: the second fills what is left or says the building is full', async () => {
    st().load(sampleSite());
    useStore.setState({ view: 'site' });
    await call('building', { action: 'create', kind: 'parking', name: 'Jets', fit_asset: 'Aircraft, complete', fit_count: 40 });
    const a = await call('place', { asset: 'Aircraft, complete', count: 40, building: 'Jets' });
    expect(a.ok).toBe(true);
    const had = building('Jets').doc.items.length;
    const b = await call('place', { asset: 'Aircraft, complete', count: 40, building: 'Jets' });
    const now = building('Jets').doc.items.length;
    if (b.ok) { expect(b.partial).toBe(true); expect(b.result).toMatch(new RegExp(`${now - had} of 40`)); }
    else expect(b.result).toMatch(/No Aircraft, complete fit in Jets/);
    expect(overlaps(building('Jets').doc.items)).toBe(0);
  }, 60_000);

  it('a bulk call with nothing named works on the selection, and refuses when nothing is selected', async () => {
    expect((await call('bulk', { action: 'lock' })).ok).toBe(false);
    const ids = project().items.slice(0, 2).map(i => i.id);
    st().select(ids);
    const r = await call('bulk', { action: 'lock' });
    expect(r.ok).toBe(true);
    expect(project().items.filter(i => ids.includes(i.id)).every(i => i.locked)).toBe(true);
  });
});

describe('races', () => {
  it('a change landing while the hand moves means nothing is applied, and the result says so', async () => {
    const id = project().items[0].id;
    const pending = call('bulk', { action: 'lock', where: { asset: 'all' } });
    st().apply({ t: 'updateItems', patches: [{ id, patch: { name: 'Changed meanwhile' } }] }, 'user edit');
    const r = await pending;
    expect(r.ok).toBe(false);
    expect(r.result).toMatch(/layout changed while this ran, so nothing was applied/);
    expect(project().items.some(i => i.locked && i.id !== id && !sampleWorkshopProject().items.find(x => x.id === i.id)?.locked)).toBe(false);
    expect(st().pastLabels.at(-1)).toBe('user edit');
  });
});

describe('cases from the live bench', () => {
  it('place with no count says it placed one and how to fill; a billion fills what fits and says the building is full', async () => {
    st().load(sampleSite());
    useStore.setState({ view: 'site' });
    const one = await call('place', { asset: 'EUR pallet', building: 'Warehouse' });
    expect(one.ok).toBe(true);
    expect(one.result).toMatch(/count was omitted, so one; for as many as fit use arrange fill/);
    const many = await call('place', { asset: 'EUR pallet', building: 'Warehouse', count: 1e9 });
    expect(many.ok).toBe(true);
    expect(many.partial).toBe(true);
    expect(many.line).toMatch(/^\d+ placed, Warehouse full\.$/);
    expect(many.result).toMatch(/did not fit: Warehouse full/);
  }, 60_000);

  it('flow optimise never commits a lower layout score', async () => {
    const before = layoutScore(project()).score;
    const r = await call('flow', { action: 'optimise' });
    expect(layoutScore(project()).score).toBeGreaterThanOrEqual(before);
    if (!r.ok) expect(r.result).toMatch(/would lower the layout score|Flow|flow/);
  });

  it('flow create links stations in the named building, not the open one', async () => {
    st().load(sampleSite());
    const open = project().activeBuildingId;
    const target = resolvedBuildings(project()).find(b => b.id !== open && b.doc.items.length >= 3)!;
    const tags = target.doc.items.slice(0, 3).map(i => i.label);
    const flowsHere = project().flows.length;
    const r = await call('flow', { action: 'create', name: 'Line B', steps: tags, building: target.name });
    expect(r.ok).toBe(true);
    expect(r.result).toMatch(new RegExp(`added in ${target.name}`));
    expect(project().activeBuildingId).toBe(open);
    expect(project().flows.length).toBe(flowsHere);
    const made = resolvedBuildings(project()).find(b => b.id === target.id)!.doc.flows.find(f => f.name === 'Line B')!;
    expect(made.steps.map(x => target.doc.items.find(i => i.id === x.itemId)!.label)).toEqual(tags);
  });

  it('a move that leaves its neighbour Tight says so in the result', async () => {
    const m4 = project().items.find(i => i.label === 'M4')!;
    const spot = toPlan(m4, 0, m4.size.d / 2 + 0.5);
    const intruder: Item = { ...project().items.find(i => i.label !== 'M4')!, id: 'it_intruder', label: 'C99', name: 'Cart', position: spot, size: { w: 0.6, d: 0.6, h: 1 }, rotation: 0, locked: false, groupId: undefined };
    st().apply({ t: 'addItems', items: [intruder] }, 'cart in the way');
    expect(itemStatus(project(), m4.id).status).not.toBe('ok');
    const r = await call('move', { target: 'C99', dx: 0.05 });
    expect(r.ok).toBe(true);
    expect(r.result).toMatch(/Still not ready: .*M4 (tight|blocked) \(.*access/);
  });

  it('along a wall: a second row in front of the first before saying the wall is full', async () => {
    st().load({ ...project(), items: [], zones: [], flows: [] } as Project);
    // The north wall line holds six benches in this hall (a room takes its east end).
    const r = await call('place', { asset: 'Workbench', count: 12, arrange: 'wall', side: 'north' });
    expect(r.ok).toBe(true);
    expect(r.line).toBe('Twelve workbenches placed.');
    const ys = [...new Set(project().items.map(i => Math.round(i.position.y * 10) / 10))].sort((a, b) => a - b);
    expect(project().items).toHaveLength(12);
    expect(ys.length).toBeGreaterThanOrEqual(2);
    expect(project().items.every(i => i.rotation === 0)).toBe(true);
    expect(overlaps(project().items)).toBe(0);
    expect(r.result).toMatch(/two rows/);
  });

  it('a name that fits several items is never guessed: the result lists the tags', async () => {
    const benches = project().items.filter(i => i.name === 'Workbench');
    const name = benches.length > 1 ? 'Workbench' : project().items.find(i => project().items.filter(x => x.name === i.name).length > 1)!.name;
    const before = project();
    for (const [tool, input] of [['move', { target: name, dx: 1 }], ['edit', { action: 'lock', targets: [name] }], ['remove', { targets: [name] }]] as const) {
      const r = await call(tool, input);
      expect(r.ok, tool).toBe(false);
      expect(r.line, tool).toBe('Which one?');
      expect(r.result, tool).toMatch(/names \d+ items \(.+\): name one tag/);
    }
    expect(project()).toBe(before);
  });

  it('hall resize stays within hall sizes and says the allowed range', async () => {
    const before = project();
    for (const metres of [1e9, -1e9, -project().hall.width]) {
      const r = await call('hall', { action: 'resize', side: 'east', metres });
      expect(r.ok).toBe(false);
      expect(r.result).toMatch(/halls are 6-600 m, so metres must be/);
    }
    expect(project()).toBe(before);
  });

  it('as many as fit stops at one call\'s cap and says there is room for more', async () => {
    st().load(sampleSite());
    useStore.setState({ view: 'site' });
    await call('building', { action: 'create', kind: 'warehouse', name: 'Vast', w: 300, d: 200 });
    const r = await call('place', { asset: 'pallet', arrange: 'fill', building: 'Vast' });
    expect(r.ok).toBe(true);
    expect(r.partial).toBe(true);
    expect(r.result).toMatch(/One call places at most 5000; the decks used have room for \d+ more/);
  }, 60_000);

  it('a 12-deck hall is searched quickly: empty decks share one search', async () => {
    st().load(sampleSite());
    useStore.setState({ view: 'site' });
    await call('building', { action: 'create', kind: 'warehouse', name: 'Tower', w: 300, d: 200, levels: 12 });
    const t = Date.now();
    const r = await call('inspect', { what: 'capacity', asset: 'pallet', where: { building: 'Tower' } });
    expect(r.ok).toBe(true);
    expect(r.result).toMatch(/Room for \d+ more EUR pallet \((\d+\+){11}\d+ by deck\)/);
    expect(Date.now() - t).toBeLessThan(2500);
  }, 60_000);

  it('a garage for a small load gets the fewest decks that fit, filled from the roof down', async () => {
    st().load(sampleSite());
    useStore.setState({ view: 'site' });
    const c = await call('building', { action: 'create', kind: 'parking', name: 'Small jets', fit_asset: 'Aircraft, complete', fit_count: 20 });
    expect(c.ok).toBe(true);
    const g = building('Small jets');
    const decks = g.doc.hall.levels ?? 1;
    // One or two decks would push the site out past its fence; three fit inside it.
    expect(decks).toBeLessThanOrEqual(3);
    const r = await call('place', { asset: 'Aircraft, complete', count: 20, building: 'Small jets' });
    expect(r.ok).toBe(true);
    const items = building('Small jets').doc.items;
    expect(items).toHaveLength(20);
    const top = Math.max(...items.map(i => i.elevation));
    const onTop = items.filter(i => i.elevation === top).length;
    expect(onTop).toBeGreaterThanOrEqual(Math.ceil(20 / decks));
  }, 60_000);

  it('one item the arranger has no spot for still goes where the planner finds one', async () => {
    const before = project().items.length;
    const r = await call('command', { phrase: 'fit a small jig near storage' });
    const q = await call('place', { asset: 'Small assembly jig', near: 'Storage' });
    expect(r.ok || q.ok).toBe(true);
    expect(project().items.length).toBeGreaterThan(before);
  });
});
