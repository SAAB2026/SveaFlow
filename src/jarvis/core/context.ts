import type { Project } from '../../core/types';
import { useStore } from '../../core/store';
import { dist } from '../../core/geometry';
import { resolvedBuildings } from '../../core/site';
import type { PlanPoint } from '../contract';
import type { DeixisRefs, Ref } from './deixis';
import { floorPoint } from './pointer';

// What "this", "it" and "here" can point at right now: selection, hover, the last thing talked about,
// and the floor under the pointer.

let last: Ref | null = null;

/** Remember the thing a request just named or changed, for "it" in the next one. */
export function remember(ref: Ref | null) { last = ref; }
export function lastRef(): Ref | null { return last; }

// The last few turns, so "two more", "undo that" and "now the other side" make sense to the brain.
const turns: string[] = [];
const MAX_TURNS = 3;

/** Record a finished turn: what was asked and what came of it. */
export function noteTurn(heard: string, outcome: string) {
  const h = heard.trim().replace(/\s+/g, ' ').slice(0, 90);
  const o = outcome.trim().replace(/\s+/g, ' ').slice(0, 110);
  if (!h) return;
  turns.push(`"${h}" -> ${o || 'nothing'}`);
  while (turns.length > MAX_TURNS) turns.shift();
}
export function recentTurns(): string[] { return [...turns]; }

export function refOf(p: Project, id: string): Ref | null {
  if (id.startsWith('b:')) {
    const b = resolvedBuildings(p).find(x => x.id === id.slice(2));
    return b ? { kind: 'building', id: b.id, label: b.name } : null;
  }
  const it = p.items.find(i => i.id === id);
  if (it) return { kind: 'item', id: it.id, label: it.label || it.name, at: { ...it.position } };
  const z = p.zones.find(x => x.id === id);
  return z ? { kind: 'zone', id: z.id, label: z.name } : null;
}

function nearest(p: Project, pt: PlanPoint): Ref | null {
  let best: { r: Ref; d: number } | null = null;
  for (const it of p.items) {
    const d = dist(it.position, pt);
    if (d < 3 && (!best || d < best.d)) best = { r: { kind: 'item', id: it.id, label: it.label || it.name, at: { ...it.position } }, d };
  }
  return best?.r ?? null;
}

export function liveRefs(): DeixisRefs {
  const s = useStore.getState();
  const p = s.project;
  const inside = s.view === 'plan' || s.view === 'orbit' || s.view === 'walk';
  const selection = s.selection.map(id => refOf(p, id)).filter((r): r is Ref => !!r);
  const hover = s.hover ? refOf(p, s.hover) : null;
  const still = last && (last.kind !== 'item' || p.items.some(i => i.id === last!.id)) ? last : null;
  const point = inside ? floorPoint(p) : null;
  return { selection, hover, last: still, point, nearPoint: point ? nearest(p, point) : null };
}
