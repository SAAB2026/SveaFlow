import type { Item, Project } from '../core/types';
import { bounds } from '../core/geometry';
import { allStatuses, type Reason } from './status';
import { clearanceZone, defaultClearance } from './checks';

// Smallest nudge (move, then turn) that clears an item without making anything else worse.

export interface Fix { patch: Partial<Item>; description: string }

const STEP = 0.1;
const MAX = 2;
const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** Plan directions: x grows to the right, y grows downwards on the plan. */
const DIRS = [
  { x: -1, y: 0, word: 'left' }, { x: 1, y: 0, word: 'right' }, { x: 0, y: -1, word: 'up' }, { x: 0, y: 1, word: 'down' },
  { x: -1, y: -1, word: 'up-left' }, { x: 1, y: -1, word: 'up-right' }, { x: -1, y: 1, word: 'down-left' }, { x: 1, y: 1, word: 'down-right' },
];

const fmt = (m: number) => `${(Math.round(m * 10) / 10).toFixed(1)} m`;

export function suggestFix(project: Project, itemId: string): Fix | null {
  const item = project.items.find(i => i.id === itemId);
  if (!item || item.locked) return null;

  // Only items within reach of every candidate can change status; checking just those keeps the search fast.
  const c = defaultClearance(item, project.library);
  const reach = MAX * Math.SQRT2 + Math.hypot(item.size.w, item.size.d) / 2 + Math.max(c.front, c.back, c.left, c.right) + 0.05;
  const R = { x0: item.position.x - reach, y0: item.position.y - reach, x1: item.position.x + reach, y1: item.position.y + reach };
  const near = project.items.filter(o => {
    if (o.id === itemId) return true;
    const b = bounds(clearanceZone(o, project.library));
    return b.x0 < R.x1 && R.x0 < b.x1 && b.y0 < R.y1 && R.y0 < b.y1;
  });
  const local: Project = { ...project, items: near };
  const before = allStatuses(local);
  if ((before.get(itemId)?.status ?? 'ok') === 'ok') return null;
  const had = new Map<string, Set<Reason>>([...before].map(([id, s]) => [id, new Set(s.reasons)]));

  const works = (patch: Partial<Item>) => {
    const moved = { ...item, ...patch };
    const after = allStatuses({ ...local, items: near.map(o => (o.id === itemId ? moved : o)) });
    for (const [id, s] of after) {
      if (id === itemId) { if (s.status !== 'ok') return false; continue; }
      const prev = had.get(id);
      if (s.reasons.some(r => !prev?.has(r))) return false;
    }
    return true;
  };

  // Offsets ordered by distance so the first hit is the smallest nudge.
  const offsets: { dx: number; dy: number; dist: number; word: string; k: number }[] = [];
  const n = Math.round(MAX / STEP);
  for (let k = 1; k <= n; k++) {
    for (const d of DIRS) offsets.push({ dx: d.x * k * STEP, dy: d.y * k * STEP, dist: Math.hypot(d.x, d.y) * k * STEP, word: d.word, k });
  }
  offsets.sort((a, b) => a.dist - b.dist);
  const at = (dx: number, dy: number) => ({ x: r3(item.position.x + dx), y: r3(item.position.y + dy) });

  for (const o of offsets) {
    const patch = { position: at(o.dx, o.dy) };
    if (works(patch)) return { patch, description: `Move ${fmt(o.k * STEP)} ${o.word}` };
  }

  for (const turn of [90, 270, 180]) {
    const rotation = (((item.rotation + turn) % 360) + 360) % 360;
    const word = `Rotate ${turn === 270 ? -90 : turn}°`;
    if (works({ rotation })) return { patch: { rotation }, description: word };
    for (const o of offsets) {
      const patch = { rotation, position: at(o.dx, o.dy) };
      if (works(patch)) return { patch, description: `${word}, move ${fmt(o.k * STEP)} ${o.word}` };
    }
  }
  return null;
}
