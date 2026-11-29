import { describe, expect, it } from 'vitest';
import { sampleWorkshopProject } from '../../data/sampleWorkshop';
import { sampleSite } from '../../data/sampleSite';
import { commitActive } from '../../core/site';
import { classify, commandKey, kindOf, parseNudge, speculative, type Act, type ClassifyContext } from './classify';
import type { DeixisRefs } from './deixis';
import { isQuestion, splitCompound, stripWake } from './text';

const P = sampleWorkshopProject();
const ctx = { view: 'plan' as const, theme: 'light' as const, smart: true };

// [phrase, expected route, expected command kinds joined by '+']
const TABLE: [string, 'reflex' | 'brain', string][] = [
  // views
  ['plan view', 'reflex', 'view'],
  ['Pilot, plan view', 'reflex', 'view'],
  ['Hey Jarvis, show traffic.', 'reflex', 'lens'],
  ['pilot pilot 3d view', 'reflex', 'view'],
  ['jarvis 3d view', 'reflex', 'view'],
  ['switch to plan', 'reflex', 'view'],
  ['top down', 'reflex', 'view'],
  ['walk', 'reflex', 'view'],
  ['front view', 'reflex', 'view'],
  ['please switch to plan view', 'reflex', 'view'],
  ['can you show traffic', 'reflex', 'lens'],
  // lenses
  ['show traffic', 'reflex', 'lens'],
  ['traffic lens', 'reflex', 'lens'],
  ['heat map', 'reflex', 'lens'],
  ['safety view', 'reflex', 'lens'],
  ['blueprint', 'reflex', 'lens'],
  ['status lens', 'reflex', 'lens'],
  ['normal view', 'reflex', 'lens'],
  // day simulation
  ['play a day', 'reflex', 'sim'],
  ['run at triple demand', 'reflex', 'sim'],
  ['3x demand', 'reflex', 'sim'],
  ['stop the day', 'reflex', 'sim'],
  ['pause the simulation', 'reflex', 'sim'],
  ['run two shifts', 'reflex', 'sim'],
  ['simulate', 'reflex', 'sim'],
  // navigation
  ['go to site', 'reflex', 'goto'],
  ['back to the site', 'reflex', 'goto'],
  ['go back', 'reflex', 'goto'],
  ['leave the building', 'reflex', 'goto'],
  ['open the globe', 'reflex', 'goto'],
  ['enter mechanical workshop', 'reflex', 'goto'],
  ['go to M4', 'reflex', 'goto'],
  ['where is the band saw', 'reflex', 'goto'],
  ["where's M9", 'reflex', 'goto'],
  ['show me the compressor', 'reflex', 'goto'],
  ['M4', 'reflex', 'goto'],
  ['zoom to the tool store', 'reflex', 'goto'],
  ['go to the welding zone', 'reflex', 'goto'],
  ['select A2', 'reflex', 'goto'],
  // flows, exports, versions, theme
  ['turn on flow', 'reflex', 'flows'],
  ['turn on the flow', 'reflex', 'flows'],
  ['show flows', 'reflex', 'flows'],
  ['hide flows', 'reflex', 'flows'],
  ['export step', 'reflex', 'export'],
  ['plan pdf', 'reflex', 'export'],
  ['export the equipment list', 'reflex', 'export'],
  ['copy link', 'reflex', 'export'],
  ['save a version', 'reflex', 'version'],
  ['compare versions', 'reflex', 'version'],
  ['dark mode', 'reflex', 'theme'],
  ['light mode', 'reflex', 'theme'],
  ['x-ray', 'reflex', 'xray'],
  ['undo', 'reflex', 'undo'],
  ['redo', 'reflex', 'redo'],
  ['present', 'reflex', 'present'],
  ['import drawing', 'reflex', 'importDrawing'],
  ['open presets', 'reflex', 'presets'],
  ['new building', 'reflex', 'newBuilding'],
  // sun and climate
  ['show the sun at 8 in december', 'reflex', 'env'],
  ['sun at noon in june', 'reflex', 'env'],
  ['hide the sun', 'reflex', 'env'],
  ['wind', 'reflex', 'env'],
  ['solar roofs', 'reflex', 'env'],
  // layout edits
  ['fit a sub-assembly jig near storage without reducing the corridor', 'reflex', 'place'],
  ['add a workbench near M4', 'reflex', 'place'],
  ['place a cnc mill in zone 4', 'reflex', 'place'],
  ['put a bench next to A2', 'reflex', 'place'],
  ['put a lathe in the loading zone', 'reflex', 'place'],
  ['add a robot cell near the press brake', 'reflex', 'place'],
  ['fit a 15 m jig in zone 4', 'reflex', 'place'],
  ['place a workbench', 'reflex', 'place'],
  ['move A2 next to M1', 'reflex', 'move'],
  ['move M4 next to the emergency exit', 'reflex', 'move'],
  ['move M4 2 m left', 'reflex', 'nudge'],
  ['move A2 1.5 metres right', 'reflex', 'nudge'],
  ['move M4 3 metres to the right', 'reflex', 'nudge'],
  ['nudge M4 left', 'reflex', 'nudge'],
  ['shift A3 50 cm up', 'reflex', 'nudge'],
  ['move A2 forward 1 m', 'reflex', 'nudge'],
  ['rotate M4 90', 'reflex', 'rotate'],
  ['turn M4 90 degrees clockwise', 'reflex', 'rotate'],
  ['rotate the band saw 45 degrees', 'reflex', 'rotate'],
  ['delete P3', 'reflex', 'delete'],
  ['remove P1 and P2', 'reflex', 'delete'],
  ['remove the swarf bin', 'reflex', 'delete'],
  ['duplicate A2', 'reflex', 'duplicate'],
  ['duplicate the lathe', 'reflex', 'duplicate'],
  ['align A2 A3 A5', 'reflex', 'align'],
  ['align A2 and A3', 'reflex', 'align'],
  ['tidy the welding zone', 'reflex', 'tidy'],
  ['shorten the flow', 'reflex', 'optimiseFlow'],
  ['what blocks the corridor', 'reflex', 'checkCorridor'],
  ['is the corridor clear', 'reflex', 'checkCorridor'],
  ['check the corridor', 'reflex', 'checkCorridor'],
  // local answers
  ['what is the score', 'reflex', 'ask:score'],
  ["what's the bottleneck", 'reflex', 'ask:bottleneck'],
  ['how is the weather', 'reflex', 'ask:weather'],
  ['is it windy', 'reflex', 'ask:weather'],
  ['can we tow today', 'reflex', 'ask:weather'],
  ['any problems', 'reflex', 'ask:status'],
  ['how many conflicts are there', 'reflex', 'ask:status'],
  ['layout score', 'reflex', 'ask:score'],
  ['bottleneck', 'reflex', 'ask:bottleneck'],
  // compound
  ['show traffic and play a day', 'reflex', 'lens+sim'],
  ['plan view then show traffic', 'reflex', 'view+lens'],
  ['move M4 next to M1 and rotate it 90', 'reflex', 'move+rotate'],
  ['go to M4, then rotate it 90', 'reflex', 'goto+rotate'],
  // the brain's: questions, advice, vague or unknown
  ['should I move M4', 'brain', ''],
  ['why is A2 tight', 'brain', ''],
  ['make the layout nicer', 'brain', ''],
  ['hello there', 'brain', ''],
  ['what can you do', 'brain', ''],
  ['move M4', 'brain', ''],
  ['what is that', 'brain', ''],
  ['turn off traffic', 'brain', ''],
  ['what time is sunset', 'brain', ''],
  ['remove the cabinet', 'brain', ''],
  ['play a day and make it faster', 'brain', ''],
  // nothing named or selected to tidy: the planner could only say so
  ['tidy this room', 'brain', ''],
];

const summarise = (acts: Act[]) => acts.map(kindOf).join('+');

describe('reflex routing', () => {
  it('covers at least 80 phrases', () => expect(TABLE.length).toBeGreaterThanOrEqual(80));
  for (const [phrase, route, kinds] of TABLE) {
    it(`${route}: ${phrase}`, () => {
      const d = classify(phrase, P, ctx);
      expect(d.route).toBe(route);
      if (d.route === 'reflex') expect(summarise(d.acts)).toBe(kinds);
    });
  }
});

describe('details the executor relies on', () => {
  it('reads targets and amounts', () => {
    const d = classify('move A2 next to M1', P, ctx);
    expect(d.route === 'reflex' && d.acts[0].kind === 'layout' && d.acts[0].intent).toMatchObject({ kind: 'move', itemId: 'it_a2', target: { id: 'it_m1' } });
    expect(parseNudge('move m4 2 m left', P)).toMatchObject({ itemId: 'it_m4', dx: -2, dy: 0 });
    expect(parseNudge('shift a3 50 cm up', P)).toMatchObject({ itemId: 'it_a3', dx: 0, dy: -0.5 });
    // A2 faces north (rotation 180): forward is -y.
    expect(parseNudge('move a2 forward 1 m', P)).toMatchObject({ dx: 0, dy: -1 });
    expect(parseNudge('move m4 next to m1', P)).toBeNull();
  });

  it('carries "it" from one part of a compound request to the next', () => {
    const d = classify('move M4 next to M1 and rotate it 90', P, ctx);
    expect(d.route).toBe('reflex');
    if (d.route !== 'reflex') return;
    expect(d.acts[1].kind === 'layout' && d.acts[1].intent).toMatchObject({ kind: 'rotate', itemId: 'it_m4', angle: 90 });
  });

  it('keeps "align A2 and A3" whole instead of splitting it', () => {
    const d = classify('align A2 and A3', P, ctx);
    expect(d.route === 'reflex' && d.acts.length).toBe(1);
  });

  it('without the brain, misses become "none" with up to two suggestions', () => {
    const d = classify('show me some trafic please', P, { ...ctx, smart: false });
    expect(d.route).toBe('none');
    if (d.route === 'none') expect(d.suggestions.length).toBeLessThanOrEqual(2);
    const q = classify('should I move M4', P, { ...ctx, smart: false });
    expect(q.route).toBe('none');
    // A bare move is still a reflex when there is no brain to ask.
    expect(classify('move M4', P, { ...ctx, smart: false }).route).toBe('reflex');
  });

  it('uses the pointer point for "here"', () => {
    const refs: DeixisRefs = { selection: [], hover: null, last: null, point: { x: 6, y: 10 } };
    const d = classify('put a bench here', P, { ...ctx, refs });
    expect(d.route).toBe('reflex');
    if (d.route === 'reflex') expect(d.acts[0]).toMatchObject({ kind: 'layout', point: { x: 6, y: 10 }, intent: { kind: 'place', assetId: 'bench' } });
  });

  it('resolves "this" and "it" from the selection', () => {
    const refs: DeixisRefs = { selection: [{ kind: 'item', id: 'it_m4', label: 'M4' }], hover: null, last: null, point: null };
    const a = classify('move this next to M1', P, { ...ctx, refs });
    expect(a.route === 'reflex' && a.acts[0].kind === 'layout' && a.acts[0].intent).toMatchObject({ kind: 'move', itemId: 'it_m4' });
    const b = classify('rotate it 90', P, { ...ctx, refs });
    expect(b.route === 'reflex' && b.acts[0].kind === 'layout' && b.acts[0].intent).toMatchObject({ kind: 'rotate', itemId: 'it_m4' });
    const c = classify('remove it', P, { ...ctx, refs });
    expect(c.route === 'reflex' && c.acts[0].kind === 'layout' && c.acts[0].intent).toMatchObject({ kind: 'delete', itemIds: ['it_m4'] });
  });

  it('uses the site parser in the site view', () => {
    const d = classify('go to mechanical workshop', P, { ...ctx, view: 'site' });
    expect(d.route === 'reflex' && kindOf(d.acts[0])).toBe('goto');
  });
});

describe('speculative navigation on live text', () => {
  const spec = (t: string) => { const c = speculative(t, P, ctx); return c ? commandKey(c) : null; };
  it('allows views, lenses, buildings and the site', () => {
    expect(spec('plan view')).toBe('view:plan');
    expect(spec('pilot 3d')).toBe('view:orbit');
    expect(spec('show traffic')).toBe('lens:flow');
    expect(spec('enter mechanical workshop')).toBe('goto:building:b_workshop');
    expect(spec('back to the site')).toBe('goto:site:site');
  });
  it('holds back anything else', () => {
    expect(spec('walk')).toBeNull();
    expect(spec('go to M4')).toBeNull();
    expect(spec('move M4 left')).toBeNull();
    expect(spec('play a day')).toBeNull();
    expect(spec('what is the score')).toBeNull();
    expect(spec('plan view and play a day')).toBeNull();
    expect(spec('plan')).toBe('view:plan');
    expect(spec('go to the')).toBeNull();
  });
});

describe('text helpers', () => {
  it('strips wake words', () => {
    expect(stripWake('Pilot, plan view')).toBe('plan view');
    expect(stripWake('hey jarvis: show traffic')).toBe('show traffic');
    expect(stripWake('Pilot')).toBe('');
    expect(stripWake('pilots lounge')).toBe('pilots lounge');
  });
  it('tells questions from orders', () => {
    expect(isQuestion('is the corridor clear')).toBe(true);
    expect(isQuestion('can you show traffic')).toBe(false);
    expect(isQuestion('could we tow now')).toBe(true);
    expect(isQuestion('rotate M4 90')).toBe(false);
  });
  it('splits compound requests', () => {
    expect(splitCompound('show traffic and then play a day')).toEqual(['show traffic', 'play a day']);
    expect(splitCompound('plan view, then walk')).toEqual(['plan view', 'walk']);
    expect(splitCompound('move M4 2.5 m left')).toEqual(['move M4 2.5 m left']);
  });
});

describe('spoken requests as recognisers write them', () => {
  const one = (t: string, c: ClassifyContext = ctx) => { const d = classify(t, P, c); return d.route === 'reflex' ? d.acts : null; };
  const goto = (t: string) => { const a = one(t); return a && a[0].kind === 'app' ? commandKey(a[0].cmd) : null; };

  it('reads amounts said as words', () => {
    expect(one('shift A5 two metres right')?.[0]).toMatchObject({ kind: 'nudge', itemId: 'it_a5', dx: 2, dy: 0 });
    expect(one('turn M4 forty five degrees')?.[0]).toMatchObject({ kind: 'layout', intent: { kind: 'rotate', itemId: 'it_m4', angle: 45 } });
    const refs: DeixisRefs = { selection: [{ kind: 'item', id: 'it_a5', label: 'A5' }], hover: null, last: null, point: null };
    expect(one('turn it around', { ...ctx, refs })?.[0]).toMatchObject({ kind: 'layout', intent: { kind: 'rotate', itemId: 'it_a5', angle: 180 } });
  });

  it('ignores hesitations and joins spelled or run-together tags', () => {
    expect(one('uh place a work bench near em four')?.[0]).toMatchObject({ kind: 'layout', intent: { kind: 'place', assetId: 'bench', target: { id: 'it_m4' } } });
    expect(one('um plan view please')?.map(kindOf)).toEqual(['view']);
    expect(one('pilot, uh, show the safety lens')?.map(kindOf)).toEqual(['lens']);
    expect(one('move a five one meter right')?.[0]).toMatchObject({ kind: 'nudge', itemId: 'it_a5', dx: 1 });
    expect(one('Rotate M490.')?.[0]).toMatchObject({ kind: 'layout', intent: { kind: 'rotate', itemId: 'it_m4', angle: 90 } });
  });

  it('fixes sound-alikes of commands', () => {
    expect(goto('go too site')).toBe('goto:site:site');
    expect(goto('go to the side')).toBe('goto:site:site');
    expect(one('shoe traffic')?.map(kindOf)).toEqual(['lens']);
    expect(one('play a die')?.map(kindOf)).toEqual(['sim']);
    expect(one('three d view')?.map(kindOf)).toEqual(['view']);
    expect(one('side view')?.map(kindOf)).toEqual(['view']);
  });

  it('understands short simulation orders and "come back to"', () => {
    expect(one('pause')?.[0]).toMatchObject({ kind: 'app', cmd: { kind: 'sim', run: 'stop' } });
    expect(one('resume')?.[0]).toMatchObject({ kind: 'app', cmd: { kind: 'sim', run: 'play' } });
    expect(one('add a shift')?.[0]).toMatchObject({ kind: 'app', cmd: { kind: 'sim', extraShift: true } });
    expect(one('add an extra shift')?.[0]).toMatchObject({ kind: 'app', cmd: { kind: 'sim', extraShift: true } });
    expect(one('go to site, then come back to mechanical workshop')?.map(kindOf)).toEqual(['goto', 'goto']);
  });

  it('sends weather for another place to the brain, keeps the site forecast local', () => {
    expect(classify("what's the weather in Paris", P, ctx).route).toBe('brain');
    expect(one('can we tow outside now')?.map(kindOf)).toEqual(['ask:weather']);
    expect(one("what's the weather tomorrow")?.map(kindOf)).toEqual(['ask:weather']);
  });

  it('answers a status question about one item for that item', () => {
    expect(one('is M4 blocked')?.[0]).toMatchObject({ kind: 'ask', topic: 'status', itemId: 'it_m4' });
    const refs: DeixisRefs = { selection: [{ kind: 'item', id: 'it_a5', label: 'A5' }], hover: null, last: null, point: null };
    expect(one('is this blocked', { ...ctx, refs })?.[0]).toMatchObject({ kind: 'ask', topic: 'status', itemId: 'it_a5' });
    expect(one('are there any problems')?.[0]).not.toHaveProperty('itemId');
  });

  it('does not place an unrelated item for something the catalogue lacks', () => {
    expect(classify('place a crane on the roof', P, ctx).route).toBe('brain');
    expect(classify('place a crane on the roof', P, { ...ctx, smart: false }).route).toBe('none');
    expect(one('place a workbench near M4')?.map(kindOf)).toEqual(['place']);
  });

  it('carries a count on placements the parser reads as one', () => {
    expect(classify('place two workbenches near M4', P, ctx)).toMatchObject({ route: 'reflex', acts: [{ kind: 'layout', count: 2 }] });
    expect(classify('place four workbenches along the north wall', P, ctx)).toMatchObject({ route: 'reflex', acts: [{ kind: 'layout', count: 4, arrange: 'wall', side: 'north' }] });
    expect(classify('add two tool trolleys and paint them red', P, ctx).route).toBe('brain');
    expect(one('fit two workbenches near storage without reducing the corridor', { ...ctx, smart: false })?.[0]).toMatchObject({ kind: 'layout', count: 2, intent: { kind: 'place', assetId: 'bench' } });
    expect(one('place a workbench near M4', { ...ctx, smart: false })?.[0]).not.toHaveProperty('count');
  });
});

describe('only exact reflexes while the brain is available', () => {
  const S = commitActive(sampleSite());
  const site = { view: 'site' as const, theme: 'light' as const, smart: true };
  const offline = { ...ctx, smart: false };
  const route = (t: string, p = P, c: ClassifyContext = ctx) => { const d = classify(t, p, c); return d.route === 'reflex' ? `reflex${d.exact ? '' : '~'}` : `${d.route}:${d.why}`; };

  it('never reads a negative, zero, fractional, vague or absurd count as another number', () => {
    for (const t of ['place minus five benches', 'place -5 benches', 'place negative two benches', 'place zero benches', 'place 0 benches',
      'place half a bench', 'place a few benches', 'place some benches', 'place benches', 'place 500 benches', 'add a billion pallets', 'add a dozen racks']) {
      expect(route(t), t).toBe('brain:count');
      expect(route(t, P, offline), t).toBe('none:count');
    }
    expect(classify('place two benches', P, ctx)).toMatchObject({ route: 'reflex', exact: true, acts: [{ kind: 'layout', count: 2 }] });
    expect(classify('add one more bench near M4', P, ctx)).toMatchObject({ route: 'reflex', exact: true });
    // Beyond a dozen the brain plans it; without the brain the arranger still places exactly that many or says how many fit.
    expect(route('place twenty benches')).toBe('brain:count');
    expect(classify('place twenty benches', P, offline)).toMatchObject({ route: 'reflex', acts: [{ kind: 'layout', count: 20 }] });
  });

  it('does not add a building because the request mentions one', () => {
    expect(route('put a jet on the office roof', S, site)).toBe('brain:unknown');
    expect(route('put a jet on the office roof', S, { ...site, smart: false })).toBe('none:unknown');
    expect(route('add a billion pallets to the warehouse', S, { ...site, view: 'orbit' })).toBe('brain:count');
    expect(route('add a pallet to the warehouse', P)).toBe('brain:partial'); // the warehouse is not the open building
    expect(classify('add an office near the main gate', S, site)).toMatchObject({ route: 'reflex', exact: true, acts: [{ intent: { kind: 'sitePlace', template: 'office' } }] });
  });

  it('takes a site route only with both stops, read to the right dock', () => {
    const d = classify('add a truck route from the main gate to dock 3', S, site);
    expect(d).toMatchObject({ route: 'reflex', exact: true, acts: [{ kind: 'app', cmd: { kind: 'route', mover: 'truck', from: { elementId: 'e_gate' }, to: { elementId: 'e_dock3' } } }] });
    expect(route('add a truck route', S, site)).toBe('brain:vague');
    expect(route('add a truck route', S, { ...site, smart: false })).toBe('reflex~');
  });

  it('hands a compound with a question or a part it cannot do to the brain, whole', () => {
    expect(route('turn on the solar overlay and tell me which roof is best for panels', S, site)).toBe('brain:partial');
    expect(route('turn on the solar overlay and tell me which roof is best for panels', S, { ...site, smart: false })).toBe('none:partial');
    expect(route('turn on the solar overlay', S, site)).toBe('reflex');
    expect(classify('show traffic and tell me the bottleneck', P, ctx)).toMatchObject({ route: 'reflex', exact: true, acts: [{ kind: 'app' }, { kind: 'ask', topic: 'bottleneck' }] });
    expect(route('put a bench next to A2 and paint it red')).toBe('brain:partial');
    expect(route('place a bench near M4 and keep the corridor clear')).toBe('brain:vague');
    expect(route('place a bench near M4 and keep the corridor clear', P, offline)).toBe('reflex~');
  });

  it('sends vague requests to the brain and reads them safely without it', () => {
    expect(route('clean up this mess')).toBe('brain:partial');
    expect(route('clean up this mess', P, offline)).toBe('none:partial');
    expect(route('tidy this room', P, offline)).toBe('reflex~');
    const refs: DeixisRefs = { selection: [{ kind: 'item', id: 'it_a5', label: 'A5' }], hover: null, last: null, point: null };
    expect(route('tidy this room', P, { ...ctx, refs })).toBe('reflex');
    expect(route('move M4', P, offline)).toBe('reflex~');
    expect(route('move the warehouse', S, site)).toBe('brain:vague');
    expect(classify('move the warehouse next to the main gate', S, site)).toMatchObject({ route: 'reflex', exact: true, acts: [{ intent: { kind: 'siteMove', buildingId: 'b_warehouse', target: { id: 'e_gate' } } }] });
  });

  it('refuses a reading that would drop a word of the request', () => {
    for (const t of ['move the benches next to M1', 'duplicate A2 three times', 'rotate M4 to face north', 'put a bench behind M4',
      'add two machines', 'simulate a day where M4 breaks down', 'how does the bottleneck change if I add a second mill']) {
      expect(classify(t, P, ctx).route, t).toBe('brain');
      expect(classify(t, P, offline).route, t).toBe('none');
    }
    const them: DeixisRefs = { selection: ['A2', 'A3', 'A5'].map(l => ({ kind: 'item' as const, id: `it_${l.toLowerCase()}`, label: l })), hover: null, last: null, point: null };
    expect(route('move them 2 m east', P, { ...ctx, refs: them })).toBe('brain:partial');
  });

  it('keeps clear commands instant and exact', () => {
    for (const t of ['plan view', 'show traffic', 'go to the tool store', 'enter mechanical workshop', 'play a day', 'what is the score',
      'rotate M4 90', 'move M4 2 m left', 'undo the last 3', 'put a bench next to A2', 'fit a 6 x 3 m jig in zone 4']) expect(route(t), t).toBe('reflex');
    expect(classify('rotate M4 minus 90', P, ctx)).toMatchObject({ route: 'reflex', acts: [{ intent: { kind: 'rotate', angle: -90 } }] });
    expect(classify('put a bench along the north wall', P, ctx)).toMatchObject({ route: 'reflex', exact: true, acts: [{ arrange: 'wall', side: 'north', intent: { assetId: 'bench' } }] });
    expect(speculative('show traffic for the welded frame', P, ctx)).toBeNull();
  });
});
