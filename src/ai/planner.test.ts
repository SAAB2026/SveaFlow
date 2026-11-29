import { describe, expect, it } from 'vitest';
import type { Item, Project } from '../core/types';
import { applyOp } from '../core/store';
import { footprint, polysOverlap } from '../core/geometry';
import { clearanceZone, corridorWidth, findConflicts } from '../analysis/checks';
import { sampleWorkshop } from '../data/sampleWorkshop';
import { parseCommand } from './parse';
import { propose, type PlanProposal } from './planner';

const sample = () => sampleWorkshop();
const after = (p: Project, pr: PlanProposal) => pr.ops.reduce(applyOp, p);
const errors = (p: Project) => findConflicts(p).filter(c => c.severity === 'error').length;

/** Independent geometric check of every changed item in the applied proposal. */
function assertValid(p: Project, pr: PlanProposal) {
  const q = after(p, pr);
  const changed = q.items.filter(i => !p.items.some(o => o.id === i.id && o.position.x === i.position.x && o.position.y === i.position.y && o.rotation === i.rotation));
  for (const it of changed) {
    const fp = footprint(it);
    for (const v of fp) {
      expect(v.x).toBeGreaterThanOrEqual(-1e-6);
      expect(v.y).toBeGreaterThanOrEqual(-1e-6);
      expect(v.x).toBeLessThanOrEqual(q.hall.width + 1e-6);
      expect(v.y).toBeLessThanOrEqual(q.hall.depth + 1e-6);
    }
    for (const o of q.items) if (o.id !== it.id) expect(polysOverlap(fp, footprint(o)), `${it.label} overlaps ${o.label}`).toBe(false);
    for (const z of q.zones.filter(z => z.kind === 'corridor' || z.hard)) {
      expect(polysOverlap(clearanceZone(it, q.library), z.polygon), `${it.label} access in ${z.name}`).toBe(false);
    }
  }
  for (const z of q.zones.filter(z => z.kind === 'corridor')) {
    const w = corridorWidth(q, z);
    expect(w.min).toBeGreaterThanOrEqual(Math.min(w.required, corridorWidth(p, z).min) - 1e-6);
  }
  expect(errors(q)).toBeLessThanOrEqual(errors(p));
}

describe('parseCommand', () => {
  const p = sample();
  it('reads placement with target and corridor phrase', () => {
    const i = parseCommand('Fit a sub-assembly jig near storage without reducing the corridor', p);
    expect(i.kind).toBe('place');
    if (i.kind !== 'place') return;
    expect(i.assetId).toBe('jig-small');
    expect(i.target?.kind).toBe('zone');
    expect(i.keepCorridor).toBe(true);
  });
  it('keeps the sign of a turn', () => {
    expect(parseCommand('rotate M4 -90', p)).toMatchObject({ kind: 'rotate', itemId: 'it_m4', angle: -90 });
    expect(parseCommand('rotate M4 minus 90', p)).toMatchObject({ kind: 'rotate', angle: -90 });
    expect(parseCommand('rotate M4 90', p)).toMatchObject({ kind: 'rotate', angle: 90 });
  });
  it('reads moves, rotations, flows and corridor checks', () => {
    const mv = parseCommand('Move M4 next to M3', p);
    expect(mv).toMatchObject({ kind: 'move', itemId: 'it_m4', target: { kind: 'item', id: 'it_m3' } });
    expect(parseCommand('rotate A1 90', p)).toMatchObject({ kind: 'rotate', itemId: 'it_a1', angle: 90 });
    expect(parseCommand('Shorten the flow', p).kind).toBe('optimiseFlow');
    expect(parseCommand('What blocks the corridor?', p).kind).toBe('checkCorridor');
    expect(parseCommand('Flytta M4 bredvid M3', p).kind).toBe('move');
    expect(parseCommand('Fit a 15 m jig', p)).toMatchObject({ kind: 'place', size: { w: 15 } });
  });
  it('returns suggestions for nonsense', () => {
    const i = parseCommand('make it pretty', p);
    expect(i.kind).toBe('unknown');
    if (i.kind === 'unknown') expect(i.suggestions.length).toBeGreaterThan(0);
  });
});

describe('propose', () => {
  it('places a sub-assembly jig near storage without breaking constraints', () => {
    const p = sample();
    const r = propose(parseCommand('Fit a sub-assembly jig near storage without reducing the corridor', p), p);
    expect(r.proposals.length).toBeGreaterThan(0);
    for (const pr of r.proposals) { expect(pr.feasible).toBe(true); assertValid(p, pr); }
    const pos = r.proposals.map(pr => (pr.ghostItems[0] as Item).position);
    for (let a = 0; a < pos.length; a++) for (let b = a + 1; b < pos.length; b++) expect(Math.hypot(pos[a].x - pos[b].x, pos[a].y - pos[b].y)).toBeGreaterThanOrEqual(1.5);
    expect(r.proposals[0].facts.some(f => f.startsWith('Corridor stays'))).toBe(true);
  });

  it('keeps every proposal valid for moves, rotations and flow changes', () => {
    const p = sample();
    for (const cmd of ['Move M4 next to M3', 'Fit a workbench near loading', 'Fit a robot near M5', 'Rotate M4 90', 'Shorten the flow', 'Align A2 V4 A3']) {
      const r = propose(parseCommand(cmd, p), p);
      for (const pr of r.proposals) if (pr.feasible && pr.ops.length) assertValid(p, pr);
    }
  });

  it('reports an impossible request with a measured reason', () => {
    const p = sample();
    const r = propose(parseCommand('Fit a 15 m jig near storage', p), p);
    expect(r.proposals).toHaveLength(0);
    expect(r.infeasible?.reason).toMatch(/Largest free area .* is \d+(\.\d)? × \d+(\.\d)? m; the .* needs 15\.0 × 3\.5 m/);
    expect(r.infeasible?.suggestions.length).toBeGreaterThan(0);
  });

  it('shortens the flow by a routed amount', () => {
    const p = sample();
    const r = propose({ kind: 'optimiseFlow' }, p);
    if (r.proposals.length) expect(r.proposals[0].facts[0]).toMatch(/Flow travel \d+ → \d+ m\/day/);
    else expect(r.infeasible?.reason).toBeTruthy();
  });

  it('reports the corridor', () => {
    const p = sample();
    const r = propose({ kind: 'checkCorridor' }, p);
    expect(r.proposals[0].title).toBe('Main corridor');
    expect(r.proposals[0].facts[0]).toMatch(/Narrowest point 1\.90 m/);
  });
});

describe('alternatives a user can tell apart', () => {
  it('place options have distinct titles, without bare letters when names differ', () => {
    for (const text of ['fit a small jig near storage', 'add a workbench', 'add a tool cabinet near M4', 'place a pallet']) {
      const p = sample();
      const intent = parseCommand(text, p);
      if (intent.kind !== 'place') continue;
      const r = propose(intent, p);
      const titles = r.proposals.map(x => x.title);
      expect(new Set(titles).size, text).toBe(titles.length);
      if (titles.some(t => /^[A-F] · /.test(t))) expect(new Set(titles.map(t => t.replace(/^[A-F] · /, ''))).size, text).toBeLessThan(titles.length);
    }
  });
});
