import Anthropic from '@anthropic-ai/sdk';
import { streamClaude, type Meter } from './claude.js';
import { pickTier, TIERS, type JarvisConfig } from './config.js';
import type { Guards } from './guards.js';
import { linkSignals, type Emit } from './http.js';
import { runNebius } from './nebius.js';

/** Claude must start answering within this window, or the request moves to Nebius (when configured). */
export const FIRST_TOKEN_MS = 6000;
/** The whole request ends inside this window, so the caller gets a closing event before the host's 60 s limit. */
export const BRAIN_DEADLINE_MS = 50_000;
const CLAUDE_AUTH_BACKOFF_MS = 10 * 60_000;
/** Line between the layout and the per-turn lines of a state summary (LIVE in core/summary.ts). */
const LIVE_MARK = '\n@@live\n';

export interface BrainDeps {
  cfg: JarvisConfig;
  guards: Guards;
  fetch?: typeof fetch;
  now: () => number;
  log: (line: string) => void;
  /** Shared across requests: Claude is skipped until this time after an auth failure. */
  health: { claudeDownUntil: number };
  firstTokenMs?: number;
  deadlineMs?: number;
}

export function brainProvider(cfg: JarvisConfig, health: BrainDeps['health'], now: number): 'claude' | 'nebius' | null {
  if (cfg.anthropicKey && health.claudeDownUntil <= now) return 'claude';
  if (cfg.nebiusKey) return 'nebius';
  if (cfg.anthropicKey) return 'claude';
  return null;
}

const statusOf = (err: unknown) =>
  err instanceof Anthropic.APIError ? String(err.status ?? 'network') : (err as { status?: number })?.status ?? (err as Error)?.name ?? 'error';

/** One spoken request: Claude first, Nebius when Claude is missing, fails, or is slow to start. */
export async function runBrain(text: string, state: string, emit: Emit, signal: AbortSignal, deps: BrainDeps, context = ''): Promise<void> {
  // `signal` aborts when the caller goes away; `work` also aborts at the deadline, which still ends with an error event.
  const deadline = linkSignals(signal);
  const timer = setTimeout(() => deadline.abort(), deps.deadlineMs ?? BRAIN_DEADLINE_MS);
  try {
    await brainTurn(text, state, emit, signal, deadline.signal, deps, context);
  } finally {
    clearTimeout(timer);
  }
}

async function brainTurn(text: string, state: string, emit: Emit, signal: AbortSignal, work: AbortSignal, deps: BrainDeps, context: string): Promise<void> {
  const { cfg, guards, log, now } = deps;
  const t0 = now();
  let emitted = 0;
  const out: Emit = e => {
    emitted++;
    emit(e);
  };
  const firstTokenMs = deps.firstTokenMs ?? FIRST_TOKEN_MS;
  // The client sends the layout, a marker line, then the per-turn lines: the layout part is cached.
  const cut = state.indexOf(LIVE_MARK);
  const layout = cut >= 0 ? state.slice(0, cut).trim() : '';
  const live = (cut >= 0 ? state.slice(cut + LIVE_MARK.length) : state).trim();
  const stable = layout ? `Layout:\n${layout}` : '';
  const userContent = `${layout ? 'Now' : 'State summary'}:\n${live || '(none)'}\n\nRequest: ${text}`;
  const tier = pickTier(text);
  const tryClaude = !!cfg.anthropicKey && (deps.health.claudeDownUntil <= now() || !cfg.nebiusKey);

  if (tryClaude && cfg.anthropicKey) {
    const meter: Meter = { usd: 0 };
    const ctl = linkSignals(work);
    let firstAt = 0;
    let timedOut = false;
    const timer = cfg.nebiusKey
      ? setTimeout(() => {
          if (!firstAt) {
            timedOut = true;
            ctl.abort();
          }
        }, firstTokenMs)
      : null;
    try {
      const r = await streamClaude({
        apiKey: cfg.anthropicKey,
        fetch: deps.fetch,
        userContent,
        context,
        stable,
        tier,
        emit: out,
        signal: ctl.signal,
        meter,
        log,
        onFirstToken: () => {
          firstAt = now();
          if (timer) clearTimeout(timer);
        },
      });
      guards.addSpend(meter.usd);
      if (r.stopReason === 'refusal') {
        log(`brain claude refusal first=${firstAt ? firstAt - t0 : -1}ms total=${now() - t0}ms`);
        if (emitted > 0 || !cfg.nebiusKey) {
          out({ type: 'error', message: 'Request declined.' });
          return;
        }
      } else {
        log(`brain claude ok tier=${tier} effort=${TIERS[tier].effort} first=${firstAt - t0}ms total=${now() - t0}ms stop=${r.stopReason}`);
        out({ type: 'done', ms: now() - t0, model: r.model, costUsd: round(meter.usd) });
        return;
      }
    } catch (err) {
      guards.addSpend(meter.usd);
      if (signal.aborted) return;
      if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
        deps.health.claudeDownUntil = now() + CLAUDE_AUTH_BACKOFF_MS;
      }
      log(timedOut ? `brain claude no first token in ${firstTokenMs}ms` : work.aborted ? `brain claude over deadline after ${now() - t0}ms` : `brain claude failed ${statusOf(err)} after ${now() - t0}ms`);
      if (emitted > 0 || !cfg.nebiusKey) {
        out({ type: 'error', message: 'Brain unavailable.' });
        return;
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  if (!cfg.nebiusKey) {
    out({ type: 'error', message: 'Brain not configured.' });
    return;
  }
  if (work.aborted) {
    out({ type: 'error', message: 'Brain unavailable.' });
    return;
  }
  const meter: Meter = { usd: 0 };
  try {
    const r = await runNebius({
      apiKey: cfg.nebiusKey,
      base: cfg.nebiusBase,
      model: cfg.nebiusModel,
      fetch: deps.fetch,
      userContent: [context, stable, userContent].filter(Boolean).join('\n\n'),
      emit: out,
      signal: work,
      meter,
      log,
    });
    guards.addSpend(meter.usd);
    log(`brain nebius ok total=${now() - t0}ms`);
    out({ type: 'done', ms: now() - t0, model: r.model, costUsd: round(meter.usd) });
  } catch (err) {
    guards.addSpend(meter.usd);
    if (signal.aborted) return;
    log(`brain nebius failed ${statusOf(err)} after ${now() - t0}ms`);
    out({ type: 'error', message: 'Brain unavailable.' });
  }
}

const round = (usd: number) => Math.round(usd * 1e6) / 1e6;
