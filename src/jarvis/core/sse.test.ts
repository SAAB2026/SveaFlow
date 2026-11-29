import { describe, expect, it } from 'vitest';
import type { BrainEvent } from '../contract';
import { createSseParser, isBrainEvent } from './sse';

const EVENTS: BrainEvent[] = [
  { type: 'step', text: 'Checking corridor' },
  { type: 'tool', id: 'tu_1', name: 'place', input: { asset: 'workbench', near: 'M4', why: 'Bench beside the saw' } },
  { type: 'say', text: 'Bench placed. Corridor kept.' },
  { type: 'turn', stop: 'tool_use', content: [{ type: 'thinking', thinking: '', signature: 'c2ln\nbmF0dXJl' }, { type: 'tool_use', id: 'tu_1', name: 'place', input: { asset: 'workbench' } }] },
  { type: 'done', ms: 812, model: 'm', costUsd: 0.0012 },
];

function run(chunks: string[]) {
  const got: BrainEvent[] = [];
  const bad: string[] = [];
  const p = createSseParser(e => got.push(e), r => bad.push(r));
  for (const c of chunks) p.push(c);
  p.end();
  return { got, bad };
}

const streamOf = (sep: string, eol = '\n') => EVENTS.map(e => `data: ${JSON.stringify(e)}${eol}${sep}`).join('');

describe('SSE parser', () => {
  it('parses a whole stream in one chunk', () => {
    expect(run([streamOf('\n')]).got).toEqual(EVENTS);
  });

  it('survives a split at every character boundary', () => {
    const s = streamOf('\n');
    for (let k = 1; k < s.length; k++) {
      const { got, bad } = run([s.slice(0, k), s.slice(k)]);
      expect(got, `split at ${k}`).toEqual(EVENTS);
      expect(bad).toEqual([]);
    }
  });

  it('survives one character per chunk with CRLF line ends', () => {
    const s = streamOf('\r\n', '\r\n');
    const { got, bad } = run(s.split(''));
    expect(got).toEqual(EVENTS);
    expect(bad).toEqual([]);
  });

  it('splits between \\r and \\n without inventing a blank line', () => {
    const s = streamOf('\r\n', '\r\n');
    const at = s.indexOf('\r\n') + 1;
    expect(run([s.slice(0, at), s.slice(at)]).got).toEqual(EVENTS);
  });

  it('handles events without blank lines between them', () => {
    expect(run([streamOf('')]).got).toEqual(EVENTS);
  });

  it('ignores comments, other fields and keep-alives', () => {
    const s = `: ping\n\nevent: message\nid: 4\nretry: 100\n${streamOf('\n')}: bye\n`;
    expect(run([s]).got).toEqual(EVENTS);
  });

  it('accepts "data:" without a space and a final line without a newline', () => {
    const s = `data:${JSON.stringify(EVENTS[0])}\n\ndata: ${JSON.stringify(EVENTS[2])}`;
    expect(run([s]).got).toEqual([EVENTS[0], EVENTS[2]]);
  });

  it('joins one JSON object spread over several data lines', () => {
    const s = 'data: {"type":"say",\ndata: "text":"Two moved."}\n\n';
    expect(run([s]).got).toEqual([{ type: 'say', text: 'Two moved.' }]);
  });

  it('reports bad payloads instead of throwing', () => {
    const { got, bad } = run(['data: {"type":"unknown"}\n\n', 'data: not json\n\n', `data: ${JSON.stringify(EVENTS[2])}\n\n`]);
    expect(got).toEqual([EVENTS[2]]);
    expect(bad.length).toBe(2);
  });

  it('checks event shapes', () => {
    expect(isBrainEvent({ type: 'tool', id: 'x', name: 'move', input: {} })).toBe(true);
    expect(isBrainEvent({ type: 'tool', name: 'move' })).toBe(false);
    expect(isBrainEvent({ type: 'error', message: 'cap reached' })).toBe(true);
    expect(isBrainEvent({ type: 'say' })).toBe(false);
    expect(isBrainEvent(null)).toBe(false);
  });
});
