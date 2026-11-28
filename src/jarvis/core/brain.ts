import { JARVIS_UNLOCK_KEY, type BrainEvent } from '../contract';
import { createSseParser } from './sse';

// Client for POST /api/jarvis/brain: sends the request and the layout summary, streams BrainEvents back.

export class BrainHttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

function unlockKey(): string | undefined {
  try { return localStorage.getItem(JARVIS_UNLOCK_KEY) || undefined; } catch { return undefined; }
}

/** `context` is the stable per-session reference (catalogue, placement rules); the server caches it. */
export async function streamBrain(text: string, state: string, onEvent: (e: BrainEvent) => void, signal?: AbortSignal, context?: string): Promise<void> {
  const res = await fetch('/api/jarvis/brain', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({ text, state, context, unlock: unlockKey() }),
    signal,
  });
  if (!res.ok || !res.body) {
    let msg = `Brain unavailable (${res.status})`;
    try { const j = await res.json() as { error?: string; message?: string }; msg = j.error ?? j.message ?? msg; } catch { /* not JSON */ }
    throw new BrainHttpError(res.status, msg);
  }
  const parser = createSseParser(onEvent);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    parser.push(dec.decode(value, { stream: true }));
  }
  parser.push(dec.decode());
  parser.end();
}
