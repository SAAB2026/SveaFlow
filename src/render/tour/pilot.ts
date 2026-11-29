import { useStore } from '../../core/store';
import type { Item } from '../../core/types';
import { enterBuilding } from '../../core/site';
import { useJarvis } from '../../jarvis/contract';
import type { Act } from '../../jarvis/core/classify';

// The pilot's moment in the tour, scripted: the request goes through the local parser and the reflex
// runner only, so it never reaches the model and plays the same way every time. Both load with the tour's pilot
// chapter rather than with the app.

/** Requests tried in order; the first one the local parser turns into a placement plays. */
export const ASKS = [
  'Place four workbenches along the north wall',
  'Place four workbenches along the south wall',
  'Place four racks along the north wall',
  'Place three workbenches in a row',
  'Place two workbenches',
];

export interface PilotRun { ask: string; reply: string; label: string | null; items: Item[]; depth: number }

type PlaceAct = Extract<Act, { kind: 'layout' }>;

/** The first request the local parser reads as a placement, or null. */
export async function pickAsk(): Promise<{ ask: string; act: PlaceAct } | null> {
  const { classify } = await import('../../jarvis/core/classify');
  const s = useStore.getState();
  for (const ask of ASKS) {
    const d = classify(ask, s.project, { view: s.view, theme: s.theme, smart: false });
    if (d.route !== 'reflex' || d.acts.length !== 1) continue;
    const act = d.acts[0];
    if (act.kind === 'layout' && act.intent.kind === 'place') return { ask, act };
  }
  return null;
}

/** Place the items as one undo step, with the pilot's hand dropping each. Returns what was added. */
export async function runPilot(ask: string, act: PlaceAct): Promise<PilotRun> {
  const before = useStore.getState().project.items;
  const known = new Set(before.map(i => i.id));
  const { runAct } = await import('../../jarvis/core/act');
  const out = await runAct(act);
  const st = useStore.getState();
  const items = st.project.items.filter(i => !known.has(i.id));
  const label = items.length ? st.pastLabels[st.pastLabels.length - 1] ?? null : null;
  return { ask, reply: out.line, label, items, depth: st.past.length };
}

/**
 * Take the tour's placement back out of the model and the history, leaving no redo behind, and end in
 * the given building (the undo snapshot was taken inside the hall the pilot worked in).
 */
export function revertPilot(run: PilotRun | null, buildingId: string) {
  if (!run?.label || !run.items.length) return;
  const st = useStore.getState();
  if (st.past.length !== run.depth || st.pastLabels[st.pastLabels.length - 1] !== run.label) return;
  st.undo();
  const s = useStore.getState();
  useStore.setState({ future: s.future.slice(1), futureLabels: s.futureLabels.slice(1), selection: [] });
  const p = useStore.getState().project;
  if (p.activeBuildingId !== buildingId && p.buildings.some(b => b.id === buildingId)) useStore.setState({ project: enterBuilding(p, buildingId) });
}

export function quietPilot() {
  useJarvis.getState().set({ gesture: 'idle', target: null });
}
