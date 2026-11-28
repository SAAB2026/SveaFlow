// Sentence splitting and the playback queue for spoken replies. No browser APIs here: the player is passed in.

const ABBR = new Set(['e.g', 'i.e', 'mr', 'mrs', 'ms', 'dr', 'vs', 'approx', 'etc', 'no', 'st', 'nr', 'ca']);
const TRAIL = /[.!?…"'”’)\]]/;

export function splitSentences(text: string): string[] {
  const t = text.replace(/\s+/g, ' ').trim();
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c !== '.' && c !== '!' && c !== '?' && c !== '…') continue;
    let j = i + 1;
    while (j < t.length && TRAIL.test(t[j])) j++;
    if (j < t.length && t[j] !== ' ') continue; // 2.5 m, v1.2
    if (c === '.') {
      const word = t.slice(start, i).split(' ').pop()?.toLowerCase() ?? '';
      if (ABBR.has(word) || /^[a-z]$/i.test(word)) continue;
    }
    const s = t.slice(start, j).trim();
    if (s) out.push(s);
    start = j;
    i = j;
  }
  const rest = t.slice(start).trim();
  if (rest) out.push(rest);
  return out;
}

/** Split one over-long sentence at a comma or semicolon, else at a space, so no piece exceeds max. */
function breakLong(s: string, max: number): string[] {
  const out: string[] = [];
  let rest = s;
  while (rest.length > max) {
    const head = rest.slice(0, max);
    let cut = Math.max(head.lastIndexOf(', '), head.lastIndexOf('; '));
    if (cut < max * 0.4) cut = head.lastIndexOf(' ');
    if (cut <= 0) cut = max - 1;
    out.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/** Sentences merged into pieces of at most `max` characters: few requests, natural phrasing, quick interrupts. */
export function chunkSpeech(text: string, max = 200): string[] {
  const out: string[] = [];
  let cur = '';
  for (const sentence of splitSentences(text)) {
    for (const piece of breakLong(sentence, max)) {
      if (cur && cur.length + 1 + piece.length > max) { out.push(cur); cur = piece; }
      else cur = cur ? `${cur} ${piece}` : piece;
    }
  }
  if (cur) out.push(cur);
  return out;
}

export interface SpeechItem {
  text: string;
  /** First piece of a say() call (latency is measured on it). */
  first: boolean;
  /** Set by the player to drop work started early for this piece (a prefetched request). */
  cancel?: () => void;
  /** Free slot for the player (for example a prefetched response). */
  data?: unknown;
  /** Resolves the say() promise; on the last piece only. */
  done?: () => void;
}

export interface QueueOptions {
  play: (item: SpeechItem, signal: AbortSignal) => Promise<void>;
  /** Called for the next piece while the current one plays, so it can be fetched ahead. */
  prepare?: (item: SpeechItem) => void;
  /** Called when the queue starts working and when it has nothing left. */
  onBusy?: (busy: boolean) => void;
  max?: number;
}

export class SpeechQueue {
  private items: SpeechItem[] = [];
  private current: SpeechItem | null = null;
  private ctrl: AbortController | null = null;
  private busy = false;

  private readonly opts: QueueOptions;

  constructor(opts: QueueOptions) { this.opts = opts; }

  get active() { return this.busy; }
  get pending() { return this.items.length; }

  push(text: string, interrupt = false): Promise<void> {
    if (interrupt) this.clear(false);
    const parts = chunkSpeech(text, this.opts.max);
    if (!parts.length) {
      if (interrupt && !this.current) this.setBusy(false);
      return Promise.resolve();
    }
    return new Promise<void>(resolve => {
      parts.forEach((p, i) => this.items.push({ text: p, first: i === 0, done: i === parts.length - 1 ? resolve : undefined }));
      this.pump();
    });
  }

  /** Stop the current piece and drop the rest. Pending say() promises resolve. */
  clear(notify = true) {
    const dropped = this.current ? [this.current, ...this.items] : this.items;
    this.items = [];
    this.current = null;
    this.ctrl?.abort();
    this.ctrl = null;
    for (const it of dropped) { it.cancel?.(); it.done?.(); }
    if (notify) this.setBusy(false);
  }

  private setBusy(b: boolean) {
    if (b === this.busy) return;
    this.busy = b;
    this.opts.onBusy?.(b);
  }

  private pump() {
    if (this.current) return;
    const next = this.items.shift();
    if (!next) { this.setBusy(false); return; }
    this.current = next;
    const ctrl = new AbortController();
    this.ctrl = ctrl;
    this.setBusy(true);
    if (this.items[0]) this.opts.prepare?.(this.items[0]);
    let run: Promise<void>;
    try { run = this.opts.play(next, ctrl.signal); } catch { run = Promise.resolve(); }
    run.catch(() => {}).then(() => {
      if (this.current !== next) return; // cleared meanwhile
      this.current = null;
      this.ctrl = null;
      next.done?.();
      this.pump();
    });
  }
}
