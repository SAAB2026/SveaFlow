import Anthropic from '@anthropic-ai/sdk';
import type { AssistantBlock, BrainMessage } from '../../src/jarvis/contract.js';
import { JARVIS_SYSTEM, JARVIS_TOOLS } from '../../src/jarvis/tools.js';
import { CLAUDE_MODEL, TIERS, type Tier } from './config.js';
import type { Emit } from './http.js';
import { SentenceSplitter, checkToolInput } from './text.js';

export interface Meter { usd: number }

export interface ClaudeRun {
  apiKey: string;
  fetch?: typeof fetch;
  /** The checked conversation, ending with the new user message. */
  messages: BrainMessage[];
  /** Model, effort and room for this request; quick unless set. */
  tier?: Tier;
  emit: Emit;
  signal: AbortSignal;
  /** Called once, when the model starts its first content block. */
  onFirstToken: () => void;
  meter: Meter;
  log: (line: string) => void;
}

export interface ClaudeResult { model: string; stopReason: string | null; content: AssistantBlock[] }

type Speed = 'fast' | 'standard';
type StreamEvent = Anthropic.MessageStreamEvent | Anthropic.Beta.BetaRawMessageStreamEvent;
interface Usage { input: number; write5m: number; write1h: number; cacheRead: number; output: number }
interface RawCounts {
  input_tokens?: number | null; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null; output_tokens?: number | null;
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number } | null;
}
/** Usage as the API reports it; `iterations` lists every attempt when a refusal fallback ran. */
interface RawUsage extends RawCounts { iterations?: (RawCounts & { model?: string | null })[] | null }

/** Copies the counts the API sent; without the split by lifetime every write is counted at the dearer one-hour rate. */
function fill(usage: Usage, u: RawCounts) {
  if (typeof u.input_tokens === 'number') usage.input = u.input_tokens;
  if (typeof u.cache_creation_input_tokens === 'number') {
    const short = u.cache_creation?.ephemeral_5m_input_tokens ?? 0;
    usage.write5m = Math.min(short, u.cache_creation_input_tokens);
    usage.write1h = u.cache_creation_input_tokens - usage.write5m;
  }
  if (typeof u.cache_read_input_tokens === 'number') usage.cacheRead = u.cache_read_input_tokens;
  if (typeof u.output_tokens === 'number') usage.output = u.output_tokens;
}

const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
/** Server-side refusal fallback is tried first; a 400 for this request shape turns it off for the process. */
let fallbacksOn = true;
export function fallbacksEnabled() { return fallbacksOn; }
export function resetFallbacks() { fallbacksOn = true; }

/**
 * How the model works inside the ongoing session. Its own block after the product rules, so both stay
 * byte-identical for the whole session and are cached together with the tools.
 */
export const SESSION_RULES = [
  'This is one continuing session. Earlier requests, your calls and their results are above: "the same", "again", "the other building", "undo what you did" refer to them.',
  'A user turn opens with what changed since your last turn: the user\'s own edits, commands the app ran without you, view and selection, and layout lines added (+) or removed (-). The newest state wins.',
  'Results of your last calls may arrive with the next request: those actions already happened.',
  'Your words are spoken aloud as they come, so a word before or between calls interrupts the job: act silently.',
  'A turn of edits that all work ends the request. Results come back to you when a call fails or falls short, or when the turn builds (building, zone, hall, flow), inspects or runs a script. When a next step needs an outcome (new tags, what fits), add an inspect call to the same turn and take the step after the result.',
  'After results: fix what failed or fell short with different input, or say in one line what blocks it; never repeat a call that worked. If the request asked something, answer it now in one line. Otherwise stop without text.',
  'One request is one undo step: undo with steps 1 takes back your whole last request.',
  'Finish in as few turns as you can; a request ends after 8.',
].join('\n');

const TOOLS = JARVIS_TOOLS.map(t => ({
  name: t.name,
  description: t.description,
  input_schema: t.input_schema as Anthropic.Tool.InputSchema,
  strict: t.strict !== false,
  eager_input_streaming: true,
}));

/**
 * One-hour cache marks. The tools and both system blocks are the same for every caller, the session's opening
 * block (catalogue and rules) rarely changes, and a voice user often pauses longer than five minutes between
 * requests: an hour keeps the whole conversation warm across those pauses for a 2x write instead of 1.25x.
 */
const CACHE = { type: 'ephemeral' as const, ttl: '1h' as const };

const clients = new Map<string, Anthropic>();
function clientFor(apiKey: string, f?: typeof fetch): Anthropic {
  const opts = { apiKey, maxRetries: 0, timeout: 20_000 };
  if (f) return new Anthropic({ ...opts, fetch: f });
  let c = clients.get(apiKey);
  if (!c) {
    c = new Anthropic(opts);
    clients.clear();
    clients.set(apiKey, c);
  }
  return c;
}

/**
 * Cache marks on the opening block and on the newest block: the next round or request reads everything up to
 * the newest mark. Fallback blocks only exist on the fallback beta, so they stay out once it is off.
 */
function wireMessages(messages: BrainMessage[], withFallbacks: boolean) {
  const n = messages.length;
  return messages.map((m, k) => {
    const blocks: (BrainMessage['content'][number])[] = withFallbacks ? m.content : m.content.filter(b => b.type !== 'fallback');
    return {
      role: m.role,
      content: blocks.map((b, j) => {
        const last = k === n - 1 && j === blocks.length - 1;
        const opening = k === 0 && j === 0;
        return last || opening ? { ...b, cache_control: CACHE } : b;
      }),
    };
  });
}

function request(run: Pick<ClaudeRun, 'messages' | 'tier'>, speed: Speed, withFallbacks: boolean) {
  const tier = TIERS[run.tier ?? 'quick'];
  return {
    model: tier.model,
    max_tokens: tier.maxTokens,
    speed,
    output_config: { effort: tier.effort },
    system: [
      { type: 'text' as const, text: JARVIS_SYSTEM },
      { type: 'text' as const, text: SESSION_RULES, cache_control: CACHE },
    ],
    tools: TOOLS,
    tool_choice: { type: 'auto' as const },
    messages: wireMessages(run.messages, withFallbacks),
  };
}

/** Approximate USD for one call. Fast mode is $8/$40 per MTok, standard $4/$20; cache reads 0.05x, writes 1.25x (5 min) or 2x (1 h). */
export function claudeCost(u: Usage, speed: Speed): number {
  const inRate = speed === 'standard' ? 4 : 8;
  return (u.input * inRate + u.write5m * inRate * 1.25 + u.write1h * inRate * 2 + u.cacheRead * inRate * 0.05 + u.output * inRate * 5) / 1e6;
}

/** Rough characters per token for the app's own text, on the low side so estimates err high. */
const CHARS_PER_TOKEN = 3;
const FIXED_CHARS = JARVIS_SYSTEM.length + SESSION_RULES.length + JSON.stringify(TOOLS).length;
/** A refusal fallback bills the declined attempt and the rescue, which may run at up to 1.25x these rates. */
export const FALLBACK_FACTOR = 2.25;
/** A fallback model's attempt is priced this much higher than the requested model, to err high. */
const OTHER_MODEL = 1.25;

/**
 * Most one request can cost: the app's own prompt and one token per UTF-8 byte the browser sent (the most a
 * tokenizer can produce), all written to the one-hour cache, plus the tier's full output, at fast-mode rates;
 * with refusal fallbacks on, also the rescue attempt.
 */
export function claudeWorstCaseUsd(clientBytes: number, tier: Tier, withFallbacks = fallbacksOn): number {
  const input = Math.ceil(FIXED_CHARS / CHARS_PER_TOKEN) + clientBytes;
  const one = claudeCost({ input: 0, write5m: 0, write1h: input, cacheRead: 0, output: TIERS[tier].maxTokens }, 'fast');
  return withFallbacks ? one * FALLBACK_FACTOR : one;
}

/**
 * One streamed round on Claude. Tool calls are emitted the moment each block closes; text is emitted
 * sentence by sentence; the whole answer comes back in `content`. Throws on failure; `meter.usd` holds
 * whatever the call cost so far.
 */
export async function streamClaude(run: ClaudeRun): Promise<ClaudeResult> {
  const client = clientFor(run.apiKey, run.fetch);
  let speed: Speed = 'fast';
  // A conversation carrying fallback blocks of its own can be refused for them: that turns fallbacks off for
  // this request only, never for everyone.
  const carries = run.messages.some(m => m.content.some(b => b.type === 'fallback'));
  let mine = true;
  for (let attempt = 0; attempt < 3; attempt++) {
    const withFallbacks = fallbacksOn && mine;
    const params = request(run, speed, withFallbacks);
    const events: AsyncIterable<StreamEvent> = withFallbacks
      ? client.beta.messages.stream({ ...params, betas: [FALLBACK_BETA], fallbacks: 'default' }, { signal: run.signal })
      : client.messages.stream(params as Anthropic.MessageStreamParams, { signal: run.signal });
    const progress = { started: false };
    try {
      return await consume(events, run, speed, progress);
    } catch (err) {
      if (progress.started || run.signal.aborted) throw err;
      if (withFallbacks && err instanceof Anthropic.BadRequestError && /fallback/i.test(err.message)) {
        if (carries) mine = false;
        else fallbacksOn = false;
        run.log(`claude fallbacks rejected (400), continuing without${carries ? ' for this request' : ''}`);
        continue;
      }
      if (speed === 'fast' && err instanceof Anthropic.RateLimitError) {
        speed = 'standard';
        run.log('claude fast mode 429, retrying at standard speed');
        continue;
      }
      throw err;
    }
  }
  throw new Error('Claude unavailable.');
}

type Open =
  | { kind: 'tool'; id: string; name: string; json: string }
  | { kind: 'text'; text: string }
  | { kind: 'thinking'; thinking: string; signature: string }
  | { kind: 'done'; block: AssistantBlock };

async function consume(events: AsyncIterable<StreamEvent>, run: ClaudeRun, requested: Speed, progress: { started: boolean }): Promise<ClaudeResult> {
  const blocks = new Map<number, Open>();
  const split = new SentenceSplitter();
  const usage: Usage = { input: 0, write5m: 0, write1h: 0, cacheRead: 0, output: 0 };
  let speed: Speed = requested;
  let model: string = CLAUDE_MODEL;
  let stopReason: string | null = null;
  let first = false;

  const say = (text: string) => run.emit({ type: 'say', text });
  /** Cost of every attempt behind this answer (a refusal fallback bills the declined one too). */
  let attemptsUsd = 0;
  const takeUsage = (u: RawUsage) => {
    fill(usage, u);
    if (Array.isArray(u.iterations) && u.iterations.length) {
      attemptsUsd = u.iterations.reduce((sum, it) => {
        const one: Usage = { input: 0, write5m: 0, write1h: 0, cacheRead: 0, output: 0 };
        fill(one, it);
        return sum + claudeCost(one, speed) * (it.model && it.model !== CLAUDE_MODEL ? OTHER_MODEL : 1);
      }, 0);
    }
    run.meter.usd = Math.max(claudeCost(usage, speed), attemptsUsd);
  };
  // The exact output count only arrives with message_delta at the end. Until then, output is estimated from
  // what has streamed, so a stream that is cut short or cancelled is still charged against the budget.
  let streamedChars = 0;
  const streamed = (n: number) => {
    streamedChars += n;
    const estimate = Math.ceil(streamedChars / CHARS_PER_TOKEN);
    if (estimate > usage.output) {
      usage.output = estimate;
      run.meter.usd = Math.max(claudeCost(usage, speed), attemptsUsd);
    }
  };
  /** Parses a finished tool block; emits it for the browser to run when its input is valid. */
  const finishTool = (b: Extract<Open, { kind: 'tool' }>): AssistantBlock => {
    let input: unknown;
    try {
      input = JSON.parse(b.json || '{}');
    } catch {
      run.log(`claude tool ${b.name} input unparseable, skipped`);
      return { type: 'tool_use', id: b.id, name: b.name, input: {} };
    }
    const obj = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
    const clean = checkToolInput(b.name, input);
    if (!clean) run.log(`claude tool ${b.name} input invalid, skipped`);
    else {
      run.emit({ type: 'step', text: String(clean.why) });
      run.emit({ type: 'tool', id: b.id, name: b.name, input: clean });
    }
    return { type: 'tool_use', id: b.id, name: b.name, input: obj };
  };
  const content: AssistantBlock[] = [];

  for await (const ev of events) {
    progress.started = true;
    switch (ev.type) {
      case 'message_start': {
        model = ev.message.model;
        if (ev.message.usage.speed === 'standard' || ev.message.usage.speed === 'fast') speed = ev.message.usage.speed;
        takeUsage(ev.message.usage);
        break;
      }
      case 'content_block_start': {
        if (!first) {
          first = true;
          run.onFirstToken();
        }
        const b = ev.content_block;
        if (b.type === 'tool_use') blocks.set(ev.index, { kind: 'tool', id: b.id, name: b.name, json: '' });
        else if (b.type === 'text') blocks.set(ev.index, { kind: 'text', text: '' });
        else if (b.type === 'thinking') blocks.set(ev.index, { kind: 'thinking', thinking: b.thinking ?? '', signature: b.signature ?? '' });
        else if (b.type === 'redacted_thinking') blocks.set(ev.index, { kind: 'done', block: { type: 'redacted_thinking', data: b.data } });
        else if (b.type === 'fallback') {
          model = b.to.model;
          blocks.set(ev.index, { kind: 'done', block: { type: 'fallback', from: { model: b.from.model }, to: { model: b.to.model } } });
        }
        break;
      }
      case 'content_block_delta': {
        const b = blocks.get(ev.index);
        if (ev.delta.type === 'text_delta') {
          streamed(ev.delta.text.length);
          if (b?.kind === 'text') b.text += ev.delta.text;
          for (const s of split.push(ev.delta.text)) say(s);
        } else if (ev.delta.type === 'input_json_delta') {
          streamed(ev.delta.partial_json.length);
          if (b?.kind === 'tool') b.json += ev.delta.partial_json;
        } else if (ev.delta.type === 'thinking_delta') {
          streamed(ev.delta.thinking.length);
          if (b?.kind === 'thinking') b.thinking += ev.delta.thinking;
        } else if (ev.delta.type === 'signature_delta' && b?.kind === 'thinking') b.signature += ev.delta.signature;
        break;
      }
      case 'content_block_stop': {
        const b = blocks.get(ev.index);
        blocks.delete(ev.index);
        if (b?.kind === 'tool') content.push(finishTool(b));
        else if (b?.kind === 'text') {
          const rest = split.flush();
          if (rest) say(rest);
          if (b.text) content.push({ type: 'text', text: b.text });
        } else if (b?.kind === 'thinking') content.push({ type: 'thinking', thinking: b.thinking, signature: b.signature });
        else if (b?.kind === 'done') content.push(b.block);
        break;
      }
      case 'message_delta': {
        stopReason = ev.delta.stop_reason ?? stopReason;
        takeUsage(ev.usage);
        break;
      }
      default:
        break;
    }
  }
  const rest = split.flush();
  if (rest) say(rest);
  run.log(`claude usage in=${usage.input} cacheWrite=${usage.write5m + usage.write1h} cacheRead=${usage.cacheRead} out=${usage.output} speed=${speed} usd=${run.meter.usd.toFixed(4)}`);
  return { model, stopReason, content };
}
