import type { Project } from '../core/types';
import { footprint, polygonArea } from '../core/geometry';
import { corridorWidth, findConflicts, type Conflict } from './checks';

export interface LayoutMetrics {
  hallArea: number;       // m², hall width × depth
  footprintArea: number;  // m², floor taken by equipment standing on the floor
  freeArea: number;       // m²
  utilisation: number;    // 0..1, footprint share of the hall
  conflicts: number;
  errors: number;
  corridorMin: number | null; // narrowest corridor free width in metres, null without corridors
  corridorOk: boolean;
  itemCount: number;
}

/** Items lifted at least this high stand on something else and take no extra floor. */
const ON_FLOOR = 0.05;

export function layoutMetrics(p: Project, conflicts: Conflict[] = findConflicts(p)): LayoutMetrics {
  const hallArea = p.hall.width * p.hall.depth;
  let footprintArea = 0;
  for (const it of p.items) if (it.elevation < ON_FLOOR) footprintArea += polygonArea(footprint(it));

  let corridorMin: number | null = null;
  let corridorOk = true;
  for (const z of p.zones) {
    if (z.kind !== 'corridor') continue;
    const w = corridorWidth(p, z);
    corridorMin = corridorMin === null ? w.min : Math.min(corridorMin, w.min);
    corridorOk = corridorOk && w.ok;
  }

  return {
    hallArea,
    footprintArea,
    freeArea: Math.max(0, hallArea - footprintArea),
    utilisation: hallArea > 0 ? footprintArea / hallArea : 0,
    conflicts: conflicts.length,
    errors: conflicts.filter(c => c.severity === 'error').length,
    corridorMin,
    corridorOk,
    itemCount: p.items.length,
  };
}
