import { useEffect, useMemo, useState } from 'react';
import { create } from 'zustand';
import {
  Footprints, Info, Leaf, MoveHorizontal, Route, Snowflake, Sun, SunMedium, TriangleAlert, X, Zap, type LucideIcon,
} from 'lucide-react';
import { useStore } from '../core/store';
import { siteInsights, type InsightIcon } from '../analysis/insights';
import s from './Insights.module.css';

const useInsights = create<{ open: boolean }>(() => ({ open: false }));

/** Open the insights drawer. */
export function openInsights() { useInsights.setState({ open: true }); }

const ICONS: Record<InsightIcon, LucideIcon> = {
  route: Route, walk: Footprints, co2: Leaf, cross: TriangleAlert, sun: Sun, snow: Snowflake,
  solar: SunMedium, far: MoveHorizontal, closer: Zap,
};
const TONES: Record<InsightIcon, string> = {
  route: '#0b5fff', walk: '#16a34a', co2: '#0d9488', cross: '#e11d48', sun: '#f59e0b', snow: '#0284c7',
  solar: '#d97706', far: '#7c3aed', closer: '#db2777',
};

export default function Insights() {
  const open = useInsights(st => st.open);
  const project = useStore(st => st.project);
  const [shown, setShown] = useState<string | null>(null);
  const cards = useMemo(() => (open ? siteInsights(project) : []), [open, project]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') useInsights.setState({ open: false }); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (!open) return null;
  return (
    <aside className={s.drawer} aria-label="Insights">
      <header className={s.head}>
        <h2 className={s.title}>Insights</h2>
        <button className={s.close} onClick={() => useInsights.setState({ open: false })} aria-label="Close"><X size={16} /></button>
      </header>
      <ul className={s.list}>
        {cards.map(c => {
          const Icon = ICONS[c.icon];
          const tone = TONES[c.icon];
          const on = shown === c.id;
          return (
            <li key={c.id} className={s.card}>
              <span className={s.tile} style={{ color: tone, background: `color-mix(in srgb, ${tone} 14%, transparent)` }}><Icon size={22} /></span>
              <div className={s.body}>
                <div className={s.headline}>{c.headline}</div>
                <div className={s.detail}>{c.detail}</div>
                {on && <div className={s.assume}>{c.assumption}</div>}
              </div>
              <button className={s.info} aria-expanded={on} aria-label={`Assumptions: ${c.headline}`}
                onClick={() => setShown(on ? null : c.id)}><Info size={14} /></button>
            </li>
          );
        })}
        {!cards.length && <li className={s.empty}>Add flows to the site to see insights.</li>}
      </ul>
      <footer className={s.foot}>Derived from your layout and stated assumptions</footer>
    </aside>
  );
}
