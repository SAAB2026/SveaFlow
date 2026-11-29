import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Results of one bench run: a JSON file with everything recorded and a short markdown table beside it.

export interface CaseResult {
  id: string;
  /** When the request was sent (ISO), to line results up with code that changed during a run. */
  at: string;
  tags: string[];
  conv: string | null;
  text: string;
  pass: boolean;
  /** Why the check failed (or the request timed out); null on a pass. */
  why: string | null;
  /** reflex = local parser, brain = model, none = not understood. */
  route: string | null;
  /** Send to the first brain event (or the first step or reply when the request stayed local). */
  firstMs: number | null;
  /** Send to the last step, reply or stream event. */
  totalMs: number;
  rounds: number;
  calls: number;
  tools: string[];
  failedSteps: number;
  costUsd: number;
  reply: string;
  error: string | null;
  timedOut: boolean;
  pageErrors: string[];
  /** The pilot's steps for this request as shown to the user (failed ones marked). */
  steps: string[];
  /** Every brain call in order: tool results sent back, then the events streamed, with times from the send. */
  trace: string[];
}

export interface Report {
  at: string;
  mode: 'stub' | 'live';
  baseUrl: string;
  capUsd: number;
  spentUsd: number;
  /** Why the run ended early, if it did. */
  stopped: string | null;
  selected: string[];
  results: CaseResult[];
}

const s = (ms: number | null) => (ms === null ? '-' : (ms / 1000).toFixed(2));
const usd = (v: number) => v.toFixed(4);
const cell = (t: string, n = 70) => {
  const one = t.replace(/\s+/g, ' ').replace(/\|/g, '/').trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
};

/** The q-quantile (0..1) by linear interpolation; null for no values. */
function quantile(values: number[], q: number): number | null {
  if (!values.length) return null;
  const v = [...values].sort((a, b) => a - b), at = (v.length - 1) * q, lo = Math.floor(at);
  return v[lo] + (v[Math.min(lo + 1, v.length - 1)] - v[lo]) * (at - lo);
}

export function markdown(r: Report): string {
  const pass = r.results.filter(x => x.pass).length;
  const ran = r.results.filter(x => x.calls || x.route);
  const first = ran.flatMap(x => (x.firstMs === null ? [] : [x.firstMs])), total = ran.map(x => x.totalMs);
  const brain = ran.filter(x => x.calls);
  const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0);
  const tags = [...new Set(r.results.flatMap(x => x.tags))].sort();
  const byTag = tags.map(t => {
    const of = r.results.filter(x => x.tags.includes(t));
    return `${t} ${of.filter(x => x.pass).length}/${of.length}`;
  }).join(' · ');
  const lines = [
    `# Pilot eval ${r.at} (${r.mode})`,
    '',
    `${r.baseUrl} · ${pass}/${r.results.length} passed · $${usd(r.spentUsd)} of $${r.capUsd.toFixed(2)}` +
      (r.stopped ? ` · stopped: ${r.stopped}` : ''),
    '',
    `First event median ${s(quantile(first, 0.5))} s, p90 ${s(quantile(first, 0.9))} s · total median ${s(quantile(total, 0.5))} s, p90 ${s(quantile(total, 0.9))} s · ` +
      `${brain.length} of ${ran.length} went to the brain: rounds mean ${mean(brain.map(x => x.rounds)).toFixed(1)}, ` +
      `cost per case mean $${usd(mean(brain.map(x => x.costUsd)))}, max $${usd(Math.max(0, ...brain.map(x => x.costUsd)))}`,
    '',
    byTag,
    '',
    '| Case | Result | Route | First s | Total s | Rounds | Tools | Cost $ | Reply / why |',
    '| --- | --- | --- | ---: | ---: | ---: | --- | ---: | --- |',
    ...r.results.map(x => `| ${x.id} | ${x.pass ? 'pass' : 'FAIL'} | ${x.route ?? '-'} | ${s(x.firstMs)} | ${s(x.totalMs)} | ${x.rounds} | ${cell(x.tools.join(' ') || '-', 40)} | ${usd(x.costUsd)} | ` +
      `${x.why ? `**${cell(x.why, 60)}** · ` : ''}${cell(x.reply || x.error || '-')} |`),
  ];
  return `${lines.join('\n')}\n`;
}

/** Writes `<dir>/<stamp>.json` and `<dir>/<stamp>.md`; returns both paths. */
export function writeReport(dir: string, r: Report): { json: string; md: string } {
  mkdirSync(dir, { recursive: true });
  const stamp = r.at.replace(/[:.]/g, '-').slice(0, 19);
  const json = join(dir, `${stamp}.json`), md = join(dir, `${stamp}.md`);
  writeFileSync(json, `${JSON.stringify(r, null, 2)}\n`);
  writeFileSync(md, markdown(r));
  return { json, md };
}
