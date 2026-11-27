import type { WorkDay } from '../core/types';

// Discrete-event core shared by the day simulations: a binary heap ordered by (minute, seq) so events at
// the same minute run in the order they were scheduled, plus the working calendar (shifts minus breaks).
// Nothing here draws random numbers: the same input always gives the same event order.

export interface SimEvent<T> { t: number; seq: number; data: T }

const before = <T>(a: SimEvent<T>, b: SimEvent<T>) => a.t < b.t || (a.t === b.t && a.seq < b.seq);

export class EventHeap<T> {
  private h: SimEvent<T>[] = [];
  private next = 0;

  get size(): number { return this.h.length; }

  push(t: number, data: T): void {
    const ev: SimEvent<T> = { t, seq: this.next++, data };
    const h = this.h;
    let i = h.length;
    h.push(ev);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!before(ev, h[p])) break;
      h[i] = h[p];
      i = p;
    }
    h[i] = ev;
  }

  peek(): SimEvent<T> | undefined { return this.h[0]; }

  pop(): SimEvent<T> | undefined {
    const h = this.h;
    const top = h[0];
    const last = h.pop();
    if (!top || !last || h.length === 0) return top;
    let i = 0;
    const n = h.length;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= n) break;
      if (c + 1 < n && before(h[c + 1], h[c])) c++;
      if (!before(h[c], last)) break;
      h[i] = h[c];
      i = c;
    }
    h[i] = last;
    return top;
  }
}

/** Pops and handles events in (minute, seq) order until the heap is empty or the next event is after `until`. */
export function runEvents<T>(heap: EventHeap<T>, handle: (ev: SimEvent<T>) => void, until = Infinity): number {
  let n = 0;
  for (;;) {
    const ev = heap.peek();
    if (!ev || ev.t > until) return n;
    heap.pop();
    handle(ev);
    n++;
  }
}

// ---------------------------------------------------------------- working calendar

export const DEFAULT_DAY: WorkDay = { start: 360, end: 840, breaks: [{ start: 600, end: 630 }] };

export interface Scenario { extraShift: boolean; demandFactor: 1 | 2 | 3 }
export const BASE_SCENARIO: Scenario = { extraShift: false, demandFactor: 1 };
export const scenarioKey = (s: Scenario) => `${s.extraShift ? 2 : 1}x${s.demandFactor}`;

/** The shifts worked in a day: the project's day, plus an identical second shift straight after it when asked. */
export function shiftsFor(day: WorkDay | undefined, extraShift: boolean): WorkDay[] {
  const d = day ?? DEFAULT_DAY;
  if (!extraShift) return [d];
  const len = d.end - d.start;
  return [d, { start: d.start + len, end: d.end + len, breaks: d.breaks.map(b => ({ start: b.start + len, end: b.end + len })) }];
}

export class Calendar {
  /** Sorted, disjoint working windows [start, end) in minutes from midnight. */
  readonly windows: [number, number][];
  readonly start: number;
  readonly end: number;
  readonly working: number;

  constructor(shifts: WorkDay[]) {
    const raw: [number, number][] = [];
    for (const s of shifts) {
      const cuts = s.breaks
        .map(b => [Math.max(s.start, b.start), Math.min(s.end, b.end)] as [number, number])
        .filter(([a, b]) => b > a)
        .sort((p, q) => p[0] - q[0]);
      let cur = s.start;
      for (const [a, b] of cuts) {
        if (a > cur) raw.push([cur, a]);
        cur = Math.max(cur, b);
      }
      if (s.end > cur) raw.push([cur, s.end]);
    }
    raw.sort((p, q) => p[0] - q[0]);
    const merged: [number, number][] = [];
    for (const w of raw) {
      const last = merged[merged.length - 1];
      if (last && w[0] <= last[1]) last[1] = Math.max(last[1], w[1]);
      else merged.push([w[0], w[1]]);
    }
    this.windows = merged;
    this.start = shifts.length ? Math.min(...shifts.map(s => s.start)) : 0;
    this.end = shifts.length ? Math.max(...shifts.map(s => s.end)) : 0;
    this.working = merged.reduce((a, [s, e]) => a + e - s, 0);
  }

  inWork(t: number): boolean {
    for (const [a, b] of this.windows) if (t >= a && t < b) return true;
    return false;
  }

  /** Earliest working minute at or after t, Infinity when the day is over. */
  nextWork(t: number): number {
    for (const [a, b] of this.windows) {
      if (t < a) return a;
      if (t < b) return t;
    }
    return Infinity;
  }

  /** Clock time after `offset` working minutes from the start of the day. */
  clockAt(offset: number): number {
    let rem = offset;
    for (const [a, b] of this.windows) {
      if (rem < b - a) return a + rem;
      rem -= b - a;
    }
    return this.end;
  }

  /**
   * Spend d working minutes starting at t: the working pieces used, and the finish time,
   * or null when the work runs past the end of the day.
   */
  consume(t: number, d: number): { pieces: [number, number][]; end: number | null } {
    const pieces: [number, number][] = [];
    if (d <= 0) return { pieces, end: t };
    let rem = d, cur = t;
    for (const [a, b] of this.windows) {
      if (b <= cur) continue;
      const s = Math.max(cur, a);
      const take = Math.min(rem, b - s);
      pieces.push([s, s + take]);
      rem -= take;
      cur = s + take;
      if (rem <= 1e-9) return { pieces, end: cur };
    }
    return { pieces, end: null };
  }
}

export function calendarFor(day: WorkDay | undefined, scenario: Scenario): Calendar {
  return new Calendar(shiftsFor(day, scenario.extraShift));
}
