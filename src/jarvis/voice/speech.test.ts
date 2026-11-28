import { describe, expect, it } from 'vitest';
import { SpeechQueue, chunkSpeech, splitSentences, type SpeechItem } from './speech';

describe('splitSentences', () => {
  it('splits on sentence ends', () => {
    expect(splitSentences('Done. Bench placed near M4! Anything else?')).toEqual(['Done.', 'Bench placed near M4!', 'Anything else?']);
  });

  it('keeps decimals, abbreviations and initials inside a sentence', () => {
    expect(splitSentences('Moved it 2.5 m left, e.g. toward storage. Next.')).toEqual(['Moved it 2.5 m left, e.g. toward storage.', 'Next.']);
    expect(splitSentences('Zone A. is clear.')).toEqual(['Zone A. is clear.']);
  });

  it('handles text without a final stop and collapses whitespace', () => {
    expect(splitSentences('  one\n two  ')).toEqual(['one two']);
    expect(splitSentences('')).toEqual([]);
  });
});

describe('chunkSpeech', () => {
  it('merges short sentences up to the limit', () => {
    expect(chunkSpeech('Done. Placed it. Corridor stays clear.', 200)).toEqual(['Done. Placed it. Corridor stays clear.']);
    expect(chunkSpeech('Aaaa bbbb. Cccc dddd.', 12)).toEqual(['Aaaa bbbb.', 'Cccc dddd.']);
  });

  it('breaks an over-long sentence at a comma, else a space', () => {
    const parts = chunkSpeech('first part of the line, second part of the line', 30);
    expect(parts).toEqual(['first part of the line,', 'second part of the line']);
    for (const p of chunkSpeech('word '.repeat(40), 30)) expect(p.length).toBeLessThanOrEqual(30);
  });
});

/** A fake player: each piece finishes when the test releases it. */
function harness() {
  const log: string[] = [];
  const busy: boolean[] = [];
  const open = new Map<string, () => void>();
  const prepared: string[] = [];
  const q = new SpeechQueue({
    play: (item: SpeechItem, signal) => new Promise<void>(resolve => {
      log.push(`play:${item.text}${item.first ? '*' : ''}`);
      open.set(item.text, resolve);
      signal.addEventListener('abort', () => { log.push(`abort:${item.text}`); resolve(); });
    }),
    prepare: item => prepared.push(item.text),
    onBusy: b => busy.push(b),
    max: 12,
  });
  const finish = async (text: string) => { open.get(text)?.(); await new Promise(r => setTimeout(r, 0)); };
  return { q, log, busy, finish, prepared };
}

describe('SpeechQueue', () => {
  it('plays pieces in order, prefetches the next, resolves after the last piece', async () => {
    const h = harness();
    let done = false;
    const p = h.q.push('Aaaa bbbb. Cccc dddd.').then(() => { done = true; });
    expect(h.log).toEqual(['play:Aaaa bbbb.*']);
    expect(h.prepared).toEqual(['Cccc dddd.']);
    expect(h.busy).toEqual([true]);
    await h.finish('Aaaa bbbb.');
    expect(h.log).toEqual(['play:Aaaa bbbb.*', 'play:Cccc dddd.']);
    expect(done).toBe(false);
    await h.finish('Cccc dddd.');
    await p;
    expect(done).toBe(true);
    expect(h.busy).toEqual([true, false]);
  });

  it('queues a second line behind the first', async () => {
    const h = harness();
    void h.q.push('One.');
    void h.q.push('Two.');
    expect(h.q.pending).toBe(1);
    await h.finish('One.');
    expect(h.log).toEqual(['play:One.*', 'play:Two.*']);
  });

  it('interrupt drops the queue, aborts the current piece and keeps the pilot busy', async () => {
    const h = harness();
    const first = h.q.push('One.');
    void h.q.push('Two.');
    void h.q.push('Now.', true);
    await first; // dropped lines resolve
    expect(h.log).toEqual(['play:One.*', 'abort:One.', 'play:Now.*']);
    expect(h.q.pending).toBe(0);
    expect(h.busy).toEqual([true]); // no idle flicker between the two
  });

  it('clear stops everything and reports idle', async () => {
    const h = harness();
    const p = h.q.push('First one. Second one.');
    h.q.clear();
    await p;
    expect(h.q.active).toBe(false);
    expect(h.q.pending).toBe(0);
    expect(h.busy).toEqual([true, false]);
    expect(h.log).toEqual(['play:First one.*', 'abort:First one.']);
  });

  it('an empty line resolves at once', async () => {
    const h = harness();
    await h.q.push('   ');
    expect(h.log).toEqual([]);
  });
});
