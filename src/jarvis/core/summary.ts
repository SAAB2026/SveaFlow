import type { Project, ViewMode } from '../../core/types';
import { useStore } from '../../core/store';
import { activeBuilding, resolvedBuildings } from '../../core/site';
import { findConflicts } from '../../analysis/checks';
import { allStatuses, type Status } from '../../analysis/status';
import { layoutScore } from '../../analysis/score';
import { bottleneck, stationLoad, taktMinutes, SHIFT_MIN } from '../../analysis/station';
import { siteInsights } from '../../analysis/insights';
import { useSimStore } from '../../sim/simStore';
import { useWeather, outdoorVerdict, nextChange, type Weather } from '../../env/weather';
import { useLens } from '../../render/look/lensStore';
import { describe, catalogueEntries, isMoverAsset, rulesDigest } from '../ontology';
import { recentTurns } from './context';
import { spokenName } from './text';

// The layout as compact text for the brain: deterministic, ordered, and at most MAX characters.

export const MAX = 5200;

export interface SimInfo { on: boolean; playing: boolean; demand: number; extraShift: boolean; minute: number; done?: number; blocked?: number }

export interface SummaryInput {
  view: ViewMode;
  lens?: string;
  selection?: string[];
  sim?: SimInfo | null;
  weather?: Weather | null;
  /** The last turns, oldest first: what was asked and what happened. */
  recent?: string[];
}

const STATUS_WORD: Record<Status, string> = { ok: 'Ready', tight: 'Tight', blocked: 'Blocked' };
const r1 = (v: number) => (Math.round(v * 10) / 10).toFixed(1).replace(/\.0$/, '');
const hhmm = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(Math.floor(m % 60)).padStart(2, '0')}`;
const cap = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, Math.max(0, n - 1)).trimEnd()}…`);

/** The bottleneck with its cause: the heaviest step, its cycle against takt, and the load against the shift. */
function bottleneckLine(p: Project, id: string, util: number, takt: number): string {
  const it = p.items.find(i => i.id === id);
  const who = it ? [it.label, spokenName(it.name).toLowerCase()].filter(Boolean).join(' ') : id;
  const load = stationLoad(p, id);
  const op = load ? [...load.ops].sort((a, c) => c.minutesPerDay - a.minutesPerDay)[0] : undefined;
  if (!load || !op) return `Bottleneck ${who} ${Math.round(util * 100)}%.`;
  const over = takt && op.minutes > takt ? ', over takt' : '';
  return `Bottleneck ${who} ${Math.round(util * 100)}%: ${op.op || 'its step'} ${r1(op.minutes)} min x ${op.batchesPerDay}/day (${op.flowName})${over}; ${Math.round(load.minutesPerDay)} of ${load.operators * SHIFT_MIN} min.`;
}

export function buildSummary(p: Project, input: SummaryInput): string {
  const conflicts = findConflicts(p);
  const statuses = allStatuses(p, conflicts);
  const label = (id: string) => { const it = p.items.find(i => i.id === id); return it ? it.label || it.name : id; };
  const atSite = input.view === 'site' || input.view === 'world';
  const b = activeBuilding(p);
  const lines: string[] = [`View ${input.view}${input.lens && input.lens !== 'normal' ? `, lens ${input.lens}` : ''}. Open building ${b?.name ?? p.name}.`];
  const buildings = resolvedBuildings(p);

  const sel = (input.selection ?? []).map(id => (id.startsWith('b:') ? buildings.find(x => x.id === id.slice(2))?.name : label(id))).filter(Boolean);
  lines.push(sel.length ? cap(`Selected: ${sel.join(', ')}.`, 160) : 'Selected: none.');

  const score = layoutScore(p, conflicts);
  const worst = score.parts.filter(x => x.points < x.max - 0.05).sort((a, c) => (a.points / a.max) - (c.points / c.max) || a.key.localeCompare(c.key)).slice(0, 2);
  lines.push(`Score ${score.score}/100.${worst.length ? ` Worst: ${worst.map(x => `${x.label} ${r1(x.points)}/${x.max} (${x.value})`).join(', ')}.` : ''}`);

  const bn = bottleneck(p);
  const counts = { ok: 0, tight: 0, blocked: 0 };
  for (const st of statuses.values()) counts[st.status]++;
  const takt = taktMinutes(p);
  lines.push([
    bn ? bottleneckLine(p, bn.itemId, bn.utilisation, takt) : 'Bottleneck none.',
    takt ? `Takt ${Math.round(takt)} min.` : '',
    `Status ${counts.ok} Ready, ${counts.tight} Tight, ${counts.blocked} Blocked.`,
  ].filter(Boolean).join(' '));

  const sim = input.sim;
  if (sim && (sim.on || sim.demand > 1 || sim.extraShift)) {
    lines.push(`Sim ${sim.on ? (sim.playing ? 'playing' : 'paused') : 'off'}, ${sim.demand}x demand${sim.extraShift ? ', two shifts' : ''}${sim.on ? `, clock ${hhmm(sim.minute)}` : ''}${sim.done !== undefined ? `, ${sim.done} jobs done` : ''}${sim.blocked ? `, ${sim.blocked} blocked` : ''}.`);
  }
  const w = input.weather;
  if (w) {
    const v = outdoorVerdict(w.now);
    const nc = nextChange(w);
    lines.push(cap(`Outdoor ${STATUS_WORD[v.status === 'ready' ? 'ok' : v.status]}${v.reasons.length ? ` (${v.reasons.slice(0, 2).join('; ')})` : ''}, ${Math.round(w.now.tempC)}°C, wind ${Math.round(w.now.windMs)} m/s, gusts ${Math.round(w.now.gustMs)} m/s${nc ? `; ${nc.status} from ${nc.at}` : ''}.`, 220));
  }
  if (buildings.length) {
    const ins = siteInsights(p).slice(0, 1).map(x => `${x.headline}: ${x.detail}`);
    if (ins.length) lines.push(cap(`Insight: ${ins.join(' ')}`, 160));
  }
  if (input.recent?.length) lines.push(cap(`Recent: ${input.recent.join(' | ')}`, 360));

  const head = lines.join('\n');
  const analysis = { statuses, bottleneckId: bn?.itemId ?? null };
  const room = Math.max(1200, MAX - head.length - 2);
  const sitePart = buildings.length > 1 || atSite ? describe(p, { scope: 'site', budget: atSite ? Math.round(room * 0.4) : 700 }) : '';
  const building = describe(p, { scope: 'building', budget: room - sitePart.length - 1, analysis });
  const body = [sitePart, building].filter(Boolean).join('\n');
  // The layout goes first and the per-turn lines (view, selection, recent turns) after the marker, so the
  // server can cache the layout across requests that leave it unchanged.
  return `${cap(body, Math.max(0, MAX - head.length - LIVE.length - 2))}\n${LIVE}\n${head}`;
}

/** Splits the stable layout from the per-turn lines of a summary; the server caches what comes before it. */
export const LIVE = '@@live';

/** Stable per-session reference sent ahead of the summary and cached: what can be placed and where it belongs. */
export function buildContext(p: Project): string {
  const seen = new Set<string>();
  const assets = [...p.library, ...catalogueEntries()].filter(a => {
    if (seen.has(a.id) || a.category === 'generic' || a.id === 'person' || isMoverAsset(a.id)) return false;
    seen.add(a.id);
    return true;
  });
  const cat = assets.map(a => `${a.name} ${r1(a.size.w)}x${r1(a.size.d)}`).join('; ');
  return `Catalogue (name WxD m): ${cat}.\nWhere things belong, by role:\n${rulesDigest()}`;
}

let ctxCache: { lib: unknown; text: string } | null = null;
/** buildContext for the live project, rebuilt only when the imported library changes. */
export function context(): string {
  const p = useStore.getState().project;
  if (!ctxCache || ctxCache.lib !== p.library) ctxCache = { lib: p.library, text: buildContext(p) };
  return ctxCache.text;
}

/** The live layout summary sent with each brain request. */
export function summary(): string {
  const s = useStore.getState();
  const sim = useSimStore.getState();
  const info: SimInfo = {
    on: sim.on, playing: sim.playing, demand: sim.scenario.demandFactor, extraShift: sim.scenario.extraShift, minute: sim.t,
    done: sim.on && sim.result ? sim.result.factory.done : undefined,
    blocked: sim.on && sim.result ? sim.result.factory.blocked : undefined,
  };
  return buildSummary(s.project, {
    view: s.view, lens: useLens.getState().lens, selection: s.selection, sim: info, weather: useWeather.getState().weather, recent: recentTurns(),
  });
}
