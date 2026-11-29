import { beforeEach, describe, expect, it } from 'vitest';
import { useStore } from '../core/store';
import { commitActive } from '../core/site';
import { sampleSite } from '../data/sampleSite';
import { parseAppCommand } from './commands';
import { runAppCommand } from './runCommand';

const st = () => useStore.getState();
const command = (text: string) => parseAppCommand(text, st().project, { view: 'site' })!;

describe('site routes asked for in words', () => {
  beforeEach(() => {
    st().load(commitActive(sampleSite()));
    useStore.setState({ view: 'site' });
  });

  it('adds the route when both stops are named, as one undo step', () => {
    const cmd = command('add a truck route from the main gate to dock 3');
    expect(cmd).toMatchObject({ kind: 'route', mover: 'truck', from: { elementId: 'e_gate' }, to: { elementId: 'e_dock3' } });
    const flows = st().project.site.flows.length, past = st().past.length;
    expect(runAppCommand(cmd).fail).toBeFalsy();
    expect(st().project.site.flows).toHaveLength(flows + 1);
    expect(st().project.site.flows.at(-1)).toMatchObject({ mover: 'truck', stops: [{ elementId: 'e_gate' }, { elementId: 'e_dock3' }] });
    expect(st().past.length).toBe(past + 1);
    st().undo();
    expect(st().project.site.flows).toHaveLength(flows);
  });

  it('does not claim a route it has not made', () => {
    const flows = st().project.site.flows.length;
    expect(runAppCommand(command('add a truck route'))).toEqual({ chip: 'Pick the stops', fail: true });
    expect(runAppCommand(command('add a truck route from the main gate to the moon'))).toEqual({ chip: 'Pick the other stop', fail: true });
    expect(st().project.site.flows).toHaveLength(flows);
  });
});
