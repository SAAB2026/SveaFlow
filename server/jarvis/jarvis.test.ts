import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fallbacksEnabled, resetFallbacks } from './claude.js';
import { pickTier, readConfig, type Env } from './config.js';
import { Guards } from './guards.js';
import { createJarvis, rateKey, type JarvisOptions } from './handlers.js';
import { clientInfo, sendWebResponse, toWebRequest } from './node.js';
import { SentenceSplitter, checkToolInput } from './text.js';
import { speak, sttToken } from './voice.js';
import { JARVIS_TOOLS } from '../../src/jarvis/tools.js';

// ---- helpers ----

type Call = { url: string; init: RequestInit; body: Record<string, unknown> | null };
type Route = (call: Call) => Response | Promise<Response>;

function mockFetch(routes: { claude?: Route; nebius?: Route; eleven?: Route }) {
  const calls: Call[] = [];
  const f = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    let body: Record<string, unknown> | null = null;
    try { body = typeof init.body === 'string' ? JSON.parse(init.body) : null; } catch { body = null; }
    const call = { url, init, body };
    calls.push(call);
    const route = url.includes('anthropic.com') ? routes.claude : url.includes('nebius') ? routes.nebius : url.includes('elevenlabs') ? routes.eleven : undefined;
    if (!route) throw new Error(`unexpected fetch ${url}`);
    return route(call);
  }) as typeof fetch;
  return { f, calls };
}

function anthropicStream(events: Record<string, unknown>[]): Response {
  const body = events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

const start = (usage: Record<string, unknown> = {}) => ({
  type: 'message_start',
  message: {
    id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null,
    usage: { input_tokens: 1000, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, speed: 'fast', ...usage },
  },
});
const toolBlock = (index: number, id: string, name: string, chunks: string[]) => [
  { type: 'content_block_start', index, content_block: { type: 'tool_use', id, name, input: {} } },
  ...chunks.map(partial_json => ({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json } })),
  { type: 'content_block_stop', index },
];
const textBlock = (index: number, chunks: string[]) => [
  { type: 'content_block_start', index, content_block: { type: 'text', text: '' } },
  ...chunks.map(text => ({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } })),
  { type: 'content_block_stop', index },
];
const end = (stop_reason: string, output_tokens = 100) => [
  { type: 'message_delta', delta: { stop_reason, stop_sequence: null }, usage: { output_tokens } },
  { type: 'message_stop' },
];

const goodTurn = () => anthropicStream([
  start(),
  ...toolBlock(0, 'toolu_1', 'command', ['{"phrase": "go to', ' site", "why": "Site view"}']),
  ...toolBlock(1, 'toolu_2', 'focus', ['{"target": "Paint shop"}']), // missing why: skipped
  ...textBlock(2, ['On site. Corri', 'dor 2.5 m clear.']),
  ...end('end_turn'),
]);

function nebiusReply(toolCalls: { name: string; args: string }[], content = 'Done.'): Response {
  return Response.json({
    model: 'nebius-model',
    choices: [{ message: { content, tool_calls: toolCalls.map((c, i) => ({ id: `call_${i}`, type: 'function', function: { name: c.name, arguments: c.args } })) } }],
    usage: { prompt_tokens: 1000, completion_tokens: 100 },
  });
}

const KEYS: Env = { ANTHROPIC_API_KEY: 'test-anthropic', NEBIUS_API_KEY: 'test-nebius', ELEVENLABS_API_KEY: 'test-eleven' };

function setup(env: Env, routes: Parameters<typeof mockFetch>[0], extra: Partial<JarvisOptions> = {}) {
  const { f, calls } = mockFetch(routes);
  const logs: string[] = [];
  const jarvis = createJarvis({ env: () => env, fetch: f, log: l => logs.push(l), ...extra });
  return { jarvis, calls, logs };
}

const post = (route: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`http://localhost:5173/api/jarvis/${route}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const get = (route: string, headers: Record<string, string> = {}) => new Request(`http://localhost:5173/api/jarvis/${route}`, { headers });

async function events(res: Response) {
  const text = await res.text();
  return text.split('\n\n').filter(Boolean).map(chunk => JSON.parse(chunk.replace(/^data: /, '')) as Record<string, unknown>);
}

const LOCAL = { ip: '127.0.0.1', local: true };
const statusOf = async (j: { handle: (r: Request, i?: { ip?: string; local?: boolean }) => Promise<Response> }, info: { ip?: string; local?: boolean }) =>
  (await (await j.handle(get('status'), info)).json()) as Record<string, unknown>;

beforeEach(() => resetFallbacks());

// ---- pure helpers ----

describe('SentenceSplitter', () => {
  it('emits whole sentences as they complete and keeps decimals together', () => {
    const s = new SentenceSplitter();
    expect(s.push('Move M4 2.5 m le')).toEqual([]);
    expect(s.push('ft. Corridor kept! Next')).toEqual(['Move M4 2.5 m left.', 'Corridor kept!']);
    expect(s.flush()).toBe('Next');
    expect(s.flush()).toBeNull();
  });
});

describe('tool schemas', () => {
  it('keep strict tools within the API limit of 24 optional parameters', () => {
    const optional = (schema: Record<string, unknown>): number => {
      const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
      const req = new Set((schema.required ?? []) as string[]);
      return Object.entries(props).reduce((n, [k, v]) => n + (req.has(k) ? 0 : 1) + (v.type === 'object' ? optional(v) : 0), 0);
    };
    const total = JARVIS_TOOLS.filter(t => t.strict !== false).reduce((n, t) => n + optional(t.input_schema), 0);
    expect(total).toBeLessThanOrEqual(24);
  });
});

describe('checkToolInput', () => {
  it('accepts valid input and drops null optionals', () => {
    expect(checkToolInput('move', { target: 'M4', dx: -2, dy: null, why: 'Clear corridor' })).toEqual({ target: 'M4', dx: -2, why: 'Clear corridor' });
  });
  it('rejects unknown tools, missing fields, wrong types and extra keys', () => {
    expect(checkToolInput('teleport', { why: 'x' })).toBeNull();
    expect(checkToolInput('focus', { target: 'M4' })).toBeNull();
    expect(checkToolInput('move', { target: 'M4', dx: '2', why: 'x' })).toBeNull();
    expect(checkToolInput('remove', { target: 'M4', why: 'x', extra: 1 })).toBeNull();
    expect(checkToolInput('place', { asset: 'workbench', at: { x: 1 }, why: 'x' })).toBeNull();
  });
});

describe('Guards', () => {
  it('limits per minute and resets at UTC midnight', () => {
    let t = Date.UTC(2026, 10, 28, 23, 59, 0);
    const g = new Guards(() => t);
    for (let i = 0; i < 20; i++) expect(g.take('brain', 'a')).toBe(true);
    expect(g.take('brain', 'a')).toBe(false);
    expect(g.take('brain', 'b')).toBe(true);
    g.addSpend(5);
    expect(g.underSpendCap(5)).toBe(false);
    t += 61_000; // next UTC day
    expect(g.take('brain', 'a')).toBe(true);
    expect(g.underSpendCap(5)).toBe(true);
  });
  it('caps the daily brain count and speech characters', () => {
    let t = Date.UTC(2026, 10, 28, 1, 0, 0);
    const g = new Guards(() => t);
    for (let i = 0; i < 300; i++) {
      if (i % 20 === 0) t += 61_000;
      expect(g.take('brain', 'a')).toBe(true);
    }
    t += 61_000;
    expect(g.take('brain', 'a')).toBe(false);
    expect(g.takeChars(15, 20)).toBe(true);
    expect(g.takeChars(10, 20)).toBe(false);
    g.returnChars(15);
    expect(g.takeChars(20, 20)).toBe(true);
    expect(g.hasChars(20)).toBe(false);
  });
});

// ---- brain ----

describe('POST /api/jarvis/brain', () => {
  it('streams step + tool as each tool block closes, then sentences, then done with cost', async () => {
    const { jarvis, calls } = setup(KEYS, { claude: goodTurn });
    const res = await jarvis.handle(post('brain', { text: 'go to site', state: 'Buildings: Paint shop.' }), LOCAL);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const ev = await events(res);
    expect(ev.map(e => e.type)).toEqual(['step', 'tool', 'say', 'say', 'done']);
    expect(ev[0]).toEqual({ type: 'step', text: 'Site view' });
    expect(ev[1]).toEqual({ type: 'tool', id: 'toolu_1', name: 'command', input: { phrase: 'go to site', why: 'Site view' } });
    expect(ev[2]).toEqual({ type: 'say', text: 'On site.' });
    expect(ev[3]).toEqual({ type: 'say', text: 'Corridor 2.5 m clear.' });
    expect(ev[4]).toMatchObject({ type: 'done', model: 'claude-opus-5-5', costUsd: 0.012 });

    const req = calls[0];
    expect(req.url).toContain('/v1/messages');
    expect(req.body).toMatchObject({
      model: 'claude-opus-5-5', max_tokens: 1500, speed: 'fast', output_config: { effort: 'low' }, tool_choice: { type: 'auto' }, stream: true, fallbacks: 'default',
    });
    expect(req.body?.thinking).toBeUndefined();
    const system = req.body?.system as { text: string; cache_control: unknown }[];
    expect(system[0].cache_control).toEqual({ type: 'ephemeral' });
    const tools = req.body?.tools as { name: string; strict: boolean; eager_input_streaming: boolean }[];
    expect(tools.map(t => t.name)).toEqual(['place', 'move', 'edit', 'remove', 'clear', 'undo', 'app', 'zone', 'hall', 'flow', 'note', 'focus', 'command']);
    expect(tools.every(t => t.eager_input_streaming)).toBe(true);
    expect(tools.filter(t => !t.strict).map(t => t.name)).toEqual(['zone', 'hall', 'flow']);
    const messages = req.body?.messages as { role: string; content: unknown }[];
    expect(messages.at(-1)).toEqual({ role: 'user', content: [{ type: 'text', text: 'State summary:\nBuildings: Paint shop.\n\nRequest: go to site' }] });
    expect(new Headers(req.init.headers).get('anthropic-beta')).toContain('server-side-fallback-2026-07-01');
  });

  it('drops server-side fallback after a 400 and retries once without it', async () => {
    let n = 0;
    const { jarvis, calls, logs } = setup(KEYS, {
      claude: () => (n++ === 0
        ? Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'fallbacks not supported with speed' } }, { status: 400 })
        : goodTurn()),
    });
    const ev = await events(await jarvis.handle(post('brain', { text: 'go to site', state: '' }), LOCAL));
    expect(ev.at(-1)?.type).toBe('done');
    expect(calls).toHaveLength(2);
    expect(calls[1].body?.fallbacks).toBeUndefined();
    expect(calls[1].body?.speed).toBe('fast');
    expect(fallbacksEnabled()).toBe(false);
    expect(logs.some(l => l.includes('fallbacks rejected'))).toBe(true);
  });

  it('retries at standard speed when fast mode is rate limited', async () => {
    let n = 0;
    const { jarvis, calls } = setup(KEYS, {
      claude: () => (n++ === 0 ? Response.json({ type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } }, { status: 429 }) : goodTurn()),
    });
    const ev = await events(await jarvis.handle(post('brain', { text: 'go to site', state: '' }), LOCAL));
    expect(ev.at(-1)?.type).toBe('done');
    expect(calls[1].body?.speed).toBe('standard');
  });

  it('falls back to Nebius when Claude errors before any output', async () => {
    const { jarvis, calls } = setup(KEYS, {
      claude: () => Response.json({ type: 'error', error: { type: 'api_error', message: 'boom' } }, { status: 500 }),
      nebius: () => nebiusReply([
        { name: 'command', args: '{"phrase":"go to site","why":"Site view"}' },
        { name: 'move', args: '{not json' },
      ], 'On site. Ready.'),
    });
    const ev = await events(await jarvis.handle(post('brain', { text: 'go to site', state: 'S' }), LOCAL));
    expect(ev.map(e => e.type)).toEqual(['step', 'tool', 'say', 'say', 'done']);
    expect(ev[1]).toEqual({ type: 'tool', id: 'call_0', name: 'command', input: { phrase: 'go to site', why: 'Site view' } });
    expect(ev[4]).toMatchObject({ type: 'done', model: 'nebius-model' });
    const neb = calls.find(c => c.url.includes('nebius'))!;
    expect(neb.url).toBe('https://api.tokenfactory.nebius.com/v1/chat/completions');
    expect(new Headers(neb.init.headers).get('authorization')).toBe('Bearer test-nebius');
    expect((neb.body?.tools as unknown[] | undefined)?.length).toBe(13);
  });

  it('sends the session context first as its own cached block, and picks the deep tier for planning', async () => {
    const { jarvis, calls, logs } = setup(KEYS, { claude: goodTurn });
    await events(await jarvis.handle(post('brain', { text: 'lay out a full composite line in this hall', state: 'S', context: 'Catalogue: Workbench 2.4x0.9.' }), LOCAL));
    const body = calls[0].body!;
    expect(body).toMatchObject({ model: 'claude-opus-5-5', speed: 'fast', output_config: { effort: 'low' }, max_tokens: 4000 });
    const content = (body.messages as { content: { text: string; cache_control?: unknown }[] }[])[0].content;
    expect(content[0]).toEqual({ type: 'text', text: 'Catalogue: Workbench 2.4x0.9.', cache_control: { type: 'ephemeral' } });
    expect(content[1].text).toBe('State summary:\nS\n\nRequest: lay out a full composite line in this hall');
    expect(logs.some(l => l.includes('tier=deep'))).toBe(true);
  });

  it('keeps commands on the quick tier', () => {
    expect(pickTier('place four workbenches along the north wall')).toBe('quick');
    expect(pickTier('make it night and show the traffic')).toBe('quick');
    expect(pickTier('why is M8 tight')).toBe('deep');
    expect(pickTier('what should I improve first')).toBe('deep');
  });

  it('moves to Nebius when Claude has not started within the first-token window', async () => {
    const hang: Route = ({ init }) => new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    const { jarvis, logs } = setup(KEYS, { claude: hang, nebius: () => nebiusReply([], 'Standing by.') }, { firstTokenMs: 30 });
    const ev = await events(await jarvis.handle(post('brain', { text: 'status?', state: '' }), LOCAL));
    expect(ev.map(e => e.type)).toEqual(['say', 'done']);
    expect(logs.some(l => l.includes('no first token'))).toBe(true);
  });

  it('uses Nebius alone when no Claude key is set', async () => {
    const { jarvis, calls } = setup({ NEBIUS_API_KEY: 'n' }, { nebius: () => nebiusReply([], 'Ready.') });
    const status = await (await jarvis.handle(get('status'), LOCAL)).json();
    expect(status).toMatchObject({ smart: true, brain: 'nebius', tts: false, stt: false });
    const ev = await events(await jarvis.handle(post('brain', { text: 'hi', state: '' }), LOCAL));
    expect(ev.map(e => e.type)).toEqual(['say', 'done']);
    expect(calls.every(c => !c.url.includes('anthropic'))).toBe(true);
  });

  it('reports a refusal as an error when nothing was said and no backup exists', async () => {
    const { jarvis } = setup({ ANTHROPIC_API_KEY: 'a' }, { claude: () => anthropicStream([start(), ...end('refusal', 0)]) });
    const ev = await events(await jarvis.handle(post('brain', { text: 'x', state: '' }), LOCAL));
    expect(ev).toEqual([{ type: 'error', message: 'Request declined.' }]);
  });

  it('emits an error when Claude fails mid-stream after output', async () => {
    const broken = () => {
      const enc = new TextEncoder();
      const head = [start(), ...toolBlock(0, 'toolu_1', 'command', ['{"phrase":"walk","why":"Walk mode"}'])]
        .map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(enc.encode(head));
          setTimeout(() => c.error(new Error('socket hang up')), 5);
        },
      });
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };
    const { jarvis, calls } = setup(KEYS, { claude: broken, nebius: () => nebiusReply([]) });
    const ev = await events(await jarvis.handle(post('brain', { text: 'walk', state: '' }), LOCAL));
    expect(ev.map(e => e.type)).toEqual(['step', 'tool', 'error']);
    expect(calls.some(c => c.url.includes('nebius'))).toBe(false);
  });

  it('validates the body and enforces limits, budget and the kill switch', async () => {
    const { jarvis } = setup(KEYS, { claude: goodTurn });
    expect((await jarvis.handle(post('brain', { state: 'x' }), LOCAL)).status).toBe(400);
    expect((await jarvis.handle(new Request('http://localhost/api/jarvis/brain', { method: 'POST', body: 'nope' }), LOCAL)).status).toBe(400);
    expect((await jarvis.handle(get('brain'), LOCAL)).status).toBe(405);
    expect((await jarvis.handle(post('brain', { text: 'x' }, { origin: 'https://evil.example' }), LOCAL)).status).toBe(403);
    expect((await jarvis.handle(post('brain', { text: 'x' }, { origin: 'http://localhost:5173' }), LOCAL)).status).toBe(200);

    const off = setup({ ...KEYS, JARVIS_OFF: '1' }, {});
    expect((await off.jarvis.handle(post('brain', { text: 'x' }), LOCAL)).status).toBe(503);
    expect(await statusOf(off.jarvis, LOCAL)).toMatchObject({ smart: false, tts: false, stt: false, brain: null });

    const none = setup({}, {});
    expect((await none.jarvis.handle(post('brain', { text: 'x' }), LOCAL)).status).toBe(503);

    const capped = setup({ ...KEYS, JARVIS_DAILY_CAP_USD: '0.01' }, { claude: goodTurn });
    await events(await capped.jarvis.handle(post('brain', { text: 'x' }), LOCAL)); // costs 0.012
    expect((await capped.jarvis.handle(post('brain', { text: 'x' }), LOCAL)).status).toBe(429);
    expect((await statusOf(capped.jarvis, LOCAL)).smart).toBe(false);
  });

  it('rate limits each caller to 20 brain calls a minute and status then reports smart:false', async () => {
    const { jarvis } = setup(KEYS, { claude: goodTurn });
    const caller = { ip: '10.0.0.5', local: true };
    for (let i = 0; i < 20; i++) await (await jarvis.handle(post('brain', { text: 'x' }), caller)).text();
    expect((await jarvis.handle(post('brain', { text: 'x' }), caller)).status).toBe(429);
    expect((await statusOf(jarvis, caller)).smart).toBe(false);
    expect((await statusOf(jarvis, LOCAL)).smart).toBe(true);
  });
});

// ---- unlock ----

describe('JARVIS_UNLOCK', () => {
  it('requires the header from non-local callers only', async () => {
    const env = { ...KEYS, JARVIS_UNLOCK: 'open-sesame' };
    const { jarvis } = setup(env, { claude: goodTurn, eleven: () => Response.json({ token: 'sutkn_1' }) });
    const remote = { ip: '203.0.113.9', local: false };
    expect((await jarvis.handle(post('brain', { text: 'x' }), remote)).status).toBe(401);
    expect((await jarvis.handle(post('brain', { text: 'x', unlock: 'wrong' }), remote)).status).toBe(401);
    expect((await jarvis.handle(post('brain', { text: 'x', unlock: 'open-sesame' }), remote)).status).toBe(200);
    expect((await jarvis.handle(post('brain', { text: 'x' }, { 'x-jarvis-unlock': 'open-sesame' }), remote)).status).toBe(200);
    expect((await jarvis.handle(get('stt-token'), remote)).status).toBe(401);
    expect((await jarvis.handle(get('stt-token', { 'x-jarvis-unlock': 'open-sesame' }), remote)).status).toBe(200);
    expect(await statusOf(jarvis, remote)).toMatchObject({ smart: false, brain: null, locked: true });
    expect(await (await jarvis.handle(get('status', { 'x-jarvis-unlock': 'open-sesame' }), remote)).json()).toMatchObject({ smart: true, brain: 'claude', locked: false });
    expect((await jarvis.handle(post('brain', { text: 'x' }), LOCAL)).status).toBe(200);
  });
});

// ---- voice ----

describe('POST /api/jarvis/tts', () => {
  it('streams ElevenLabs Flash audio through, capped at 300 characters', async () => {
    const audio = new Uint8Array([0xff, 0xfb, 0x90, 0x64]);
    const { jarvis, calls } = setup(KEYS, { eleven: () => new Response(audio, { headers: { 'content-type': 'audio/mpeg' } }) });
    const res = await jarvis.handle(post('tts', { text: 'x'.repeat(400) }), LOCAL);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('audio/mpeg');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(audio);
    expect(calls[0].url).toBe('https://api.elevenlabs.io/v1/text-to-speech/onwK4e9ZLuTAKqWW03F9/stream?output_format=mp3_44100_64');
    expect(calls[0].body).toEqual({ text: 'x'.repeat(300), model_id: 'eleven_flash_v2_5' });
    expect(new Headers(calls[0].init.headers).get('xi-api-key')).toBe('test-eleven');
  });

  it('returns 204 when off or unconfigured, and enforces the daily character cap', async () => {
    expect((await setup({ ...KEYS, JARVIS_OFF: '1' }, {}).jarvis.handle(post('tts', { text: 'Ready.' }), LOCAL)).status).toBe(204);
    expect((await setup({ ANTHROPIC_API_KEY: 'a' }, {}).jarvis.handle(post('tts', { text: 'Ready.' }), LOCAL)).status).toBe(204);

    let ok = false;
    const { jarvis } = setup({ ...KEYS, JARVIS_TTS_DAILY_CHARS: '10', JARVIS_VOICE_ID: 'voice123' }, {
      eleven: () => (ok ? new Response(new Uint8Array([1])) : new Response('nope', { status: 401 })),
    });
    expect((await jarvis.handle(post('tts', { text: 'Ready.' }), LOCAL)).status).toBe(502); // failure gives the characters back
    ok = true;
    expect((await jarvis.handle(post('tts', { text: 'Ready.' }), LOCAL)).status).toBe(200);
    expect((await jarvis.handle(post('tts', { text: 'Ready.' }), LOCAL)).status).toBe(429);
    expect((await statusOf(jarvis, LOCAL)).tts).toBe(true);
    expect((await jarvis.handle(post('tts', { text: 'Done' }), LOCAL)).status).toBe(200); // 6 + 4 = cap
    expect((await statusOf(jarvis, LOCAL)).tts).toBe(false);
  });
});

describe('GET /api/jarvis/stt-token', () => {
  it('returns a single-use realtime token', async () => {
    const { jarvis, calls } = setup(KEYS, { eleven: () => Response.json({ token: 'sutkn_abc' }) });
    const res = await jarvis.handle(get('stt-token'), LOCAL);
    expect(await res.json()).toEqual({ token: 'sutkn_abc' });
    expect(calls[0].url).toBe('https://api.elevenlabs.io/v1/single-use-token/realtime_scribe');
    expect(calls[0].init.method).toBe('POST');
    expect((await setup({}, {}).jarvis.handle(get('stt-token'), LOCAL)).status).toBe(204);
  });
});

// ---- Node bridge used by the dev server ----

describe('node bridge', () => {
  let server: Server | null = null;
  afterEach(() => new Promise<void>(r => (server ? server.close(() => r()) : r())));

  it('passes requests through and streams SSE chunks back as they are produced', async () => {
    const { jarvis } = setup(KEYS, { claude: goodTurn });
    server = createServer((req, res) => {
      toWebRequest(req).then(r => jarvis.handle(r, clientInfo(req))).then(r => sendWebResponse(res, r));
    });
    await new Promise<void>(r => server!.listen(0, '127.0.0.1', () => r()));
    const { port } = server.address() as AddressInfo;
    const status = await fetch(`http://127.0.0.1:${port}/api/jarvis/status`);
    expect(await status.json()).toMatchObject({ smart: true, brain: 'claude' });
    const res = await fetch(`http://127.0.0.1:${port}/api/jarvis/brain`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'go to site' }) });
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect((await events(res)).map(e => e.type)).toEqual(['step', 'tool', 'say', 'say', 'done']);
  });
});

// ---- spend, limits and abuse resistance ----

const sseBody = (events: Record<string, unknown>[]) => events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');

describe('spend and limit hardening', () => {
  it('holds the worst case of calls in flight against the daily cap', () => {
    const g = new Guards(() => Date.UTC(2026, 10, 28, 12));
    g.hold(4);
    expect(g.underSpendCap(5)).toBe(true);
    g.hold(1);
    expect(g.underSpendCap(5)).toBe(false);
    g.release(1);
    g.addSpend(0.5);
    expect(g.underSpendCap(5)).toBe(true);
    g.release(4);
    expect(g.spent()).toBe(0.5);
  });

  it('refuses a concurrent brain call while one in flight could already reach the cap', async () => {
    let open!: () => void;
    const gate = new Promise<void>(r => { open = r; });
    const { jarvis } = setup({ ANTHROPIC_API_KEY: 'a', JARVIS_DAILY_CAP_USD: '0.05' }, { claude: async () => { await gate; return goodTurn(); } });
    const first = await jarvis.handle(post('brain', { text: 'x' }), LOCAL);
    expect(first.status).toBe(200);
    expect((await jarvis.handle(post('brain', { text: 'x' }), LOCAL)).status).toBe(429);
    open();
    expect((await events(first)).at(-1)?.type).toBe('done'); // costs 0.012, under the cap
    expect((await jarvis.handle(post('brain', { text: 'x' }), LOCAL)).status).toBe(200);
  });

  it('ends a stalled Claude stream with an error at the deadline and releases its hold', async () => {
    const stall: Route = ({ init }) => {
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode(sseBody([start(), { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }])));
          init.signal?.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError')));
        },
      });
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };
    const { jarvis, calls, logs } = setup(KEYS, { claude: stall, nebius: () => nebiusReply([]) }, { deadlineMs: 50 });
    const ev = await events(await jarvis.handle(post('brain', { text: 'x' }), LOCAL));
    expect(ev).toEqual([{ type: 'error', message: 'Brain unavailable.' }]);
    expect(calls.some(c => c.url.includes('nebius'))).toBe(false);
    expect(logs.some(l => l.includes('over deadline'))).toBe(true);
    expect(jarvis.guards.underSpendCap(0.009)).toBe(true); // only the input cost (0.008) stays counted
  });

  it('charges streamed output against the budget when a stream breaks before its final usage', async () => {
    const broken = () => {
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode(sseBody([start(), ...textBlock(0, ['word '.repeat(600)]).slice(0, 2)])));
          setTimeout(() => c.error(new Error('socket hang up')), 5);
        },
      });
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };
    const { jarvis } = setup({ ANTHROPIC_API_KEY: 'a' }, { claude: broken });
    const ev = await events(await jarvis.handle(post('brain', { text: 'x' }), LOCAL));
    expect(ev.at(-1)).toEqual({ type: 'error', message: 'Brain unavailable.' });
    expect(jarvis.guards.spent()).toBeGreaterThan(0.008 + 900 * 40e-6); // input plus about 1000 output tokens
  });

  it('treats any JARVIS_OFF value other than empty or a clear "no" as off', () => {
    for (const v of ['1', '1\n', ' true ', 'TRUE', 'yes', 'on']) expect(readConfig({ JARVIS_OFF: v }).off).toBe(true);
    for (const v of [undefined, '', ' ', '0', 'false', 'No', 'off']) expect(readConfig({ JARVIS_OFF: v }).off).toBe(false);
  });

  it('refuses requests a browser marks as coming from another site, including GETs without Origin', async () => {
    const { jarvis } = setup(KEYS, { claude: goodTurn, eleven: () => Response.json({ token: 'sutkn_1' }) });
    expect((await jarvis.handle(get('stt-token', { 'sec-fetch-site': 'cross-site' }), LOCAL)).status).toBe(403);
    expect((await jarvis.handle(post('tts', { text: 'Hi.' }, { 'sec-fetch-site': 'same-site' }), LOCAL)).status).toBe(403);
    expect((await jarvis.handle(get('stt-token', { 'sec-fetch-site': 'same-origin' }), LOCAL)).status).toBe(200);
    expect((await jarvis.handle(post('brain', { text: 'x' }, { 'sec-fetch-site': 'same-origin' }), LOCAL)).status).toBe(200);
  });

  it('keys IPv6 callers by their /64 so address rotation does not reset limits', async () => {
    expect(rateKey('2001:db8:1:2:aaaa::1')).toBe('2001:db8:1:2::/64');
    expect(rateKey('2001:0db8:0001:0002:bbbb:cccc:dddd:eeee')).toBe('2001:db8:1:2::/64');
    expect(rateKey('2001:db8::7')).toBe('2001:db8:0:0::/64');
    expect(rateKey('::ffff:10.0.0.1')).toBe('10.0.0.1');
    expect(rateKey('203.0.113.9')).toBe('203.0.113.9');
    expect(rateKey('unknown')).toBe('unknown');
    const { jarvis } = setup(KEYS, { claude: goodTurn });
    for (let i = 0; i < 20; i++) await (await jarvis.handle(post('brain', { text: 'x' }), { ip: `2001:db8:1:2::${i + 1}`, local: true })).text();
    expect((await jarvis.handle(post('brain', { text: 'x' }), { ip: '2001:db8:1:2:ffff::9', local: true })).status).toBe(429);
    expect((await jarvis.handle(post('brain', { text: 'x' }), { ip: '2001:db8:1:3::1', local: true })).status).toBe(200);
  });

  it('caps speech-to-text tokens per day across all callers, and status checks store nothing', () => {
    const g = new Guards(() => Date.UTC(2026, 10, 28, 12));
    for (let i = 0; i < 1500; i++) expect(g.take('stt', `10.0.${i >> 8}.${i & 255}`)).toBe(true);
    expect(g.take('stt', '192.0.2.1')).toBe(false);
    const fresh = new Guards(() => Date.UTC(2026, 10, 28, 12));
    for (let i = 0; i < 100; i++) fresh.canCall('brain', `198.51.100.${i}`);
    expect((fresh as unknown as { minute: Map<string, number[]> }).minute.size).toBe(0);
  });

  it('returns 502 and gives the characters back when ElevenLabs is unreachable or slow', async () => {
    let fail = true;
    const { jarvis } = setup({ ...KEYS, JARVIS_TTS_DAILY_CHARS: '6' }, {
      eleven: () => { if (fail) throw new TypeError('fetch failed'); return new Response(new Uint8Array([1])); },
    });
    expect((await jarvis.handle(post('tts', { text: 'Ready.' }), LOCAL)).status).toBe(502);
    fail = false;
    expect((await jarvis.handle(post('tts', { text: 'Ready.' }), LOCAL)).status).toBe(200);

    const cfg = readConfig(KEYS);
    const hang = ((_url: unknown, init: RequestInit = {}) => new Promise<Response>((_ok, reject) => {
      init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    })) as typeof fetch;
    expect((await speak(cfg, 'Ready.', hang, () => {}, 20)).status).toBe(502);
    expect((await sttToken(cfg, hang, () => {}, 20)).status).toBe(502);
  });

  it('treats loopback callers that came through a local proxy or tunnel as remote', () => {
    const req = (headers: Record<string, string>) => ({ socket: { remoteAddress: '127.0.0.1' }, headers }) as unknown as IncomingMessage;
    expect(clientInfo(req({})).local).toBe(true);
    expect(clientInfo(req({ 'x-forwarded-for': '203.0.113.9' })).local).toBe(false);
    expect(clientInfo(req({ forwarded: 'for=203.0.113.9' })).local).toBe(false);
  });
});
