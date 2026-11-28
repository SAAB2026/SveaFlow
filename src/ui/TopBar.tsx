import { useEffect, useState } from 'react';
import { Sparkles, TriangleAlert } from 'lucide-react';
import { useStore } from '../core/store';
import type { ViewMode } from '../core/types';
import { siteStatus } from '../analysis/siteRoute';
import ExportMenu from './ExportMenu';
import ScoreBadge from './ScoreBadge';
import OverflowMenu from './OverflowMenu';
import PresentButton from './PresentButton';
import { startTour } from '../render/Tour';

/** Viewport width, so the top-right cluster can fold its secondary actions into the overflow menu. */
function useViewportWidth() {
  const [w, setW] = useState(() => window.innerWidth);
  useEffect(() => {
    const on = () => setW(window.innerWidth);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return w;
}

const views: { id: ViewMode; label: string; key: string }[] = [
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
  const showFlow = useStore(s => s.showFlow);
  const set = useStore(s => s.set);
  return (
    <div className="site-status" role="status">
      <span className="chip pill" title={`Routes ${word[st.routes]}`}>
        <span className="dot" style={{ background: dot[st.routes] }} aria-hidden />
        Routes
        <span className="sr-only">{word[st.routes]}</span>
      </span>
      {st.crossings > 0 && (
        <button
          type="button"
          className="chip pill amber"
          title="Show routes"
          aria-pressed={showFlow}
          onClick={() => set({ showFlow: true, animateFlow: true })}
        >
          <TriangleAlert size={12} aria-hidden />
          Crossings
        </button>
      )}
    </div>
  );
}

export default function TopBar() {
  const view = useStore(s => s.view);
  const set = useStore(s => s.set);
  const idx = views.findIndex(v => v.id === view);
  const w = useViewportWidth();
  // Wide: everything shows. Narrower: Present, then Share, then Ask move into the overflow menu.
  const showPresent = w >= 1480;
  // The site chips (Routes, Crossings) make the cluster wider, so Share folds away earlier there.
  const crossings = useStore(s => (s.view === 'site' ? siteStatus(s.project).crossings : 0));
  const showShare = w >= (crossings > 0 ? 1560 : 1320);
  const showAsk = w >= 1100;
  const folded = { present: !showPresent, share: !showShare, ask: !showAsk };
  const ask = () => set({ modal: 'assistant' });

  return (
    <>
      {view !== 'world' && (
      <div className="view-pill pill" data-chrome role="tablist" aria-label="View">
        {idx >= 0 && <span className="thumb" style={{ transform: `translateX(calc(var(--seg-w) * ${idx}))` }} aria-hidden />}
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
      )}

      <div className="top-right" data-chrome>
        {view === 'site' ? <SiteChip /> : view !== 'world' && <ScoreBadge />}
        <div className={showPresent ? 'tr-slot' : 'tr-slot off'}><PresentButton /></div>
        {showAsk && (
          <button className="ask-btn" title="Ask (/)" aria-label="Ask" aria-keyshortcuts="/" onClick={ask}>
            <Sparkles size={15} aria-hidden />
            <span className="txt">Ask</span>
          </button>
        )}
        <div className={showShare ? 'tr-slot' : 'tr-slot ghost'}><ExportMenu /></div>
        <OverflowMenu folded={folded} onPresent={startTour} onAsk={ask} onShare={() => document.querySelector<HTMLButtonElement>('.tr-slot.ghost button[aria-haspopup]')?.click()} />
      </div>
    </>
  );
}
