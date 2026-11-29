import { useEffect, useRef, useState } from 'react';
import { ChevronDown, TriangleAlert } from 'lucide-react';
import Helmet from '../jarvis/ui/Helmet';
import { useStore } from '../core/store';
import type { ViewMode } from '../core/types';
import { siteStatus } from '../analysis/siteRoute';
import ExportMenu from './ExportMenu';
import ScoreBadge from './ScoreBadge';
import OverflowMenu from './OverflowMenu';
import PresentButton from './PresentButton';
import { startTour } from '../render/Tour';
import { setLook, useElevation, type Look } from '../render/scene/elevation';
import { focusCrossing } from '../render/site/SiteFlows';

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

const LOOKS: { id: Look; label: string }[] = [
  { id: 'persp', label: '3D' },
  { id: 'front', label: 'Front' },
  { id: 'side', label: 'Side' },
];
const ITEM = { width: '100%', height: 32, borderRadius: 8, color: 'var(--ink)', fontWeight: 500 } as const;

const dot = { ok: 'var(--ok)', tight: 'var(--amber)', blocked: 'var(--warn)' } as const;
const word = { ok: 'clear', tight: 'tight', blocked: 'blocked' } as const;

/** Site-level status: categorical only, no numbers. */
function SiteChip() {
  const project = useStore(s => s.project);
  const st = siteStatus(project);
  const showFlow = useStore(s => s.showFlow);
  const set = useStore(s => s.set);
  // Each press frames the next crossing.
  const next = useRef(0);
  const showCrossing = () => {
    set({ animateFlow: true });
    focusCrossing(next.current++ % st.crossings);
  };
  return (
    <div className="site-status" role="status">
      <button
        type="button"
        className="chip pill"
        title={`Routes ${word[st.routes]}`}
        aria-pressed={showFlow}
        onClick={() => set({ showFlow: !showFlow, animateFlow: !showFlow })}
      >
        <span className="dot" style={{ background: dot[st.routes] }} aria-hidden />
        Routes
        <span className="sr-only">{word[st.routes]}</span>
      </button>
      {st.crossings > 0 && (
        <button
          type="button"
          className="chip pill amber"
          title="Show where routes cross"
          aria-pressed={showFlow}
          onClick={showCrossing}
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
  const look = useElevation(s => s.look);
  const [lookOpen, setLookOpen] = useState(false);
  const pill = useRef<HTMLDivElement>(null);
  // The 3D segment's menu closes on any outside press, on Esc and when the view moves on.
  useEffect(() => {
    if (!lookOpen) return;
    const down = (e: PointerEvent) => { if (!pill.current?.contains(e.target as Node)) setLookOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setLookOpen(false); } };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key, true);
    return () => { window.removeEventListener('pointerdown', down, true); window.removeEventListener('keydown', key, true); };
  }, [lookOpen]);
  useEffect(() => { if (view !== 'orbit') setLookOpen(false); }, [view]);
  const w = useViewportWidth();
  // Wide: everything shows. Narrower: Present, then Share, then Ask move into the overflow menu.
  const showPresent = w >= 1480;
  // One threshold in every view, so Share stays where the hand expects it; the site chips are kept compact instead.
  const showShare = w >= 1320;
  const showAsk = w >= 1100;
  const folded = { present: !showPresent, share: !showShare, ask: !showAsk };
  const ask = () => set({ modal: 'assistant' });

  return (
    <>
      {view !== 'world' && view !== 'site' && (
      <div ref={pill} className="view-pill pill" data-chrome role="tablist" aria-label="View">
        {idx >= 0 && <span className="thumb" style={{ transform: `translateX(calc(var(--seg-w) * ${idx}))` }} aria-hidden />}
        {views.map(v => (
          <button
            key={v.id}
            role="tab"
            aria-selected={view === v.id}
            aria-keyshortcuts={v.key}
            className={view === v.id ? 'on' : ''}
            title={`${v.label} (Tab cycles views)`}
            aria-haspopup={v.id === 'orbit' ? 'menu' : undefined}
            aria-expanded={v.id === 'orbit' && view === 'orbit' ? lookOpen : undefined}
            onClick={() => (v.id === 'orbit' && view === 'orbit' ? setLookOpen(o => !o) : set({ view: v.id }))}
          >
            {v.id === 'orbit' && look !== 'persp' ? LOOKS.find(l => l.id === look)!.label : v.label}
            {v.id === 'orbit' && view === 'orbit' && <ChevronDown size={11} aria-hidden style={{ marginLeft: 2, verticalAlign: -1 }} />}
          </button>
        ))}
        {lookOpen && (
          <div style={{ position: 'absolute', top: 'calc(100% + 6px)', left: '50%', transform: 'translateX(-50%)' }}>
            <div className="menu" role="menu" aria-label="3D view" style={{ position: 'relative', minWidth: 140, transformOrigin: 'top center' }}>
              {LOOKS.map(l => (
                <button key={l.id} role="menuitemradio" aria-checked={look === l.id} className="menu-item" style={{ ...ITEM, color: look === l.id ? 'var(--accent)' : ITEM.color }}
                  onClick={() => { setLook(l.id); setLookOpen(false); }}>
                  {l.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      )}

      <div className="top-right" data-chrome>
        {view === 'site' ? <SiteChip /> : view !== 'world' && <ScoreBadge />}
        <div className={showPresent ? 'tr-slot' : 'tr-slot off'}><PresentButton /></div>
        {showAsk && (
          <button className="ask-btn" title="Ask (/)" aria-label="Ask" aria-keyshortcuts="/" onClick={ask}>
            <Helmet size={15} />
            <span className="txt">Ask</span>
          </button>
        )}
        <div className={showShare ? 'tr-slot' : 'tr-slot ghost'}><ExportMenu folded={!showShare} /></div>
        <OverflowMenu folded={folded} onPresent={startTour} onAsk={ask} onShare={() => document.querySelector<HTMLButtonElement>('.tr-slot.ghost button[aria-haspopup]')?.click()} />
      </div>
    </>
  );
}
