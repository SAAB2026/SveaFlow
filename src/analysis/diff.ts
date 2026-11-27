import type { DocCore, Item } from '../core/types';

export interface DocDiff {
  moved: { id: string; label: string; dist: number; drot: number }[];
  added: Item[];
  removed: Item[];
  resized: { id: string; label: string }[];
}

const EPS = 0.005;

/** Changes needed to go from document a to document b. */
export function diffDocs(a: DocCore, b: DocCore): DocDiff {
  const am = new Map(a.items.map(i => [i.id, i]));
  const bm = new Map(b.items.map(i => [i.id, i]));
  const moved: DocDiff['moved'] = [];
  const resized: DocDiff['resized'] = [];
  for (const [id, x] of am) {
    const y = bm.get(id);
    if (!y) continue;
    const dist = Math.hypot(y.position.x - x.position.x, y.position.y - x.position.y);
    let drot = ((((y.rotation - x.rotation) % 360) + 540) % 360) - 180;
    if (Math.abs(drot) < 1e-9) drot = 0;
    if (dist > EPS || Math.abs(drot) > 0.01) moved.push({ id, label: y.label, dist, drot });
    if (Math.abs(x.size.w - y.size.w) > EPS || Math.abs(x.size.d - y.size.d) > EPS || Math.abs(x.size.h - y.size.h) > EPS) {
      resized.push({ id, label: y.label });
    }
  }
  return {
    moved,
    resized,
    added: b.items.filter(i => !am.has(i.id)),
    removed: a.items.filter(i => !bm.has(i.id)),
  };
}
