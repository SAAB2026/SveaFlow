import Anthropic from '@anthropic-ai/sdk';
import { JARVIS_SYSTEM, JARVIS_TOOLS } from '../../src/jarvis/tools.js';
import { CLAUDE_MODEL, TIERS, type Tier } from './config.js';
import type { Emit } from './http.js';
import { SentenceSplitter, checkToolInput } from './text.js';

export interface Meter { usd: number }

export interface ClaudeRun {
  apiKey: string;
  fetch?: typeof fetch;
  userContent: string;
  /** Stable per-session text (catalogue, placement rules): sent first and cached. */
  context?: string;
  /** The layout part of the state summary: cached too, so requests that leave the layout alone reuse it. */
  stable?: string;
  /** Model, effort and room for this request; quick unless set. */
  tier?: Tier;
  emit: Emit;
  signal: AbortSignal;
  /** Called once, when the model starts its first content block. */
  onFirstToken: () => void;
  meter: Meter;
  log: (line: string) => void;
}

export interface ClaudeResult { model: string; stopReason: string | null }

type Speed = 'fast' | 'standard';
type StreamEvent = Anthropic.MessageStreamEvent | Anthropic.Beta.BetaRawMessageStreamEvent;
interface Usage { input: number; cacheWrite: number; cacheRead: number; output: number }

const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
/** Server-side refusal fallback is tried first; a 400 for this request shape turns it off for the process. */
let fallbacksOn = true;
export function fallbacksEnabled() { return fallbacksOn; }
export function resetFallbacks() { fallbacksOn = true; }

const TOOLS = JARVIS_TOOLS.map(t => ({
  name: t.name,
  description: t.description,
  input_schema: t.input_schema as Anthropic.Tool.InputSchema,
  strict: t.strict !== false,
  eager_input_streaming: true,
}));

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

function request(run: Pick<ClaudeRun, 'userContent' | 'context' | 'stable' | 'tier'>, speed: Speed) {
  const tier = TIERS[run.tier ?? 'quick'];
  const content: Anthropic.TextBlockParam[] = [];
  if (run.context?.trim()) content.push({ type: 'text', text: run.context.trim(), cache_control: { type: 'ephemeral' } });
  if (run.stable?.trim()) content.push({ type: 'text', text: run.stable.trim(), cache_control: { type: 'ephemeral' } });
  content.push({ type: 'text', text: run.userContent });
  return {
    model: tier.model,
    max_tokens: tier.maxTokens,
    speed,
    output_config: { effort: tier.effort },
    system: [{ type: 'text' as const, text: JARVIS_SYSTEM, cache_control: { type: 'ephemeral' as const } }],
    tools: TOOLS,
    tool_choice: { type: 'auto' as const },
    messages: [{ role: 'user' as const, content }],
  };
}

/** Approximate USD for one call. Fast mode is $8/$40 per MTok, standard $4/$20; cache reads 0.05x, writes 1.25x input. */
export function claudeCost(u: Usage, speed: Speed): number {
  const inRate = speed === 'standard' ? 4 : 8;
  return (u.input * inRate + u.cacheWrite * inRate * 1.25 + u.cacheRead * inRate * 0.05 + u.output * inRate * 5) / 1e6;
}

/** Rough characters per token, on the low side so estimates err high. */
const CHARS_PER_TOKEN = 3;
const FIXED_CHARS = JARVIS_SYSTEM.length + JSON.stringify(TOOLS).length;

/** Most one request can cost: all input written to cache and the tier's full output, at fast-mode rates. */
export function claudeWorstCaseUsd(inputChars: number, tier: Tier): number {
  const input = Math.ceil((FIXED_CHARS + inputChars) / CHARS_PER_TOKEN);
  return claudeCost({ input: 0, cacheWrite: input, cacheRead: 0, output: TIERS[tier].maxTokens }, 'fast');
}

/**
 * One streamed turn on Claude. Tool calls are emitted the moment each block closes; text is emitted
 * sentence by sentence. Throws on failure; `meter.usd` holds whatever the call cost so far.
 */
export async function streamClaude(run: ClaudeRun): Promise<ClaudeResult> {
  const client = clientFor(run.apiKey, run.fetch);
  let speed: Speed = 'fast';
  for (let attempt = 0; attempt < 3; attempt++) {
    const withFallbacks = fallbacksOn;
    const params = request(run, speed);
    const events: AsyncIterable<StreamEvent> = withFallbacks
      ? client.beta.messages.stream({ ...params, betas: [FALLBACK_BETA], fallbacks: 'default' }, { signal: run.signal })
      : client.messages.stream(params, { signal: run.signal });
    const progress = { started: false };
    try {
      return await consume(events, run, speed, progress);
    } catch (err) {
      if (progress.started || run.signal.aborted) throw err;
      if (withFallbacks && err instanceof Anthropic.BadRequestError && /fallback/i.test(err.message)) {
        fallbacksOn = false;
        run.log('claude fallbacks rejected (400), continuing without');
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

async function consume(events: AsyncIterable<StreamEvent>, run: ClaudeRun, requested: Speed, progress: { started: boolean }): Promise<ClaudeResult> {
  type Block = { kind: 'tool'; id: string; name: string; json: string } | { kind: 'text' };
  const blocks = new Map<number, Block>();
  const split = new SentenceSplitter();
  const usage: Usage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
  let speed: Speed = requested;
  let model: string = CLAUDE_MODEL;
  let stopReason: string | null = null;
  let first = false;

  const say = (text: string) => run.emit({ type: 'say', text });
  const takeUsage = (u: { input_tokens?: number | null; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null; output_tokens?: number | null }) => {
    if (typeof u.input_tokens === 'number') usage.input = u.input_tokens;
    if (typeof u.cache_creation_input_tokens === 'number') usage.cacheWrite = u.cache_creation_input_tokens;
    if (typeof u.cache_read_input_tokens === 'number') usage.cacheRead = u.cache_read_input_tokens;
    if (typeof u.output_tokens === 'number') usage.output = u.output_tokens;
    run.meter.usd = claudeCost(usage, speed);
  };
  // The exact output count only arrives with message_delta at the end. Until then, output is estimated from
  // what has streamed, so a stream that is cut short or cancelled is still charged against the budget.
  let streamedChars = 0;
  const streamed = (n: number) => {
    streamedChars += n;
    const estimate = Math.ceil(streamedChars / CHARS_PER_TOKEN);
    if (estimate > usage.output) {
      usage.output = estimate;
      run.meter.usd = claudeCost(usage, speed);
    }
  };
  const finishTool = (b: Extract<Block, { kind: 'tool' }>) => {
    let input: unknown;
    try {
      input = JSON.parse(b.json || '{}');
    } catch {
      run.log(`claude tool ${b.name} input unparseable, skipped`);
      return;
    }
    const clean = checkToolInput(b.name, input);
    if (!clean) {
      run.log(`claude tool ${b.name} input invalid, skipped`);
      return;
    }
    run.emit({ type: 'step', text: String(clean.why) });
    run.emit({ type: 'tool', id: b.id, name: b.name, input: clean });
  };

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
        else if (b.type === 'text') blocks.set(ev.index, { kind: 'text' });
        else if (b.type === 'fallback') model = b.to.model;
        break;
      }
      case 'content_block_delta': {
        const b = blocks.get(ev.index);
        if (ev.delta.type === 'text_delta') {
          streamed(ev.delta.text.length);
          for (const s of split.push(ev.delta.text)) say(s);
        } else if (ev.delta.type === 'input_json_delta') {
          streamed(ev.delta.partial_json.length);
          if (b?.kind === 'tool') b.json += ev.delta.partial_json;
        } else if (ev.delta.type === 'thinking_delta') streamed(ev.delta.thinking.length);
        break;
      }
      case 'content_block_stop': {
        const b = blocks.get(ev.index);
        blocks.delete(ev.index);
        if (b?.kind === 'tool') finishTool(b);
        else if (b?.kind === 'text') {
          const rest = split.flush();
          if (rest) say(rest);
        }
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
  run.log(`claude usage in=${usage.input} cacheWrite=${usage.cacheWrite} cacheRead=${usage.cacheRead} out=${usage.output} speed=${speed} usd=${run.meter.usd.toFixed(4)}`);
  return { model, stopReason };
}
