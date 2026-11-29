import { test, expect, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { select, type Case, type Setup, type Snap, type Verdict } from '../../scripts/pilot-eval/cases';
import { applySetup, begin, cancelRequest, pilotState, poll, recorder, recording, snapshot, type Poll, type Recording } from '../../scripts/pilot-eval/page';
import { stubBrain } from '../../scripts/pilot-eval/stub';
import { markdown, writeReport, type CaseResult, type Report } from '../../scripts/pilot-eval/report';

// Pilot bench: sends hard requests through the dev hook (window.__jarvisHeard), waits for the pilot to finish,
// checks the planner store and the reply, and records speed, rounds, tools and cost per case.
//
//   EVAL           stub (canned brain, nothing spent) or live (the server's real brain); unset skips the bench
//   E2E_URL        dev server to drive (default http://localhost:5173); start it first
//   EVAL_CAP_USD   stop once the brain's reported cost reaches this (default 1.80)
//   EVAL_TAGS      comma-separated tags to run (any match); EVAL_CASES comma-separated case ids
//   EVAL_CASE_MS   per-case time limit (default 120000 live, 30000 stubbed)
//   EVAL_OUT       report folder (default test-results/pilot-eval)
//
// A follow-up case pulls in the earlier cases of its conversation. Failed checks are results, not test failures.

const MODE = process.env.EVAL;
const LIVE = MODE === 'live';
const CAP = Number(process.env.EVAL_CAP_USD ?? '1.80');
const CASE_MS = Number(process.env.EVAL_CASE_MS ?? (LIVE ? 120_000 : 30_000));
const OUT = resolve(process.env.EVAL_OUT ?? 'test-results/pilot-eval');
/** The pilot counts as finished after this long idle with no stream open. */
const SETTLE_MS = 400;
/** A request that shows no sign of life this long after sending is over. */
const QUIET_MS = 3000;

const list = (v: string | undefined) => (v ?? '').split(',').map(x => x.trim()).filter(Boolean);
const round6 = (v: number) => Math.round(v * 1e6) / 1e6;

async function openApp(page: Page, setup: Setup) {
  const warnings: string[] = [];
  const onConsole = (m: { text: () => string }) => { if (m.text().startsWith('[Jarvis]')) warnings.push(m.text()); };
  page.on('console', onConsole);
  await page.goto('/');
  const hooks = () => {
    const w = window as unknown as { __jarvisHeard?: unknown; __jarvisReady?: boolean; __svea?: unknown };
    return { heard: typeof w.__jarvisHeard === 'function', ready: w.__jarvisReady === true, store: !!w.__svea };
  };
  try {
    await page.waitForFunction(() => {
      const w = window as unknown as { __jarvisHeard?: unknown; __jarvisReady?: boolean };
      return typeof w.__jarvisHeard === 'function' && w.__jarvisReady === true;
    }, null, { timeout: 20_000 }).catch(async () => {
      throw new Error(`pilot hooks missing on ${page.url()} (dev build needed): ${JSON.stringify(await page.evaluate(hooks))} ${warnings.join(' ')}`.trim());
    });
  } finally {
    page.off('console', onConsole);
  }
  await page.evaluate(applySetup, setup);
  await page.evaluate(() => (window as unknown as { __jarvis: { getState: () => { set: (p: object) => void } } }).__jarvis.getState().set({ voiceOut: false }));
  await page.waitForTimeout(1200);
}

/** Open the app for a conversation, retrying while the dev server serves a half-saved file; the last error or null. */
async function openWithRetry(page: Page, setup: Setup): Promise<string | null> {
  let error: string | null = null;
  for (let k = 0; k < 3; k++) {
    try { await openApp(page, setup); return null; } catch (e) { error = e instanceof Error ? e.message : String(e); }
    await page.waitForTimeout(3000);
  }
  return error;
}

/** The setup of the conversation's first case (a lone case carries its own). */
const setupOf = (c: Case, cases: Case[]): Setup => (c.conv ? cases.find(x => x.conv === c.conv)?.setup : c.setup) ?? {};

/** A case that could not run to the end. */
const unrun = (c: Case, why: string, costUsd = 0, pageErrors: string[] = []): CaseResult => ({
  id: c.id, at: new Date().toISOString(), tags: c.tags, conv: c.conv ?? null, text: c.text, pass: false, why, route: null, firstMs: null, totalMs: 0,
  rounds: 0, calls: 0, tools: [], failedSteps: 0, costUsd: round6(costUsd), reply: '', error: null, timedOut: false, pageErrors,
  steps: [], trace: [],
});

/** The brain calls of one request as readable lines, times in seconds from the send. */
function traceOf(rec: Recording): string[] {
  const t = (at: number) => `+${((at - rec.t0) / 1000).toFixed(2)}s`;
  return rec.calls.flatMap((k, n) => [
    `${t(k.at)} call ${n + 1}${k.round === null ? '' : ` round ${k.round}`}${k.status && k.status !== 200 ? ` HTTP ${k.status}` : ''}`,
    ...k.results.map(r => `  result ${r.ok ? 'ok' : 'ERROR'}: ${r.text}`),
    ...k.events.map(e => `  ${t(e.at)} ${e.type}${e.name ? ` ${e.name}` : ''}${e.cost !== undefined ? ` $${e.cost.toFixed(4)}` : ''}${e.text ? ` ${e.text}` : ''}`),
  ]);
}

test('pilot eval', async ({ page, baseURL }) => {
  test.skip(MODE !== 'stub' && MODE !== 'live', 'set EVAL=stub or EVAL=live to run the pilot bench');
  const chosen = select(list(process.env.EVAL_CASES), list(process.env.EVAL_TAGS));
  expect(chosen.length, 'cases selected').toBeGreaterThan(0);
  test.setTimeout(chosen.length * (CASE_MS + 30_000) + 60_000);

  if (LIVE) {
    const status = await (await page.request.get('/api/jarvis/status')).json() as { smart?: boolean };
    expect(status.smart, 'the server reports its brain ready (key loaded, budget left)').toBe(true);
  }
  let current: Case | null = null;
  const stub = LIVE ? null : await stubBrain(page, () => current);
  await page.addInitScript(recorder);
  // Hot reload stays out of a run: the dev server's socket is answered by a silent mock, so a saved source file
  // cannot reload the page mid-request. Each conversation still opens a fresh page with the current code.
  const host = new URL(baseURL ?? 'http://localhost').host;
  await page.routeWebSocket(url => url.host === host, () => { /* connected, never updated */ });
  const pageErrors: string[] = [];
  page.on('pageerror', e => pageErrors.push(`pageerror: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') pageErrors.push(`console: ${m.text()}`); });

  const results: CaseResult[] = [];
  const at = new Date().toISOString();
  let spent = 0, stopped: string | null = null, conv: string | null = null, base: Snap | null = null;
  /** A conversation that broke off: its remaining follow-ups have nothing to follow. */
  let broken: string | null = null;
  const report = (): Report => ({
    at, mode: LIVE ? 'live' : 'stub', baseUrl: baseURL ?? '', capUsd: CAP, spentUsd: round6(spent), stopped,
    selected: chosen.map(c => c.id), results,
  });

  try {
    for (const c of chosen) {
      if (spent >= CAP) { stopped = `cost cap $${CAP.toFixed(2)} reached`; break; }
      pageErrors.length = 0;
      if (c.conv && c.conv === broken) { results.push(unrun(c, 'skipped: the conversation broke off earlier')); continue; }
      if (!c.conv || c.conv !== conv || !base) {
        const error = await openWithRetry(page, setupOf(c, chosen));
        if (error) {
          results.push(unrun(c, `app did not start: ${error}`, 0, [...pageErrors]));
          broken = c.conv ?? null; conv = null; base = null;
          continue;
        }
        base = await page.evaluate(snapshot, false);
      }
      conv = c.conv ?? null;
      const before = await page.evaluate(snapshot, !!c.facts);

      current = c;
      stub?.reset();
      const sentAt = new Date().toISOString();
      await page.evaluate(begin);
      await page.evaluate(t => (window as unknown as { __jarvisHeard: (t: string, f: boolean) => void }).__jarvisHeard(t, true), c.text);

      let timedOut = false, capped = false, seenCost = 0, p: Poll;
      for (;;) {
        await page.waitForTimeout(100);
        p = await page.evaluate(poll);
        if (p.lost) break;
        seenCost = p.costUsd;
        if (!capped && spent + p.costUsd >= CAP) { capped = true; await page.evaluate(cancelRequest); }
        if (p.idle && p.open === 0 && p.sinceChange >= SETTLE_MS && (p.seen || p.elapsed >= QUIET_MS)) break;
        if (p.elapsed >= CASE_MS) { timedOut = true; await page.evaluate(cancelRequest); break; }
      }
      current = null;
      if (p.lost) {
        // The page reloaded under the request: count what it had spent and start the next case afresh.
        spent += seenCost;
        results.push(unrun(c, 'page reloaded during the request', seenCost, [...pageErrors]));
        broken = c.conv ?? null; conv = null; base = null;
        continue;
      }

      const rec = await page.evaluate(recording);
      const pilot = await page.evaluate(pilotState);
      const after = await page.evaluate(snapshot, !!c.facts);
      const events = rec.calls.flatMap(k => k.events);
      const cost = events.reduce((s, e) => s + (e.type === 'done' && e.cost ? e.cost : 0), 0);
      const tools = events.filter(e => e.type === 'tool' && e.name).map(e => e.name!);
      const firstEvent = events.length ? Math.min(...events.map(e => e.at)) : 0;
      const lastEnd = Math.max(rec.lastWork, ...rec.calls.map(k => k.end ?? 0));
      spent += cost;

      let verdict: Verdict;
      try {
        verdict = c.check({ base, before, after, run: { reply: pilot.reply, error: pilot.error, route: pilot.route, tools } });
      } catch (e) {
        verdict = `check threw: ${e instanceof Error ? e.message : String(e)}`;
      }
      const why = timedOut ? `timed out after ${Math.round(CASE_MS / 1000)} s${verdict === true ? '' : `; ${verdict}`}` : verdict === true ? null : verdict;
      results.push({
        id: c.id, at: sentAt, tags: c.tags, conv: c.conv ?? null, text: c.text, pass: why === null, why,
        route: pilot.route,
        firstMs: firstEvent ? Math.round(firstEvent - rec.t0) : rec.firstOut ? Math.round(rec.firstOut - rec.t0) : null,
        totalMs: Math.round(Math.max(0, lastEnd - rec.t0)),
        rounds: rec.maxRound || rec.calls.length,
        calls: rec.calls.length,
        tools, failedSteps: pilot.failedSteps, costUsd: round6(cost),
        reply: pilot.reply, error: pilot.error, timedOut, pageErrors: [...pageErrors],
        steps: pilot.steps, trace: traceOf(rec),
      });
      if (capped) { stopped = `cost cap $${CAP.toFixed(2)} reached during ${c.id}`; break; }
      // Past a server refusal the pilot runs local commands only, so later results would not measure the brain.
      if (rec.calls.some(k => k.status === 429)) { stopped = `server refused a brain call (HTTP 429, budget or rate limit) during ${c.id}`; break; }
    }
  } finally {
    const r = report();
    const paths = writeReport(OUT, r);
    console.log(`\n${markdown(r)}\nreport: ${paths.json}\n        ${paths.md}`);
  }
  expect(results.length, 'cases run').toBeGreaterThan(0);
});
