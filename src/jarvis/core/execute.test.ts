import { beforeEach, describe, expect, it } from 'vitest';
import { useStore } from '../../core/store';
import { findConflicts } from '../../analysis/checks';
import { sampleWorkshopProject } from '../../data/sampleWorkshop';
import { useJarvis } from '../contract';
import { execute } from './execute';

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

  it('runs a counted command phrase as that many placements', async () => {
    const before = st().project.items.length;
    const r = await execute({ name: 'command', input: { phrase: 'fit two workbenches near storage without reducing the corridor', why: 'Benches' } });
    expect(r.ok).toBe(true);
    expect(r.edit).toBe(true);
    expect(st().project.items.length).toBe(before + 2);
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
