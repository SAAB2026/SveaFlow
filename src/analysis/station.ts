import type { Id, Project } from '../core/types';

export const SHIFT_MIN = 450;

export interface StationOp { flowId: Id; flowName: string; op: string; minutes: number; batchesPerDay: number; minutesPerDay: number }
export interface StationLoad {
  itemId: Id;
  ops: StationOp[];
  minutesPerDay: number;
  operators: number;
  /** Derived from the entered step times: minutes per day / (operators x shift minutes). */
  utilisation: number;
}

/** Work performed at one item, or null if no flow step uses it. */
export function stationLoad(project: Project, itemId: Id): StationLoad | null {
  const item = project.items.find(i => i.id === itemId);
  const ops: StationOp[] = [];
  for (const f of project.flows) {
    for (const s of f.steps) {
      if (s.itemId !== itemId) continue;
      ops.push({ flowId: f.id, flowName: f.name, op: s.op, minutes: s.minutes, batchesPerDay: f.batchesPerDay, minutesPerDay: s.minutes * f.batchesPerDay });
    }
  }
  if (!ops.length) return null;
  const minutesPerDay = ops.reduce((a, o) => a + o.minutesPerDay, 0);
  const operators = Math.max(1, item?.props.operators ?? 1);
  return { itemId, ops, minutesPerDay, operators, utilisation: minutesPerDay / (operators * SHIFT_MIN) };
}

export function bottleneck(project: Project): { itemId: Id; utilisation: number } | null {
  let best: { itemId: Id; utilisation: number } | null = null;
  const seen = new Set<Id>();
  for (const f of project.flows) for (const s of f.steps) {
    if (seen.has(s.itemId)) continue;
    seen.add(s.itemId);
    const l = stationLoad(project, s.itemId);
    if (l && (!best || l.utilisation > best.utilisation)) best = { itemId: s.itemId, utilisation: l.utilisation };
  }
  return best;
}

/** Shift minutes divided by the busiest flow's batches per day. */
export function taktMinutes(project: Project): number {
  const max = Math.max(0, ...project.flows.map(f => f.batchesPerDay));
  return max > 0 ? SHIFT_MIN / max : 0;
}
