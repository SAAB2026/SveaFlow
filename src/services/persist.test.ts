import { describe, it, expect } from 'vitest';
import { serialize, parseProject, encodeShare, decodeShare } from './persist';
import { sampleWorkshop } from '../data/sampleWorkshop';

describe('persist', () => {
  it('round-trips through JSON', () => {
    const p = sampleWorkshop();
    const q = parseProject(serialize(p));
    expect(q.id).toBe(p.id);
    expect(q.items.map(i => [i.id, i.position, i.rotation, i.size]))
      .toEqual(p.items.map(i => [i.id, i.position, i.rotation, i.size]));
    expect(q.hall.width).toBe(p.hall.width);
  });
  it('round-trips through share links', () => {
    const p = sampleWorkshop();
    const q = decodeShare(encodeShare(p))!;
    expect(q.items).toEqual(p.items);
    expect(q.zones.length).toBe(p.zones.length);
  });
  it('rejects bad input', () => {
    expect(() => parseProject('nope')).toThrow();
    expect(() => parseProject('{"schema":"x"}')).toThrow();
    expect(decodeShare('garbage')).toBeNull();
  });
});
