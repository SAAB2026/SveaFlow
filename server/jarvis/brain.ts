import Anthropic from '@anthropic-ai/sdk';
import type { BrainMessage } from '../../src/jarvis/contract.js';
import { streamClaude, type Meter } from './claude.js';
import { flatten } from './conversation.js';
import { TIERS, type JarvisConfig, type Tier } from './config.js';
import type { Guards } from './guards.js';
import { linkSignals, type Emit } from './http.js';
import { runNebius } from './nebius.js';

/** Claude must start answering within this window, or the request moves to Nebius (when configured). */
export const FIRST_TOKEN_MS = 6000;
/** The whole request ends inside this window, so the caller gets a closing event before the host's 60 s limit. */
export const BRAIN_DEADLINE_MS = 50_000;
const CLAUDE_AUTH_BACKOFF_MS = 10 * 60_000;

/** One round of a spoken request: the checked conversation, its tier, and 1 for a new request or 2+ after tool results. */
export interface BrainInput { messages: BrainMessage[]; tier: Tier; round: number }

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
  /** The caller, whose spend counts against its share of the day's budget. */
  ip?: string;
  /** Send the model id and the cost of each call to the browser (development and the eval bench only). */
  exposeCost?: boolean;
}

export function brainProvider(cfg: JarvisConfig, health: BrainDeps['health'], now: number): 'claude' | 'nebius' | null {
  if (cfg.anthropicKey && health.claudeDownUntil <= now) return 'claude';
  if (cfg.nebiusKey) return 'nebius';
  if (cfg.anthropicKey) return 'claude';
  return null;
}

const statusOf = (err: unknown) =>
  err instanceof Anthropic.APIError ? String(err.status ?? 'network') : (err as { status?: number })?.status ?? (err as Error)?.name ?? 'error';

/**
 * One round: Claude first; Nebius when Claude is missing, fails, or is slow to start, but only on a new request,
 * since the backup cannot read tool results and would repeat the work.
 */
export async function runBrain(input: BrainInput, emit: Emit, signal: AbortSignal, deps: BrainDeps): Promise<void> {
  // `signal` aborts when the caller goes away; `work` also aborts at the deadline, which still ends with an error event.
  const deadline = linkSignals(signal);
  const timer = setTimeout(() => deadline.abort(), deps.deadlineMs ?? BRAIN_DEADLINE_MS);
  try {
    await brainTurn(input, emit, signal, deadline.signal, deps);
  } finally {
    clearTimeout(timer);
  }
}

async function brainTurn(input: BrainInput, emit: Emit, signal: AbortSignal, work: AbortSignal, deps: BrainDeps): Promise<void> {
  const { cfg, guards, log, now } = deps;
  const { messages, tier, round } = input;
  const backup = round === 1 ? cfg.nebiusKey : null;
  const t0 = now();
  let emitted = 0;
  const out: Emit = e => {
    emitted++;
    emit(e);
  };
  const firstTokenMs = deps.firstTokenMs ?? FIRST_TOKEN_MS;
  const done = (model: string, spent: number) =>
    ({ type: 'done' as const, ms: now() - t0, ...(deps.exposeCost ? { model, costUsd: usd(spent) } : {}) });
  const tryClaude = !!cfg.anthropicKey && (deps.health.claudeDownUntil <= now() || !backup);

  if (tryClaude && cfg.anthropicKey) {
    const meter: Meter = { usd: 0 };
    const ctl = linkSignals(work);
    let firstAt = 0;
    let timedOut = false;
    const timer = backup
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
        messages,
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
      guards.addSpend(meter.usd, deps.ip);
      if (r.stopReason === 'refusal') {
        log(`brain claude refusal round=${round} first=${firstAt ? firstAt - t0 : -1}ms total=${now() - t0}ms`);
        if (emitted > 0 || !backup) {
          out({ type: 'error', message: 'Request declined.' });
          return;
        }
      } else {
        log(`brain claude ok tier=${tier} effort=${TIERS[tier].effort} round=${round} messages=${messages.length} first=${firstAt - t0}ms total=${now() - t0}ms stop=${r.stopReason} usd=${meter.usd.toFixed(4)}`);
        out({ type: 'turn', content: r.content, stop: r.stopReason });
        out(done(r.model, meter.usd));
        return;
      }
    } catch (err) {
      guards.addSpend(meter.usd, deps.ip);
      if (signal.aborted) return;
      if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
        deps.health.claudeDownUntil = now() + CLAUDE_AUTH_BACKOFF_MS;
      }
      log(timedOut ? `brain claude no first token in ${firstTokenMs}ms` : work.aborted ? `brain claude over deadline after ${now() - t0}ms` : `brain claude failed ${statusOf(err)} after ${now() - t0}ms`);
      if (emitted > 0 || !backup) {
        out({ type: 'error', message: 'Brain unavailable.' });
        return;
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  if (!backup || work.aborted) {
    out({ type: 'error', message: 'Brain unavailable.' });
    return;
  }
  const meter: Meter = { usd: 0 };
  try {
    const r = await runNebius({
      apiKey: backup,
      base: cfg.nebiusBase,
      model: cfg.nebiusModel,
      fetch: deps.fetch,
      userContent: flatten(messages),
      emit: out,
      signal: work,
      meter,
      log,
    });
    guards.addSpend(meter.usd, deps.ip);
    log(`brain nebius ok total=${now() - t0}ms`);
    out(done(r.model, meter.usd));
  } catch (err) {
    guards.addSpend(meter.usd, deps.ip);
    if (signal.aborted) return;
    log(`brain nebius failed ${statusOf(err)} after ${now() - t0}ms`);
    out({ type: 'error', message: 'Brain unavailable.' });
  }
}

const usd = (v: number) => Math.round(v * 1e6) / 1e6;
