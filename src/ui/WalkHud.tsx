import { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { useStore } from '../core/store';
import { siteBearing } from '../env/geo';
import { WALK_TO_EVENT, walkPlace, walkState, walkTargets } from '../render/WalkMode';
import css from './WalkHud.module.css';

const POINTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

/** Compass ring: the dial turns so N points north; the marker on top is where you face. */
function Compass({ bearing }: { bearing: number }) {
  const point = POINTS[Math.round(bearing / 45) % 8];
  return (
    <div className={`${css.pill} ${css.compass}`} role="img" aria-label={`Facing ${point}`} title={`Facing ${point}`}>
      <svg width="30" height="30" viewBox="-15 -15 30 30" aria-hidden>
        <path d="M0 -14.5 L2.6 -10.5 L-2.6 -10.5 Z" fill="var(--accent)" />
        <g transform={`rotate(${-bearing})`}>
          <circle r="9.5" fill="none" stroke="var(--line)" strokeWidth="1.5" />
          <text y="-4.2" textAnchor="middle" fontSize="7" fontWeight="700" fill="var(--accent)">N</text>
        </g>
      </svg>
    </div>
  );
}

export default function WalkHud() {
  const view = useStore(s => s.view);
  const project = useStore(s => s.project);
  const [pose, setPose] = useState({ x: 0, y: 0, site: false, heading: 0 });

  useEffect(() => {
    if (view !== 'walk') return;
    const id = setInterval(() => setPose(p => (
      p.site === walkState.site && Math.abs(p.x - walkState.x) + Math.abs(p.y - walkState.y) < 0.05 && Math.abs(p.heading - walkState.heading) < 0.02
        ? p
        : { x: walkState.x, y: walkState.y, site: walkState.site, heading: walkState.heading }
    )), 120);
    return () => clearInterval(id);
  }, [view]);

  // pose is the dependency that refreshes these: they read the live walker.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  // Worked out only while walking: elsewhere every edit would measure the walker against all items for nothing.
  const walking = view === 'walk';
  const targets = useMemo(() => (walking ? walkTargets(project, pose.site ? 4 : 6) : []), [walking, project, pose]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const place = useMemo(() => (walking ? walkPlace(project) : null), [walking, project, pose]);
  if (!walking || !place) return null;

  const north = project.site?.location?.northDeg ?? 0;
  const bearing = siteBearing({ x: Math.cos(pose.heading), y: Math.sin(pose.heading) }, north);

  return (
    <div className={css.hud}>
      {targets.length > 0 && (
        <div className={`${css.row} ${css.chips}`}>
          <span className={css.lead}>Walk to</span>
          {targets.map(t => (
            <button key={t.id} type="button" className={`${css.pill} ${css.chip}`} title={`Walk to ${t.name}`}
              aria-label={`Walk to ${t.tag ? `${t.tag}, ` : ''}${t.name}`}
              onClick={() => window.dispatchEvent(new CustomEvent(WALK_TO_EVENT, { detail: { id: t.id } }))}>
              <ArrowUpRight size={12} aria-hidden style={{ color: 'var(--accent)', flex: 'none' }} />
              {t.tag && !t.name.startsWith(t.tag) && <span className={css.tag}>{t.tag}</span>}
              <span className={css.name}>{t.name}</span>
            </button>
          ))}
        </div>
      )}
      <div className={css.row}>
        <Compass bearing={bearing} />
        <div className={`${css.pill} ${css.place}`} aria-live="polite">
          {!place.inside && <span className={css.near}>Near </span>}{place.name}
        </div>
        <div className={`${css.pill} ${css.hint}`}>WASD · drag to look · Esc to exit</div>
      </div>
    </div>
  );
}
