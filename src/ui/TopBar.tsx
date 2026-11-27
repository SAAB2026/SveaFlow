import { Sparkles } from 'lucide-react';
import { useStore } from '../core/store';
import type { ViewMode } from '../core/types';
import ExportMenu from './ExportMenu';
import ScoreBadge from './ScoreBadge';
import OverflowMenu from './OverflowMenu';

const views: { id: ViewMode; label: string; key: string }[] = [
  { id: 'plan', label: 'Plan', key: '1' },
  { id: 'orbit', label: '3D', key: '2' },
  { id: 'walk', label: 'Walk', key: '3' },
];

export default function TopBar() {
  const view = useStore(s => s.view);
  const set = useStore(s => s.set);
  const idx = Math.max(0, views.findIndex(v => v.id === view));

  return (
    <>
      <div className="view-pill pill" role="tablist" aria-label="View">
        <span className="thumb" style={{ transform: `translateX(${idx * 58}px)` }} aria-hidden />
        {views.map(v => (
          <button
            key={v.id}
            role="tab"
            aria-selected={view === v.id}
            aria-keyshortcuts={v.key}
            className={view === v.id ? 'on' : ''}
            title={`${v.label} (${v.key})`}
            onClick={() => set({ view: v.id })}
          >
            {v.label}
          </button>
        ))}
      </div>

      <div className="top-right">
        <ScoreBadge />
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
