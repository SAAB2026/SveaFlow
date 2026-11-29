import type { Project } from '../../core/types';
import { useStore } from '../../core/store';
import { dist } from '../../core/geometry';
import { resolvedBuildings } from '../../core/site';
import type { PlanPoint, Turn } from '../contract';
import type { DeixisRefs, Ref } from './deixis';
import { floorPoint } from './pointer';

// What "this", "it" and "here" can point at right now: selection, hover, the last thing talked about,
// and the floor under the pointer. Also what happened between brain requests.

let last: Ref | null = null;

/** Remember the thing a request just named or changed, for "it" in the next one. */
export function remember(ref: Ref | null) { last = ref; }
export function lastRef(): Ref | null { return last; }

// What the model did not see between its requests: the user's own edits and the requests the app handled
// itself. The next brain request opens with these lines, so "do the same in the other building" and "why
// did you move it back" make sense; they are dropped once a request carrying them is kept.

const notes: string[] = [];
const MAX_NOTES = 10;
const one = (s: string, n: number) => s.trim().replace(/\s+/g, ' ').slice(0, n);
let acting = false;

/** The pilot is changing the layout itself: its edits are not the user's. */
export function setActing(on: boolean) { acting = on; }

function note(line: string) {
  if (notes[notes.length - 1] === line) return;
  notes.push(line);
  if (notes.length > MAX_NOTES) notes.shift();
}

/** A request handled without the brain, and what came of it. */
export function noteLocal(heard: string, outcome: string) {
  const h = one(heard, 90);
  if (h) note(`App ran "${h}" -> ${one(outcome, 110) || 'nothing'}`);
}

/** Lines since the last kept brain request, oldest first. */
export function pendingNotes(): string[] { return [...notes]; }
/** Forget the first `n` lines once a request that carried them is kept. */
export function dropNotes(n: number) { notes.splice(0, n); }

// The user's own edits, from the undo history: new steps, undo and redo. Drags merge into one step.
useStore.subscribe((s, p) => {
  if (acting || s.pastLabels === p.pastLabels || !s.pastLabels.length && !s.future.length) return;
  const label = s.future.length === p.future.length + 1 ? `undid ${s.futureLabels[0] ?? 'a change'}`
    : s.project === p.future[0] ? `redid ${s.pastLabels[s.pastLabels.length - 1] ?? 'a change'}`
    : s.pastLabels[s.pastLabels.length - 1];
  if (label) note(`User ${one(label, 80)}`);
});

/** A short account of the session so far, to open a fresh conversation with. */
export function recap(turns: Turn[], max = 1500): string {
  const lines = turns.map(t => {
    const did = t.steps.filter(s => s.status !== 'run').map(s => (s.status === 'failed' ? `${s.text} (failed)` : s.text));
    const said = one(t.text, 160);
    return t.role === 'user' ? `User: "${said}"` : `Pilot: ${[said, did.length ? `[${did.join('; ')}]` : ''].filter(Boolean).join(' ')}`;
  }).filter(l => !/^(User: ""|Pilot: )$/.test(l));
  const out: string[] = [];
  let size = 0;
  for (let k = lines.length - 1; k >= 0 && size + lines[k].length < max; k--) { out.unshift(lines[k]); size += lines[k].length + 1; }
  return out.length ? `Earlier this session (oldest first):\n${out.join('\n')}` : '';
}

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
