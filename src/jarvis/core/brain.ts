import { JARVIS_UNLOCK_KEY, type AssistantBlock, type BrainEvent, type BrainMessage, type UserBlock } from '../contract';
import { createSseParser } from './sse';

// Client for POST /api/jarvis/brain and the conversation it carries. The page keeps the session with the
// model (requests, the model's answers exactly as returned, tool results) and sends it whole each round, so
// the server holds nothing. The history only ever grows; when it gets long the next request starts a fresh
// conversation that opens with a short recap.

export class BrainHttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

/** Most model rounds in one request: the first answer plus follow-ups after tool results. */
export const MAX_ROUNDS = 8;
/** A fresh conversation starts past either mark (the server refuses past 120k characters or 80 messages). */
export const ROLL_CHARS = 60_000;
export const ROLL_MESSAGES = 40;
/** Longest tool result sent back to the model. */
const MAX_RESULT = 1200;

export type ToolResult = Extract<UserBlock, { type: 'tool_result' }>;

const blockChars = (b: UserBlock | AssistantBlock): number => {
  switch (b.type) {
    case 'text': return b.text.length;
    case 'tool_result': return b.content.length;
    case 'thinking': return b.thinking.length + b.signature.length;
    case 'redacted_thinking': return b.data.length;
    case 'tool_use': return b.name.length + JSON.stringify(b.input).length;
    case 'fallback': return 0;
  }
};

/** The session with the model, append-only. */
export class Conversation {
  messages: BrainMessage[] = [];
  /** Results of the last answer's calls that needed no follow-up: they open the next user message. */
  pending: ToolResult[] = [];
  /** The catalogue text the conversation opened with (or last restated). */
  context = '';
  chars = 0;

  get empty(): boolean { return this.messages.length === 0; }

  /** Long enough that the next request should start fresh. */
  get full(): boolean { return this.chars > ROLL_CHARS || this.messages.length > ROLL_MESSAGES; }

  reset() {
    this.messages = [];
    this.pending = [];
    this.context = '';
    this.chars = 0;
  }

  /** The new user message: pending results first, then the text blocks. */
  user(text: string[], results: ToolResult[] = []): BrainMessage {
    return { role: 'user', content: [...this.pending, ...results, ...text.filter(t => t.trim()).map(t => ({ type: 'text' as const, text: t }))] };
  }

  /** Keeps a finished round: the user message that was sent and the model's whole answer. False when there is nothing to keep. */
  commit(user: BrainMessage, answer: AssistantBlock[]): boolean {
    if (user.role !== 'user' || !answer.length) return false;
    this.messages.push(user, { role: 'assistant', content: answer });
    this.pending = [];
    for (const b of [...user.content, ...answer]) this.chars += blockChars(b);
    return true;
  }

  /**
   * Leaves out a round that did not finish (cancelled, failed, declined). Its tool results still answer the
   * last kept answer's calls, so they wait for the next request.
   */
  drop(user: BrainMessage) {
    if (user.role === 'user') this.pending = user.content.filter((b): b is ToolResult => b.type === 'tool_result');
  }
}

/** A tool result for the model: what the tool did, capped. */
export function toolResult(id: string, ok: boolean, text: string): ToolResult {
  const content = (text.trim() || (ok ? 'Done.' : 'Failed.')).slice(0, MAX_RESULT);
  return ok ? { type: 'tool_result', tool_use_id: id, content } : { type: 'tool_result', tool_use_id: id, content, is_error: true };
}

/** The calls in an answer, in order. */
export const toolCalls = (answer: AssistantBlock[]) => answer.flatMap(b => (b.type === 'tool_use' ? [b] : []));

function unlockKey(): string | undefined {
  try { return localStorage.getItem(JARVIS_UNLOCK_KEY) || undefined; } catch { return undefined; }
}

export interface BrainRequest {
  /** The request in the user's words. */
  text: string;
  /** The conversation, ending with the new user message. */
  messages: BrainMessage[];
  /** 1 for a new request, 2+ when the new message carries tool results. */
  round: number;
}

/** One round: posts the conversation and streams BrainEvents back. */
export async function streamBrain(req: BrainRequest, onEvent: (e: BrainEvent) => void, signal?: AbortSignal): Promise<void> {
  const res = await fetch('/api/jarvis/brain', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({ ...req, unlock: unlockKey() }),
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
