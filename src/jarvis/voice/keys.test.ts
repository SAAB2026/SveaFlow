import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOLD_MS, PTT_KEY, createPttKey, isTyping } from './keys';

describe('hold V to talk', () => {
  let calls: boolean[];
  let k: ReturnType<typeof createPttKey>;
  beforeEach(() => {
    vi.useFakeTimers();
    calls = [];
    k = createPttKey(d => calls.push(d));
  });
  afterEach(() => vi.useRealTimers());

  it('uses V', () => expect(PTT_KEY).toBe('v'));

  it('talks only once V is held, and stops on release', () => {
    k.keydown({ key: 'v' });
    vi.advanceTimersByTime(HOLD_MS - 1);
    expect(calls).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(calls).toEqual([true]);
    k.keyup({ key: 'v' });
    expect(calls).toEqual([true, false]);
  });

  it('a quick tap never opens the mic', () => {
    k.keydown({ key: 'v' });
    vi.advanceTimersByTime(80);
    k.keyup({ key: 'v' });
    vi.advanceTimersByTime(1000);
    expect(calls).toEqual([]);
  });

  it('ignores key repeat while held', () => {
    k.keydown({ key: 'v' });
    vi.advanceTimersByTime(HOLD_MS);
    for (let i = 0; i < 10; i++) k.keydown({ key: 'v', repeat: true });
    vi.advanceTimersByTime(2000);
    expect(calls).toEqual([true]);
    k.keyup({ key: 'v' });
    expect(calls).toEqual([true, false]);
  });

  it('leaves Ctrl+V and Cmd+V to paste', () => {
    k.keydown({ key: 'v', ctrlKey: true });
    k.keydown({ key: 'v', metaKey: true });
    k.keydown({ key: 'v', altKey: true });
    vi.advanceTimersByTime(1000);
    expect(calls).toEqual([]);
  });

  it('a modifier pressed during the wait cancels the hold', () => {
    k.keydown({ key: 'v' });
    k.keydown({ key: 'Control', ctrlKey: true });
    vi.advanceTimersByTime(1000);
    expect(calls).toEqual([]);
  });

  it('never triggers while typing', () => {
    for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT']) k.keydown({ key: 'v', target: { tagName } as unknown as EventTarget });
    k.keydown({ key: 'v', target: { tagName: 'DIV', isContentEditable: true } as unknown as EventTarget });
    vi.advanceTimersByTime(1000);
    expect(calls).toEqual([]);
    expect(isTyping({ tagName: 'CANVAS' } as unknown as EventTarget)).toBe(false);
  });

  it('losing focus while held lets go, so the mic cannot stick', () => {
    k.keydown({ key: 'v' });
    vi.advanceTimersByTime(HOLD_MS);
    k.blur();
    expect(calls).toEqual([true, false]);
    expect(k.held).toBe(false);
    // The keyup that never arrived is not needed for the next press.
    k.keydown({ key: 'v' });
    vi.advanceTimersByTime(HOLD_MS);
    expect(calls).toEqual([true, false, true]);
  });

  it('losing focus during the wait cancels it', () => {
    k.keydown({ key: 'v' });
    k.blur();
    vi.advanceTimersByTime(1000);
    expect(calls).toEqual([]);
  });

  it('accepts Shift+V and a release reported as upper case', () => {
    k.keydown({ key: 'V' });
    vi.advanceTimersByTime(HOLD_MS);
    k.keyup({ key: 'V' });
    expect(calls).toEqual([true, false]);
  });
});
