import type { Project } from '../core/types';
import { PRESETS } from '../data/presets';
import { enterBuilding } from '../core/site';
import { roleOf, suggestSpots } from './ontology';

// Timing of suggestSpots on every building of every preset, with the calls the pilot makes most:
// one item, one item next to a station, a row of four, racks along a wall, and three machines beside a machine.
// ontology.test.ts runs it and holds the budget; set ONTOLOGY_TIMES=1 to print the table.

export interface SpotTiming { preset: string; building: string; call: string; ms: number; poses: number }

const machineNear = (p: Project) => p.items.find(i => roleOf(i, p.library) === 'machining')?.label ?? p.items[0]?.label;

export const BENCH_CALLS: [string, (p: Project) => ReturnType<typeof suggestSpots>][] = [
  ['one mill', p => suggestSpots(p, 'cnc-mill', 1)],
  ['jig near', p => suggestSpots(p, 'jig-small', 1, { near: p.items[0]?.label })],
  ['row of 4', p => suggestSpots(p, 'bench', 4, { pattern: 'row' })],
  ['3 racks', p => suggestSpots(p, 'rack', 3)],
  ['3 mills near', p => suggestSpots(p, 'cnc-mill', 3, { near: machineNear(p) })],
];

/** Runs every call once on every building of every preset (a fresh project each time, so nothing is cached between buildings). */
export function benchSpots(): SpotTiming[] {
  const out: SpotTiming[] = [];
  for (const preset of PRESETS) {
    const p0 = preset.build();
    for (const b of p0.buildings) {
      const p = enterBuilding(p0, b.id);
      for (const [call, fn] of BENCH_CALLS) {
        const t = performance.now();
        const s = fn(p);
        out.push({ preset: preset.id, building: b.name, call, ms: performance.now() - t, poses: s[0]?.poses.length ?? 0 });
      }
    }
  }
  return out;
}

/** Median, 90th percentile and worst of a run. */
export function summarise(t: SpotTiming[]) {
  const s = [...t].sort((a, b) => a.ms - b.ms);
  const at = (q: number) => s[Math.min(s.length - 1, Math.floor(s.length * q))];
  return { n: s.length, median: at(0.5).ms, p90: at(0.9).ms, worst: s[s.length - 1], slowest: s.slice(-8).reverse() };
}
