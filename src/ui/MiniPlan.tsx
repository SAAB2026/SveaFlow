import { useMemo } from 'react';
import type { DocCore } from '../core/types';
import { footprint } from '../core/geometry';

interface Props {
  doc: Pick<DocCore, 'hall' | 'items'>;
  highlight?: Set<string>;
  height?: number;
  title?: string;
}

/** Top-down thumbnail of a hall and its equipment footprints. */
export default function MiniPlan({ doc, highlight, height = 84, title }: Props) {
  const { hall, items } = doc;
  const polys = useMemo(
    () => items.map(i => ({ id: i.id, color: i.color ?? '#94a3b8', pts: footprint(i).map(p => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ') })),
    [items],
  );
  const sw = Math.max(hall.width, hall.depth) * 0.006;
  return (
    <svg viewBox={`-0.3 -0.3 ${hall.width + 0.6} ${hall.depth + 0.6}`} preserveAspectRatio="xMidYMid meet" style={{ width: '100%', height, display: 'block' }} role="img" aria-label={title ?? 'Layout preview'}>
      <rect x={0} y={0} width={hall.width} height={hall.depth} fill="rgba(148,163,184,.12)" stroke="#64748b" strokeWidth={sw * 2} />
      {polys.map(p => {
        const hl = highlight?.has(p.id);
        return <polygon key={p.id} points={p.pts} fill={hl ? 'var(--accent)' : p.color} fillOpacity={hl ? 0.95 : highlight ? 0.55 : 0.85} stroke={hl ? 'var(--accent)' : 'rgba(15,23,42,.35)'} strokeWidth={sw} />;
      })}
    </svg>
  );
}
