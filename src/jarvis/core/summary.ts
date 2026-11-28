import type { Project, ViewMode } from '../../core/types';
import { useStore } from '../../core/store';
import { activeBuilding, resolvedBuildings } from '../../core/site';
import { getAsset } from '../../catalog/catalog';
import { findConflicts, corridorWidth } from '../../analysis/checks';
import { allStatuses, type Status } from '../../analysis/status';
import { layoutScore } from '../../analysis/score';
import { bottleneck, taktMinutes } from '../../analysis/station';
import { siteInsights } from '../../analysis/insights';
import { useSimStore } from '../../sim/simStore';
import { useWeather, outdoorVerdict, nextChange, type Weather } from '../../env/weather';
import { useLens } from '../../render/look/lensStore';
import { naturalCompare } from './text';

// The layout as compact text for the brain: deterministic, ordered, and at most MAX characters.

export const MAX = 2500;

export interface SimInfo { on: boolean; playing: boolean; demand: number; extraShift: boolean; minute: number; done?: number; blocked?: number }

export interface SummaryInput {
  view: ViewMode;
  lens?: string;
  selection?: string[];
  sim?: SimInfo | null;
  weather?: Weather | null;
}

const STATUS_WORD: Record<Status, string> = { ok: 'Ready', tight: 'Tight', blocked: 'Blocked' };
const r1 = (v: number) => (Math.round(v * 10) / 10).toFixed(1).replace(/\.0$/, '');
const hhmm = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(Math.floor(m % 60)).padStart(2, '0')}`;
const cap = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, Math.max(0, n - 1)).trimEnd()}…`);

/** Join entries until the budget is spent, then say how many were left out. */
function fit(head: string, entries: string[], budget: number, sep = '; '): string {
  let out = head;
  for (let k = 0; k < entries.length; k++) {
    const more = `${sep}+${entries.length - k} more`;
    const piece = (k === 0 ? '' : sep) + entries[k];
    const room = budget - out.length - (k < entries.length - 1 ? more.length : 0);
    if (piece.length > room) return out + (k === 0 ? `+${entries.length} more` : more);
    out += piece;
  }
  return out;
}

/** "Tool cart 6 TC1-TC6": items grouped by name (without numbers or " · detail"), largest group first. */
function itemCounts(sorted: Project['items']): string[] {
  const groups = new Map<string, string[]>();
  for (const it of sorted) {
    const base = it.name.split('·')[0].replace(/\([^)]*\)/g, '').replace(/\s*\d+\s*$/, '').trim() || it.name;
    const g = groups.get(base) ?? [];
    g.push(it.label);
    groups.set(base, g);
  }
  return [...groups].sort((a, c) => c[1].length - a[1].length || naturalCompare(a[0], c[0])).map(([name, tags]) => {
    const t = tags.filter(Boolean);
    const range = t.length > 1 ? ` ${t[0]}-${t[t.length - 1]}` : t.length ? ` ${t[0]}` : '';
    return `${name} ${tags.length}${range}`;
  });
}

export function buildSummary(p: Project, input: SummaryInput): string {
  const conflicts = findConflicts(p);
  const statuses = allStatuses(p, conflicts);
  const label = (id: string) => { const it = p.items.find(i => i.id === id); return it ? it.label || it.name : id; };
  const atSite = input.view === 'site' || input.view === 'world';
  const b = activeBuilding(p);

  const head = [
    `View ${input.view}${input.lens && input.lens !== 'normal' ? `, lens ${input.lens}` : ''}.`,
    `Building ${b?.name ?? p.name}.`,
    `Hall ${r1(p.hall.width)}x${r1(p.hall.depth)}x${r1(p.hall.height)} m.`,
  ].join(' ');

  const lines: string[] = [head];
  const buildings = resolvedBuildings(p);
  if (buildings.length > 1 || atSite) {
    lines.push(cap(fit('Buildings: ', buildings.map(x => `${x.name} (${x.kind})`), 300), 300));
  }

  const sel = (input.selection ?? []).map(id => (id.startsWith('b:') ? buildings.find(x => x.id === id.slice(2))?.name : label(id))).filter(Boolean);
  lines.push(sel.length ? cap(`Selected: ${sel.join(', ')}.`, 160) : 'Selected: none.');

  const score = layoutScore(p, conflicts);
  const worst = score.parts.filter(x => x.points < x.max - 0.05).sort((a, c) => (a.points / a.max) - (c.points / c.max) || a.key.localeCompare(c.key)).slice(0, 2);
  lines.push(`Score ${score.score}/100.${worst.length ? ` Worst: ${worst.map(x => `${x.label} ${r1(x.points)}/${x.max} (${x.value})`).join(', ')}.` : ''}`);

  const bn = bottleneck(p);
  const counts = { ok: 0, tight: 0, blocked: 0 };
  for (const s of statuses.values()) counts[s.status]++;
  const takt = taktMinutes(p);
  lines.push([
    bn ? `Bottleneck ${label(bn.itemId)} ${Math.round(bn.utilisation * 100)}%.` : 'Bottleneck none.',
    takt ? `Takt ${Math.round(takt)} min.` : '',
    `Status ${counts.ok} Ready, ${counts.tight} Tight, ${counts.blocked} Blocked.`,
  ].filter(Boolean).join(' '));

  // Lower-priority sections, each capped so items keep most of the budget.
  const zones = [...p.zones].sort((a, c) => naturalCompare(a.name, c.name)).map(z => {
    const w = z.kind === 'corridor' ? corridorWidth(p, z) : null;
    return `${z.name} (${z.kind}${w ? `, min ${r1(w.min)} m${w.ok ? '' : ' too narrow'}` : ''})`;
  });
  const zoneLine = zones.length ? cap(fit('Zones: ', zones, 420), 420) : 'Zones: none.';

  const flows = [...p.flows].sort((a, c) => naturalCompare(a.name, c.name)).map(f => `${f.name} ${f.batchesPerDay}/day ${f.steps.map(s => label(s.itemId)).join('>')}`);
  const flowLine = flows.length ? cap(fit('Flows: ', flows, 360), 360) : 'Flows: none.';

  const tail: string[] = [zoneLine, flowLine];
  const sim = input.sim;
  if (sim && (sim.on || sim.demand > 1 || sim.extraShift)) {
    tail.push(`Sim ${sim.on ? (sim.playing ? 'playing' : 'paused') : 'off'}, ${sim.demand}x demand${sim.extraShift ? ', two shifts' : ''}${sim.on ? `, clock ${hhmm(sim.minute)}` : ''}${sim.done !== undefined ? `, ${sim.done} jobs done` : ''}${sim.blocked ? `, ${sim.blocked} blocked` : ''}.`);
  }
  const w = input.weather;
  if (w) {
    const v = outdoorVerdict(w.now);
    const nc = nextChange(w);
    tail.push(cap(`Outdoor ${STATUS_WORD[v.status === 'ready' ? 'ok' : v.status]}${v.reasons.length ? ` (${v.reasons.slice(0, 2).join('; ')})` : ''}, ${Math.round(w.now.tempC)}°C, wind ${Math.round(w.now.windMs)} m/s, gusts ${Math.round(w.now.gustMs)} m/s${nc ? `; ${nc.status} from ${nc.at}` : ''}.`, 220));
  } else tail.push('Outdoor unknown.');
  if (buildings.length) {
    const ins = siteInsights(p).slice(0, 2).map(x => `${x.headline}: ${x.detail}`);
    if (ins.length) tail.push(cap(`Insights: ${ins.join(' ')}`, 260));
  }

  const sorted = [...p.items].sort((a, c) => naturalCompare(a.label || a.name, c.label || c.name));
  const items = sorted.map(it => {
    const kind = getAsset(it.assetId, p.library)?.category ?? it.assetId;
    const st = STATUS_WORD[statuses.get(it.id)?.status ?? 'ok'];
    const rot = it.rotation ? ` r${Math.round(it.rotation)}` : '';
    return `${it.label || '-'} ${it.name}|${kind}|${r1(it.position.x)},${r1(it.position.y)}${rot}|${st}`;
  });
  const itemHead = `Items (${items.length}) tag name|kind|x,y|status:\n`;
  let fixed = lines.join('\n').length + tail.join('\n').length + 2;
  if (itemHead.length + items.join('\n').length > MAX - fixed - 1) {
    // The list will be cut: a count per kind of item keeps "how many tool carts" and "where is TC4" answerable.
    lines.push(cap(fit('Counts: ', itemCounts(sorted), 360), 360));
    fixed += lines[lines.length - 1].length + 1;
  }
  const itemBudget = Math.max(40, MAX - fixed - 1);
  lines.push(items.length ? fit(itemHead, items, itemBudget, '\n') : 'Items: none.');

  const out = [...lines, ...tail].join('\n');
  return out.length <= MAX ? out : cap(out, MAX);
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
    view: s.view, lens: useLens.getState().lens, selection: s.selection, sim: info, weather: useWeather.getState().weather,
  });
}
