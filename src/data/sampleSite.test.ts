import { describe, expect, it } from 'vitest';
import { propose } from '../ai/planner';
import { parseCommand } from '../ai/parse';
import { sampleSite } from './sampleSite';

describe('sample compound expansion plot', () => {
  const p = sampleSite();
  const ask = (t: string) => propose(parseCommand(t, p, { view: 'site' }), p);
  it('has room for a new warehouse near the gate', () => {
    expect(ask('add a warehouse near the gate').proposals.length).toBeGreaterThan(0);
  });
  it('has room for a new hangar', () => {
    expect(ask('where should a new hangar go?').proposals.length).toBeGreaterThan(0);
  });
});
