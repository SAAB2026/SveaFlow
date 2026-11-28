import type { BrainEvent } from '../../src/jarvis/contract.js';

export type Emit = (event: BrainEvent) => void;

const NO_STORE = { 'cache-control': 'no-store' };

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...NO_STORE } });
}

export function empty(status: number): Response {
  return new Response(null, { status, headers: NO_STORE });
}

/** Server-sent events: one BrainEvent JSON object per `data:` line. Cancelling the stream aborts the work. */
export function sse(run: (emit: Emit, signal: AbortSignal) => Promise<void>): Response {
  const enc = new TextEncoder();
  const abort = new AbortController();
  let open = true;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const emit: Emit = event => {
        if (!open) return;
        try {
          controller.enqueue(enc.encode(`data: ${JSON.stringify(event)}\n\n`));
        } catch {
          open = false;
        }
      };
      run(emit, abort.signal)
        .catch(() => emit({ type: 'error', message: 'Brain failed.' }))
        .finally(() => {
          if (!open) return;
          open = false;
          try { controller.close(); } catch { /* already closed */ }
        });
    },
    cancel() {
      open = false;
      abort.abort();
    },
  });
  return new Response(stream, {
    headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no' },
  });
}

/** Aborts when any of the given signals aborts. */
export function linkSignals(...signals: AbortSignal[]): AbortController {
  const ctl = new AbortController();
  for (const s of signals) {
    if (s.aborted) ctl.abort();
    else s.addEventListener('abort', () => ctl.abort(), { once: true });
  }
  return ctl;
}
