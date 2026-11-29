import { createHash, timingSafeEqual } from 'node:crypto';
import { brainProvider, runBrain } from './brain.js';
import { claudeWorstCaseUsd } from './claude.js';
import { pickTier, readConfig, type Env, type JarvisConfig } from './config.js';
import { checkConversation, oneShot, utf8, type Checked } from './conversation.js';
import { Guards } from './guards.js';
import { empty, json, sse } from './http.js';
import { TTS_MAX_CHARS, speak, sttToken } from './voice.js';

// Framework-agnostic handlers for /api/jarvis/*: Web standard Request in, Response out.
// The Vite dev middleware and the serverless functions both call `handle`.
//
// GET  /api/jarvis/status     -> { smart, tts, stt, brain, locked }
// POST /api/jarvis/brain      -> text/event-stream of BrainEvent (503 off or unconfigured, 429 limits, 413 conversation too long)
// POST /api/jarvis/tts        -> audio/mpeg stream (204 off, 429 limits)
// GET  /api/jarvis/stt-token  -> { token } (204 off, 429 limits)

export interface ClientInfo {
  /** Caller address, used for per-caller limits. */
  ip?: string;
  /** True only for loopback callers on the dev server; they skip the unlock check. */
  local?: boolean;
}

export interface JarvisOptions {
  env: () => Env;
  fetch?: typeof fetch;
  now?: () => number;
  log?: (line: string) => void;
  /** How long Claude may take to start before the request moves to Nebius. */
  firstTokenMs?: number;
  /** How long one brain request may run in total. */
  deadlineMs?: number;
  /** Send each brain call's model id and cost to the browser (the dev server; also `JARVIS_DEBUG_COST=1`). */
  exposeCost?: boolean;
}

export interface Jarvis {
  handle: (req: Request, info?: ClientInfo) => Promise<Response>;
  guards: Guards;
}

/** Room for the largest conversation the checks accept, in JSON bytes. */
export const MAX_BODY = 128_000;
const MAX_TEXT = 500;
const MAX_STATE = 12_000;
const MAX_CONTEXT = 12_000;
/** Most UTF-8 bytes of a one-shot request, held like a conversation. */
const MAX_ONE_SHOT = 48_000;
/** The 429 body when the day's brain budget is spent; the browser says so and stays on local commands. */
export const BUDGET_REACHED = 'Daily budget reached.';
const TOO_LONG = 'Conversation too long.';
/** The 429 body when this instance or this caller already has brain calls running; the browser retries shortly. */
export const BUSY = 'Busy.';

/** The conversation of a brain request: sent by the browser, or built from a one-shot { text, state, context }. */
function brainMessages(body: Record<string, unknown>, text: string): Checked {
  if (body.messages !== undefined) return checkConversation(body.messages);
  const state = typeof body.state === 'string' ? body.state.slice(0, MAX_STATE) : '';
  const context = typeof body.context === 'string' ? body.context.slice(0, MAX_CONTEXT) : '';
  const bytes = utf8(text) + utf8(state) + utf8(context);
  return bytes > MAX_ONE_SHOT ? { ok: false, error: TOO_LONG } : { ok: true, messages: oneShot(text, state, context), bytes };
}

export function createJarvis(opts: JarvisOptions): Jarvis {
  const now = opts.now ?? Date.now;
  const log = opts.log ?? ((line: string) => console.info(`[jarvis] ${line}`));
  const guards = new Guards(now);
  const health = { claudeDownUntil: 0 };
  const f: typeof fetch = opts.fetch ?? ((input, init) => fetch(input, init));

  async function handle(req: Request, info: ClientInfo = {}): Promise<Response> {
    const cfg = readConfig(opts.env());
    const ip = rateKey(info.ip || 'unknown');
    const local = info.local === true;
    const route = routeOf(req.url);
    try {
      switch (route) {
        case 'status': {
          if (req.method !== 'GET') return json(405, { error: 'Method not allowed.' });
          const open = !cfg.off && unlocked(cfg, local, req.headers.get('x-jarvis-unlock'));
          const provider = open ? brainProvider(cfg, health, now()) : null;
          return json(200, {
            smart: !!provider && guards.underSpendCap(cfg.dailyCapUsd) && guards.canCall('brain', ip),
            tts: open && !!cfg.elevenKey && guards.hasChars(cfg.ttsDailyChars, ip) && guards.canCall('tts', ip),
            stt: open && !!cfg.elevenKey && guards.canCall('stt', ip),
            brain: provider,
            locked: !!cfg.unlock && !unlocked(cfg, local, req.headers.get('x-jarvis-unlock')),
          });
        }
        case 'brain': {
          if (req.method !== 'POST') return json(405, { error: 'Method not allowed.' });
          if (!sameOrigin(req)) return json(403, { error: 'Forbidden.' });
          if (cfg.off) return json(503, { error: 'Assistant is off.' });
          if (!brainProvider(cfg, health, now())) return json(503, { error: 'Brain not configured.' });
          // The access code comes as a header, checked before the body is read; older pages put it in the body.
          const header = req.headers.get('x-jarvis-unlock');
          const early = header !== null ? gate(cfg, local, ip, header) : null;
          if (early) return early;
          const body = await readJson(req);
          if (!body) return json(400, { error: 'Bad request.' });
          const late = header === null ? gate(cfg, local, ip, typeof body.unlock === 'string' ? body.unlock : null) : null;
          if (late) return late;
          const text = typeof body.text === 'string' ? body.text.trim().slice(0, MAX_TEXT) : '';
          if (!text) return json(400, { error: 'Missing text.' });
          const conversation = brainMessages(body, text);
          if (!conversation.ok) return json(conversation.error === TOO_LONG ? 413 : 400, { error: conversation.error });
          const round = Number.isInteger(body.round) && (body.round as number) >= 1 ? (body.round as number) : 1;
          if (!guards.underSpendCap(cfg.dailyCapUsd) || !guards.callerUnderCap(ip, cfg.dailyCapUsd)) return json(429, { error: BUDGET_REACHED });
          // A few calls per instance and one per caller at a time, refused before any spend is held.
          if (!guards.enter(ip)) return json(429, { error: BUSY });
          if (!guards.take('brain', ip)) {
            guards.leave(ip);
            return json(429, { error: 'Too many requests.' });
          }
          // Spend is only known once a call ends, so its worst case, the whole conversation included, is held
          // against the cap while it runs.
          const tier = pickTier(text);
          const held = claudeWorstCaseUsd(conversation.bytes, tier);
          guards.hold(held);
          const deps = {
            cfg, guards, fetch: opts.fetch, now, log, health, firstTokenMs: opts.firstTokenMs, deadlineMs: opts.deadlineMs,
            ip, exposeCost: !!opts.exposeCost || cfg.debugCost,
          };
          const input = { messages: conversation.messages, tier, round };
          return sse(async (emit, signal) => {
            try {
              await runBrain(input, emit, signal, deps);
            } finally {
              guards.release(held);
              guards.leave(ip);
            }
          });
        }
        case 'tts': {
          if (req.method !== 'POST') return json(405, { error: 'Method not allowed.' });
          if (cfg.off || !cfg.elevenKey) return empty(204);
          if (!sameOrigin(req)) return json(403, { error: 'Forbidden.' });
          const locked = gate(cfg, local, ip, req.headers.get('x-jarvis-unlock'));
          if (locked) return locked;
          const body = await readJson(req);
          const text = typeof body?.text === 'string' ? body.text.trim().slice(0, TTS_MAX_CHARS) : '';
          if (!text) return json(400, { error: 'Missing text.' });
          if (!guards.take('tts', ip)) return json(429, { error: 'Too many requests.' });
          if (!guards.takeChars(text.length, cfg.ttsDailyChars, ip)) return json(429, { error: 'Daily speech budget reached.' });
          const res = await speak(cfg, text, f, log);
          if (res.status !== 200) guards.returnChars(text.length, ip);
          return res;
        }
        case 'stt-token': {
          if (req.method !== 'GET' && req.method !== 'POST') return json(405, { error: 'Method not allowed.' });
          if (cfg.off || !cfg.elevenKey) return empty(204);
          if (!sameOrigin(req)) return json(403, { error: 'Forbidden.' });
          const locked = gate(cfg, local, ip, req.headers.get('x-jarvis-unlock'));
          if (locked) return locked;
          if (!guards.take('stt', ip)) return json(429, { error: 'Too many requests.' });
          return await sttToken(cfg, f, log);
        }
        default:
          return json(404, { error: 'Not found.' });
      }
    } catch (err) {
      log(`${route || 'unknown'} failed: ${(err as Error)?.name ?? 'error'}`);
      return json(500, { error: 'Server error.' });
    }
  }

  /** Null when the caller may pass, otherwise the refusal. Wrong codes are counted, so a code cannot be guessed. */
  function gate(cfg: JarvisConfig, local: boolean, ip: string, provided: string | null): Response | null {
    if (!cfg.unlock || local) return null;
    if (!guards.canCall('unlock', ip)) return json(429, { error: 'Too many attempts.' });
    if (unlocked(cfg, local, provided)) return null;
    if (provided) guards.take('unlock', ip);
    return json(401, { error: 'Locked.' });
  }

  return { handle, guards };
}

function routeOf(url: string): string {
  const path = new URL(url, 'http://localhost').pathname.replace(/\/+$/, '');
  return path.startsWith('/api/jarvis/') ? path.slice('/api/jarvis/'.length) : '';
}

async function readJson(req: Request): Promise<Record<string, unknown> | null> {
  try {
    if (Number(req.headers.get('content-length')) > MAX_BODY) return null;
    const raw = await req.text();
    if (!raw || utf8(raw) > MAX_BODY) return null;
    const v: unknown = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function unlocked(cfg: JarvisConfig, local: boolean, provided: string | null): boolean {
  if (!cfg.unlock || local) return true;
  if (!provided) return false;
  const a = createHash('sha256').update(provided).digest();
  const b = createHash('sha256').update(cfg.unlock).digest();
  return timingSafeEqual(a, b);
}

/** Browser calls from another site are refused; requests without an Origin header (same-origin GETs, tools) pass. */
function sameOrigin(req: Request): boolean {
  // Browsers label where each request comes from, including GETs from another site's <img> or <script>
  // tags, which carry no Origin header.
  const site = req.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') return false;
  const origin = req.headers.get('origin');
  if (!origin) return true;
  let host: string;
  try {
    host = new URL(origin).host;
  } catch {
    return false;
  }
  const hosts = [new URL(req.url, 'http://localhost').host, req.headers.get('host'), req.headers.get('x-forwarded-host')];
  return hosts.some(h => !!h && h.split(',')[0].trim() === host);
}

/**
 * Key for per-caller limits. IPv6 callers are grouped by their /64, the block one subscriber usually
 * holds, so rotating through addresses inside it does not reset the limits.
 */
export function rateKey(ip: string): string {
  const v = ip.trim().toLowerCase().replace(/%.*$/, '');
  if (!v.includes(':')) return v;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
  if (mapped) return mapped[1];
  const halves = v.split('::');
  if (halves.length > 2) return v;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const groups = halves.length === 2 ? [...head, ...Array<string>(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head;
  const prefix = groups.slice(0, 4);
  if (prefix.length < 4 || !prefix.every(g => /^[0-9a-f]{1,4}$/.test(g))) return v;
  return `${prefix.map(g => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

/** Caller address as reported by the hosting proxy. */
export function clientIpFromHeaders(headers: Headers): string {
  return headers.get('x-real-ip')?.trim() || headers.get('x-forwarded-for')?.split(',')[0].trim() || 'unknown';
}
