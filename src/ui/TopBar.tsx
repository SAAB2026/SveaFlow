import { Sparkles, TriangleAlert } from 'lucide-react';
import { useStore } from '../core/store';
import type { ViewMode } from '../core/types';
import { siteStatus } from '../analysis/siteRoute';
import ExportMenu from './ExportMenu';
import ScoreBadge from './ScoreBadge';
import OverflowMenu from './OverflowMenu';
import PresentButton from './PresentButton';

const views: { id: ViewMode; label: string; key: string }[] = [
  { id: 'site', label: 'Site', key: 'Tab' },
  { id: 'plan', label: 'Plan', key: 'Tab' },
  { id: 'orbit', label: '3D', key: 'Tab' },
  { id: 'walk', label: 'Walk', key: 'Tab' },
];

const dot = { ok: 'var(--ok)', tight: 'var(--amber)', blocked: 'var(--warn)' } as const;
const word = { ok: 'clear', tight: 'tight', blocked: 'blocked' } as const;

/** Site-level status: categorical only, no numbers. */
function SiteChip() {
  const project = useStore(s => s.project);
  const st = siteStatus(project);
  return (
    <div className="site-status" role="status">
      <span className="chip pill" title={`Routes ${word[st.routes]}`}>
        <span className="dot" style={{ background: dot[st.routes] }} aria-hidden />
        Routes
        <span className="sr-only">{word[st.routes]}</span>
      </span>
      {st.crossings > 0 && (
        <span className="chip pill amber" title="Routes cross">
          <TriangleAlert size={12} aria-hidden />
          Crossings
        </span>
      )}
    </div>
  );
}

export default function TopBar() {
  const view = useStore(s => s.view);
  const set = useStore(s => s.set);
  const idx = Math.max(0, views.findIndex(v => v.id === view));

  return (
    <>
      <div className="view-pill pill" data-chrome role="tablist" aria-label="View">
        {view !== 'world' && <span className="thumb" style={{ transform: `translateX(${idx * 58}px)` }} aria-hidden />}
        {views.map(v => (
          <button
            key={v.id}
            role="tab"
            aria-selected={view === v.id}
            aria-keyshortcuts={v.key}
            className={view === v.id ? 'on' : ''}
            title={`${v.label} (Tab cycles views)`}
            onClick={() => set({ view: v.id })}
          >
            {v.label}
          </button>
        ))}
      </div>

      <div className="top-right" data-chrome>
        {view === 'site' ? <SiteChip /> : <ScoreBadge />}
        <PresentButton />
        <button className="ask-btn" title="Ask (/)" aria-label="Ask" aria-keyshortcuts="/" onClick={() => set({ modal: 'assistant' })}>
          <Sparkles size={15} aria-hidden />
          <span className="txt">Ask</span>
        </button>
        <ExportMenu />
        <OverflowMenu />
      </div>
    </>
  );
}
