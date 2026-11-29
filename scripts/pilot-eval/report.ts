import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Results of one bench run: a JSON file with everything recorded and a short markdown table beside it.

export interface CaseResult {
  id: string;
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

function median(values: number[]): number | null {
  if (!values.length) return null;
  const v = [...values].sort((a, b) => a - b), m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

export function markdown(r: Report): string {
  const pass = r.results.filter(x => x.pass).length;
  const tags = [...new Set(r.results.flatMap(x => x.tags))].sort();
  const byTag = tags.map(t => {
    const of = r.results.filter(x => x.tags.includes(t));
    return `${t} ${of.filter(x => x.pass).length}/${of.length}`;
  }).join(' · ');
  const lines = [
    `# Pilot eval ${r.at} (${r.mode})`,
    '',
    `${r.baseUrl} · ${pass}/${r.results.length} passed · $${usd(r.spentUsd)} of $${r.capUsd.toFixed(2)} · ` +
      `median first ${s(median(r.results.flatMap(x => (x.firstMs === null ? [] : [x.firstMs]))))} s · median total ${s(median(r.results.map(x => x.totalMs)))} s` +
      (r.stopped ? ` · stopped: ${r.stopped}` : ''),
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
