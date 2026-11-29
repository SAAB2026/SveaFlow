import type { Project } from '../core/types';
import { dist } from '../core/geometry';
import { corridorWidth, findConflicts, type Conflict } from './checks';
import { layoutMetrics } from './metrics';
import { portPoint, routeFlowsMemo } from './route';

// Layout score: a 0-100 summary of the current model. Every point comes from a check the
// planner can see elsewhere (corridor width, conflicts, routes, floor area, access zones).

export type ScoreKey = 'flow' | 'conflicts' | 'corridor' | 'space' | 'access';

export interface ScorePart {
  key: ScoreKey;
  label: string;
  value: string;
  points: number;
  max: number;
  /** Underlying quantity: route m/day, conflict count, narrowest corridor m, free share, clear items. */
  raw: number;
  /** Flow only: true when some leg has no route. Corridor only: true when below the required width. */
  flag?: boolean;
}

/** `empty`: nothing is placed yet, so there is no layout to judge (show that, not the parts' default marks). */
export interface LayoutScore { score: number; parts: ScorePart[]; empty: boolean }

const MAX: Record<ScoreKey, number> = { flow: 25, conflicts: 30, corridor: 25, space: 10, access: 10 };
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const r1 = (v: number) => Math.round(v * 10) / 10;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function flowPart(p: Project): ScorePart {
  const routes = routeFlowsMemo(p);
  const byId = new Map(p.items.map(i => [i.id, i]));
  let weight = 0, earned = 0, perDay = 0, blocked = 0;
  for (const r of routes) {
    const flow = p.flows.find(f => f.id === r.flowId);
    if (!flow || !r.legs.length) continue;
    let straight = 0;
    for (const leg of r.legs) {
      const a = byId.get(leg.from), b = byId.get(leg.to);
      if (a && b) straight += dist(portPoint(a), portPoint(b));
    }
    const w = straight * Math.max(0, flow.batchesPerDay);
    perDay += r.perDay;
    blocked += r.blockedCount;
    if (w <= 0) continue;
    weight += w;
    if (r.blockedCount > 0) continue; // a broken route earns nothing
    const ratio = r.total / straight;
    earned += w * clamp01((2.5 - ratio) / 1.5);
  }
  const share = weight > 0 ? earned / weight : 1;
  const value = !routes.length ? 'None'
    : blocked ? `${plural(blocked, 'leg')} blocked`
    : `${Math.round(perDay)} m/day`;
  return { key: 'flow', label: 'Flow', value, points: MAX.flow * share, max: MAX.flow, raw: perDay, flag: blocked > 0 };
}

function conflictPart(conflicts: Conflict[]): ScorePart {
  const errors = conflicts.filter(c => c.severity === 'error').length;
  const warns = conflicts.length - errors;
  const pts = Math.max(0, MAX.conflicts - 10 * errors - 3 * warns);
  const value = !conflicts.length ? 'None'
    : [errors && plural(errors, 'error'), warns && plural(warns, 'warning')].filter(Boolean).join(' · ');
  return { key: 'conflicts', label: 'Conflicts', value, points: pts, max: MAX.conflicts, raw: conflicts.length };
}

function corridorPart(p: Project): ScorePart {
  let worst: { min: number; required: number; ratio: number } | null = null;
  for (const z of p.zones) {
    if (z.kind !== 'corridor') continue;
    const w = corridorWidth(p, z);
    const ratio = w.ok ? 1 : w.required > 0 ? clamp01(w.min / w.required) : 1;
    if (!worst || ratio < worst.ratio || (ratio === worst.ratio && w.min < worst.min)) worst = { min: w.min, required: w.required, ratio };
  }
  if (!worst) return { key: 'corridor', label: 'Corridor', value: 'None', points: MAX.corridor, max: MAX.corridor, raw: 0 };
  const ok = worst.ratio >= 1;
  const value = ok ? `${worst.min.toFixed(2)} m` : `${worst.min.toFixed(2)} of ${worst.required.toFixed(2)} m`;
  return { key: 'corridor', label: 'Corridor', value, points: MAX.corridor * worst.ratio, max: MAX.corridor, raw: worst.min, flag: !ok };
}

function spacePart(p: Project, conflicts: Conflict[]): ScorePart {
  const m = layoutMetrics(p, conflicts);
  const free = m.hallArea > 0 ? m.freeArea / m.hallArea : 0;
  return { key: 'space', label: 'Free space', value: `${Math.round(free * 100)}%`, points: MAX.space * clamp01(free / 0.5), max: MAX.space, raw: free };
}

function accessPart(p: Project, conflicts: Conflict[]): ScorePart {
  // A clearance conflict lists the item whose access zone is obstructed first.
  const obstructed = new Set(conflicts.filter(c => c.kind === 'clearance').map(c => c.ids[0]));
  const total = p.items.length;
  const clear = p.items.filter(i => !obstructed.has(i.id)).length;
  const share = total ? clear / total : 1;
  return { key: 'access', label: 'Access', value: total ? `${clear} of ${total} clear` : 'None', points: MAX.access * share, max: MAX.access, raw: clear };
}

/** Deterministic 0-100 score of the current layout. Pass conflicts when they are already computed. */
export function layoutScore(project: Project, conflicts: Conflict[] = findConflicts(project)): LayoutScore {
  const parts = [flowPart(project), conflictPart(conflicts), corridorPart(project), spacePart(project, conflicts), accessPart(project, conflicts)];
  const total = parts.reduce((s, x) => s + x.points, 0);
  return {
    score: Math.max(0, Math.min(100, Math.round(total))),
    parts: parts.map(x => ({ ...x, points: r1(x.points) })),
    empty: project.items.length === 0,
  };
}

const signed = (v: number, digits = 0) => `${v > 0 ? '+' : '−'}${Math.abs(v).toFixed(digits)}`;

/** A few words naming the part that moved most between two scores, or null when no single part stands out. */
export function scoreReason(prev: LayoutScore, next: LayoutScore): string | null {
  const deltas = next.parts.map(n => {
    const o = prev.parts.find(x => x.key === n.key);
    return { n, o, d: o ? n.points - o.points : 0 };
  }).filter(x => x.o && Math.abs(x.d) >= 0.5).sort((a, b) => Math.abs(b.d) - Math.abs(a.d));
  if (!deltas.length) return null;
  const [top, second] = deltas;
  if (second && Math.abs(second.d) >= Math.abs(top.d) - 0.5) return null;
  const { n, o, d } = top;
  if (!o) return null;
  switch (n.key) {
    case 'flow': {
      if (n.flag && !o.flag) return 'Route blocked';
      if (!n.flag && o.flag) return 'Route restored';
      const dm = n.raw - o.raw;
      return Math.abs(dm) >= 0.5 ? `Flow ${signed(dm)} m` : null;
    }
    case 'conflicts': {
      const dc = n.raw - o.raw;
      if (d > 0) return dc < -1 ? `${-dc} conflicts fixed` : 'Conflict fixed';
      return dc > 1 ? `${dc} new conflicts` : 'New conflict';
    }
    case 'corridor':
      if (n.flag && !o.flag) return 'Corridor blocked';
      if (!n.flag && o.flag) return 'Corridor clear';
      return `Corridor ${signed(n.raw - o.raw, 1)} m`;
    case 'space': {
      const dp = Math.round((n.raw - o.raw) * 100);
      return dp ? `Free space ${signed(dp)}%` : null;
    }
    case 'access':
      return d > 0 ? 'Access cleared' : 'Access blocked';
  }
}
