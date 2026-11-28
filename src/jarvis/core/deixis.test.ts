import { describe, expect, it } from 'vitest';
import { resolveDeixis, NO_REFS, type DeixisRefs, type Ref } from './deixis';

const M4: Ref = { kind: 'item', id: 'it_m4', label: 'M4', at: { x: 8.2, y: 3.1 } };
const A2: Ref = { kind: 'item', id: 'it_a2', label: 'A2' };
const A3: Ref = { kind: 'item', id: 'it_a3', label: 'A3' };
const P3: Ref = { kind: 'item', id: 'it_p3', label: 'P3' };
const refs = (r: Partial<DeixisRefs>): DeixisRefs => ({ ...NO_REFS, ...r });
const text = (t: string, r: Partial<DeixisRefs>) => resolveDeixis(t, refs(r)).text;

describe('pointing words', () => {
  it('"this" and "that" take the selection first', () => {
    expect(text('move this next to M1', { selection: [M4], hover: A2, last: P3 })).toBe('move M4 next to M1');
    expect(text('rotate that 90', { selection: [M4] })).toBe('rotate M4 90');
    expect(text('rotate this machine 90', { selection: [M4] })).toBe('rotate M4 90');
    expect(text('remove that one', { selection: [M4] })).toBe('remove M4');
  });

  it('falls back to hover, then the last referenced target, then the item under the pointer', () => {
    expect(text('rotate this', { hover: A2, last: P3 })).toBe('rotate A2');
    expect(text('delete it', { last: P3 })).toBe('delete P3');
    expect(text('show me this', { nearPoint: M4 })).toBe('show me M4');
  });

  it('"it" only as an object', () => {
    expect(text('move it next to M1', { selection: [M4] })).toBe('move M4 next to M1');
    expect(text('put a bench next to it', { last: M4 })).toBe('put a bench next to M4');
    expect(text('is it blocked', { selection: [M4] })).toBe('is it blocked');
    expect(text('make it nicer', { selection: [M4] })).toBe('make it nicer');
  });

  it('"these" and "them" take the whole selection', () => {
    expect(text('align these', { selection: [A2, A3, M4] })).toBe('align A2 A3 M4');
    expect(text('remove them', { selection: [A2, A3] })).toBe('remove A2 A3');
    expect(text('align these items', { selection: [A2, A3] })).toBe('align A2 A3');
  });

  it('leaves conjunctions and place nouns alone', () => {
    expect(text('fit a jig so that the corridor stays clear', { selection: [M4] })).toBe('fit a jig so that the corridor stays clear');
    expect(text('tidy this room', { selection: [M4] })).toBe('tidy this room');
    expect(text('check that nothing blocks', { selection: [M4] })).toBe('check that nothing blocks');
  });

  it('"here" and "there" prefer the floor point under the pointer', () => {
    const d = resolveDeixis('put a bench here', refs({ point: { x: 6, y: 10 }, selection: [M4] }));
    expect(d.text).toBe('put a bench');
    expect(d.point).toEqual({ x: 6, y: 10 });
    const o = resolveDeixis('move M4 over there', refs({ point: { x: 2, y: 3 } }));
    expect(o.text).toBe('move M4');
    expect(o.point).toEqual({ x: 2, y: 3 });
  });

  it('without a pointer, "here" means near the hovered or selected item', () => {
    expect(text('put a cabinet here', { hover: A2 })).toBe('put a cabinet near A2');
    expect(text('put a cabinet next to here', { selection: [A2] })).toBe('put a cabinet next to A2');
    expect(text('go there', { last: M4 })).toBe('go to M4');
  });

  it('leaves "there is" and "is there" as they are', () => {
    expect(text('is there room for a jig', { point: { x: 1, y: 1 }, selection: [M4] })).toBe('is there room for a jig');
    expect(text('there is a problem', { selection: [M4] })).toBe('there is a problem');
  });

  it('changes nothing without a referent', () => {
    const d = resolveDeixis('move this next to M1', NO_REFS);
    expect(d.text).toBe('move this next to M1');
    expect(d.changed).toBe(false);
  });

  it('keeps punctuation attached to the replaced word', () => {
    expect(text('rotate it, then show traffic', { selection: [M4] })).toBe('rotate M4, then show traffic');
  });
});
