import { Bot, Forklift, PersonStanding, Plane, TrainFront, Truck } from 'lucide-react';
import type { Mover } from '../../core/types';

export type Icon = typeof Truck;

export const MOVERS: { id: Mover; label: string; Icon: Icon; color: string }[] = [
  { id: 'truck', label: 'Truck', Icon: Truck, color: '#475569' },
  { id: 'forklift', label: 'Forklift', Icon: Forklift, color: '#f59e0b' },
  { id: 'agv', label: 'AGV', Icon: Bot, color: '#0b5fff' },
  { id: 'tugger', label: 'Tugger', Icon: TrainFront, color: '#7c3aed' },
  { id: 'person', label: 'People', Icon: PersonStanding, color: '#16a34a' },
  { id: 'aircraft', label: 'Aircraft', Icon: Plane, color: '#0f766e' },
];

export const moverMeta = (m: Mover) => MOVERS.find(x => x.id === m) ?? MOVERS[0];

export const SWATCHES = ['#0b5fff', '#16a34a', '#f59e0b', '#db2777', '#7c3aed', '#475569'];

export type Load = 'Light' | 'Medium' | 'Heavy';
export interface Preset { label: Load; n: number }

export const TRIP_PRESETS: Preset[] = [{ label: 'Light', n: 4 }, { label: 'Medium', n: 12 }, { label: 'Heavy', n: 30 }];
export const BATCH_PRESETS: Preset[] = [{ label: 'Light', n: 2 }, { label: 'Medium', n: 6 }, { label: 'Heavy', n: 14 }];

/** Load class of a per-day count, judged against the presets' midpoints. */
export function loadClass(n: number, presets: Preset[]): Load {
  const [l, m, h] = presets;
  if (n < (l.n + m.n) / 2) return 'Light';
  if (n < (m.n + h.n) / 2) return 'Medium';
  return 'Heavy';
}

export const move = <T,>(arr: T[], from: number, to: number): T[] => {
  if (from === to || to < 0 || to >= arr.length) return arr;
  const a = arr.slice();
  const [x] = a.splice(from, 1);
  a.splice(to, 0, x);
  return a;
};
