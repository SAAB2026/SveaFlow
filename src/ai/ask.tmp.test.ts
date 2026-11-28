import { it } from 'vitest';
import { sampleSite } from '../data/sampleSite';
import { parseAppCommand, suggest, closest, proposeRoute } from './commands';
import { parseCommand } from './parse';
import { propose } from './planner';
import { enterBuilding, resolvedBuildings } from '../core/site';

it('prints', () => {
  const p = sampleSite();
  console.log('buildings', resolvedBuildings(p).map(b => b.name), 'elements', p.site.elements.map(e => `${e.kind}:${e.name ?? ''}`));
  const qs = ['go to the assembly hall', 'show the warehouse', 'back to the site', 'show me M4', 'open the globe', 'plan view', 'walk', 'front view',
    'show traffic', 'blueprint', 'safety view', 'play a day', 'run at triple demand', 'stop the day', 'show the sun at 8 in December', 'wind', 'solar roofs',
    'load the airfield', 'open presets', 'show flows', 'add a truck route from the gate to the warehouse dock', 'tidy this room', 'rotate M4', 'delete V7',
    'duplicate A2', 'export STEP', 'site plan pdf', 'save a version', 'compare with the last version', 'dark mode', 'Fit a jig near storage', 'Move M4 next to M3',
    'Shorten the flow', 'What blocks the corridor?', 'Add an office near the gate', 'Where should a new hangar go?', 'M4', 'storage', 'reduce walking distance', 'show crossings'];
  for (const q of qs) {
    const c = parseAppCommand(q, p, { view: 'site' });
    const desc = c ? (c.kind === 'goto' ? `goto ${c.place.kind}:${c.place.label}` : JSON.stringify(c).slice(0, 140)) : `layout:${parseCommand(q, p, { view: 'site' }).kind}`;
    console.log(q.padEnd(58), '→', desc);
  }
  const r = parseAppCommand('add a truck route from the gate to the warehouse dock', p, { view: 'site' });
  if (r?.kind === 'route') console.log('route', JSON.stringify(proposeRoute(r, p).proposals.map(x => [x.title, x.checks])));
  for (const q of ['war', 'sun', 'exp', 'tid', 'm4', 'dark', 'pla']) console.log('suggest', q, suggest(q, p, { view: 'site' }).map(s => s.label));
  console.log('closest', closest('make it look nicer at night', p).map(s => s.label));
  // hall
  const b = resolvedBuildings(p).find(x => x.doc.items.length > 4) ?? resolvedBuildings(p)[0];
  const h = enterBuilding(p, b.id);
  const labels = h.items.map(i => i.label).filter(Boolean);
  console.log('hall', b.name, labels.slice(0, 12));
  const a2 = labels[1];
  for (const q of [`duplicate ${a2}`, 'tidy this room', `line up ${labels[0]} ${labels[1]} ${labels[2]}`]) {
    const intent = parseCommand(q, h);
    const res = propose(intent, h, { selection: h.items.slice(0, 3).map(i => i.id) });
    console.log(q, '→', intent.kind, JSON.stringify(res.infeasible ?? res.proposals.map(x => [x.title, x.feasible, x.checks.map(c => c.text)])).slice(0, 400));
  }
});
