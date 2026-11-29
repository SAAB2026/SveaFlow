import { parkingLayout } from '../../core/levels';
import type { Box } from './protocol';

export interface BuildingSpec { kind: string; w: number; d: number; h: number; levels: number; levelHeight: number }

/** What a new building keeps clear on every deck: a multi-deck garage's ramp and stair core, which its decks are built around. */
export function keepoutsFor(b: BuildingSpec): { name: string; box: Box }[] {
  if (b.kind !== 'parking' || !(b.levels >= 2) || ![b.w, b.d, b.h, b.levelHeight].every(Number.isFinite)) return [];
  const lay = parkingLayout({ width: b.w, depth: b.d, height: b.h, levels: b.levels, levelHeight: b.levelHeight });
  const out: { name: string; box: Box }[] = [];
  if (lay.ramp) out.push({ name: 'Ramp', box: lay.ramp });
  if (lay.stairs) out.push({ name: 'Stairs', box: lay.stairs });
  return out;
}
