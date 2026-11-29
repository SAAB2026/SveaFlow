import type { BrainEvent } from '../contract';

// Incremental parser for the brain's text/event-stream: one JSON BrainEvent per `data:` line.
// Chunks may split anywhere, including inside a line or between "\r" and "\n".

const TYPES = new Set(['step', 'tool', 'say', 'turn', 'done', 'error']);

export function isBrainEvent(v: unknown): v is BrainEvent {
  if (!v || typeof v !== 'object') return false;
  const e = v as Record<string, unknown>;
  if (typeof e.type !== 'string' || !TYPES.has(e.type)) return false;
  switch (e.type) {
    case 'step': case 'say': return typeof e.text === 'string';
    case 'tool': return typeof e.name === 'string' && typeof e.id === 'string' && !!e.input && typeof e.input === 'object';
    case 'turn': return Array.isArray(e.content) && (e.stop === null || typeof e.stop === 'string');
    case 'error': return typeof e.message === 'string';
    default: return true;
  }
}

export interface SseParser {
  push(chunk: string): void;
  /** Flush whatever is left when the stream closes. */
  end(): void;
}

export function createSseParser(onEvent: (e: BrainEvent) => void, onBad?: (raw: string) => void): SseParser {
  let buf = '';
  let pending: string[] = [];

  const emit = (raw: string): boolean => {
    let v: unknown;
    try { v = JSON.parse(raw); } catch { return false; }
    if (isBrainEvent(v)) onEvent(v);
    else onBad?.(raw);
    return true;
  };

  const flush = () => {
    if (!pending.length) return;
    const raw = pending.join('\n');
    pending = [];
    if (!emit(raw)) onBad?.(raw);
  };

  const line = (l: string) => {
    if (l === '') { flush(); return; }
    if (l.startsWith(':')) return;
    const i = l.indexOf(':');
    const field = i < 0 ? l : l.slice(0, i);
    if (field !== 'data') return;
    let v = i < 0 ? '' : l.slice(i + 1);
    if (v.startsWith(' ')) v = v.slice(1);
    // Usually a whole JSON object per line: emit at once instead of waiting for the blank line.
    if (!pending.length && emit(v)) return;
    pending.push(v);
    if (pending.length > 1 && emit(pending.join('\n'))) pending = [];
  };

  return {
    push(chunk: string) {
      buf += chunk;
      for (;;) {
        const n = buf.indexOf('\n'), r = buf.indexOf('\r');
        if (n < 0 && r < 0) break;
        let at: number, len: number;
        if (r >= 0 && (n < 0 || r < n)) {
          if (r === buf.length - 1) break; // "\r" at the end: wait to see whether "\n" follows
          at = r; len = buf[r + 1] === '\n' ? 2 : 1;
        } else { at = n; len = 1; }
        const l = buf.slice(0, at);
        buf = buf.slice(at + len);
        line(l);
      }
    },
    end() {
      if (buf.endsWith('\r')) buf = buf.slice(0, -1);
      if (buf) line(buf);
      buf = '';
      flush();
    },
  };
}
