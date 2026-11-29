import type { AssistantBlock, BrainMessage, UserBlock } from '../../src/jarvis/contract.js';

// The pilot's conversation as the browser sends it back on every request. The browser keeps the session
// (user turns, the model's content blocks exactly as returned, tool results); the server stays stateless,
// so everything here is checked before it reaches the model: roles, block types, tool pairing and size.

/** Most messages one request may carry: about twenty spoken requests with a follow-up round each. */
export const MAX_MESSAGES = 80;
/**
 * Most UTF-8 bytes one request may carry across all blocks. Spend is held at one token per byte (the most a
 * tokenizer can produce), so this bounds the worst case; the browser starts a fresh conversation at 30 kB.
 */
export const MAX_CONVERSATION_BYTES = 48_000;
const MAX_TEXT = 16_000;
const MAX_RESULT = 4_000;
const MAX_SIGNATURE = 24_000;
const MAX_BLOCKS = 64;
const ID = /^[a-zA-Z0-9_-]{1,100}$/;
const NAME = /^[a-zA-Z0-9_-]{1,64}$/;

export type Checked = { ok: true; messages: BrainMessage[]; bytes: number } | { ok: false; error: string };

/** UTF-8 length of a string, without encoding it. */
export function utf8(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c < 0xdc00 && i + 1 < s.length) { n += 4; i++; }
    else n += 3;
  }
  return n;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, max: number, empty = false): v is string => typeof v === 'string' && utf8(v) <= max && (empty || v.trim().length > 0);

function userBlock(b: unknown): UserBlock | null {
  if (!isObj(b)) return null;
  if (b.type === 'text') return str(b.text, MAX_TEXT) ? { type: 'text', text: b.text } : null;
  if (b.type !== 'tool_result' || !str(b.tool_use_id, 100) || !ID.test(b.tool_use_id) || !str(b.content, MAX_RESULT)) return null;
  if (b.is_error !== undefined && typeof b.is_error !== 'boolean') return null;
  return { type: 'tool_result', tool_use_id: b.tool_use_id, content: b.content, ...(b.is_error ? { is_error: true as const } : {}) };
}

function assistantBlock(b: unknown): AssistantBlock | null {
  if (!isObj(b)) return null;
  switch (b.type) {
    case 'text': return str(b.text, MAX_TEXT) ? { type: 'text', text: b.text } : null;
    // Reasoning goes back byte for byte: the API checks each block against the conversation that produced it.
    case 'thinking': return str(b.thinking, MAX_TEXT, true) && str(b.signature, MAX_SIGNATURE) ? { type: 'thinking', thinking: b.thinking, signature: b.signature } : null;
    case 'redacted_thinking': return str(b.data, MAX_SIGNATURE) ? { type: 'redacted_thinking', data: b.data } : null;
    case 'tool_use':
      if (!str(b.id, 100) || !ID.test(b.id) || !str(b.name, 64) || !NAME.test(b.name) || !isObj(b.input)) return null;
      return { type: 'tool_use', id: b.id, name: b.name, input: b.input };
    case 'fallback': {
      const model = (v: unknown) => (isObj(v) && str(v.model, 100) ? { model: v.model } : null);
      const from = model(b.from), to = model(b.to);
      return from && to ? { type: 'fallback', from, to } : null;
    }
    default: return null;
  }
}

function blockBytes(b: UserBlock | AssistantBlock): number {
  switch (b.type) {
    case 'text': return utf8(b.text);
    case 'tool_result': return utf8(b.content);
    case 'thinking': return utf8(b.thinking) + b.signature.length;
    case 'redacted_thinking': return b.data.length;
    case 'tool_use': return b.name.length + utf8(JSON.stringify(b.input));
    case 'fallback': return 0;
  }
}

/**
 * Checks a conversation from the browser: user first and last, roles alternating, only the block types the
 * pilot uses, every tool call answered by a result in the next user message (results first), within the caps.
 * `bytes` is what the request's worst-case cost is held against.
 */
export function checkConversation(raw: unknown): Checked {
  if (!Array.isArray(raw) || !raw.length) return { ok: false, error: 'Missing messages.' };
  if (raw.length > MAX_MESSAGES) return { ok: false, error: 'Conversation too long.' };
  const out: BrainMessage[] = [];
  const open = new Set<string>();
  const seen = new Set<string>();
  let bytes = 0;
  for (let k = 0; k < raw.length; k++) {
    const m = raw[k];
    const role = k % 2 === 0 ? 'user' : 'assistant';
    if (!isObj(m) || m.role !== role || !Array.isArray(m.content) || !m.content.length || m.content.length > MAX_BLOCKS) return { ok: false, error: 'Bad message.' };
    if (role === 'user') {
      const content: UserBlock[] = [];
      for (const b of m.content) {
        const c = userBlock(b);
        if (!c) return { ok: false, error: 'Bad block.' };
        // Results answer the calls of the message just before, ahead of any text.
        if (c.type === 'tool_result' && (content.some(x => x.type === 'text') || !open.delete(c.tool_use_id))) return { ok: false, error: 'Unmatched tool result.' };
        content.push(c);
        bytes += blockBytes(c);
      }
      if (open.size) return { ok: false, error: 'Tool call without a result.' };
      out.push({ role, content });
    } else {
      const content: AssistantBlock[] = [];
      for (const b of m.content) {
        const c = assistantBlock(b);
        if (!c) return { ok: false, error: 'Bad block.' };
        if (c.type === 'tool_use') {
          if (seen.has(c.id)) return { ok: false, error: 'Repeated tool call.' };
          seen.add(c.id);
          open.add(c.id);
        }
        content.push(c);
        bytes += blockBytes(c);
      }
      out.push({ role, content });
    }
    if (bytes > MAX_CONVERSATION_BYTES) return { ok: false, error: 'Conversation too long.' };
  }
  if (out[out.length - 1].role !== 'user') return { ok: false, error: 'Last message must be the user.' };
  return { ok: true, messages: out, bytes };
}

/** The text a model without the conversation needs: the opening reference and layout, then the newest user text. */
export function flatten(messages: BrainMessage[]): string {
  const text = (m: BrainMessage) => m.content.flatMap(b => (b.type === 'text' ? [b.text] : [])).join('\n\n');
  const first = text(messages[0]);
  const last = text(messages[messages.length - 1]);
  return messages.length === 1 ? first : `${first}\n\n${last}`;
}

/** Line between the layout and the per-turn lines of a one-shot state summary (LIVE in core/summary.ts). */
const LIVE_MARK = '\n@@live\n';

/** A one-shot request ({ text, state, context }) as a one-message conversation in the shape the browser sends. */
export function oneShot(text: string, state: string, context: string): BrainMessage[] {
  const cut = state.indexOf(LIVE_MARK);
  const layout = cut >= 0 ? state.slice(0, cut).trim() : '';
  const live = (cut >= 0 ? state.slice(cut + LIVE_MARK.length) : state).trim();
  const content: UserBlock[] = [];
  if (context.trim()) content.push({ type: 'text', text: context.trim() });
  if (layout) content.push({ type: 'text', text: `Layout:\n${layout}` });
  content.push({ type: 'text', text: `${layout ? 'Now' : 'State summary'}:\n${live || '(none)'}\n\nRequest: ${text}` });
  return [{ role: 'user', content }];
}
