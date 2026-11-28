import { useEffect, useMemo, useState } from 'react';
import { create } from 'zustand';
import {
  Footprints, Info, Leaf, MoveHorizontal, Route, Snowflake, Sun, SunMedium, TriangleAlert, Zap, type LucideIcon,
} from 'lucide-react';
import { useStore } from '../core/store';
import { siteInsights, type InsightIcon } from '../analysis/insights';
import { closeStory, useStory } from './StoryPanel';
import s from './Insights.module.css';
import CloseButton, { useEscClose } from './CloseButton';

export const useInsights = create<{ open: boolean }>(() => ({ open: false }));

/** Open the insights drawer. */
export function openInsights() { useStore.getState().set({ panel: 'none' }); closeStory(); useInsights.setState({ open: true }); }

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

  const panel = useStore(st => st.panel);
  const story = useStory(st => st.open);
  useEscClose(open, () => useInsights.setState({ open: false }));
  // One right-hand panel at a time.
  useEffect(() => { if (panel !== 'none' || story) useInsights.setState({ open: false }); }, [panel, story]);

  if (!open) return null;
  return (
    <aside className={s.drawer} aria-label="Insights">
      <header className={s.head}>
        <h2 className={s.title}>Insights</h2>
        <CloseButton onClick={() => useInsights.setState({ open: false })} />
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
