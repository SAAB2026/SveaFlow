import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { useStore } from '../core/store';
import { presetStore } from './PresetGallery';
import s from './PresetHint.module.css';

// First look at the workspace: a small arrow to the project menu, where presets live.
// It never blocks anything. It leaves when the menu opens, on its close button, or after 12 s.

const DELAY = 900;
const LIFE = 12_000;
const ANCHOR = '[data-preset-anchor]';
const STRIP = '[aria-label="Site tools"]';

/** Once per page load. */
let shown = false;

/** Arrow tip position, plus the arrow's width and drop to where the pill sits. */
interface Spot { left: number; top: number; w: number; h: number }

function measure(): Spot | null {
  const el = document.querySelector<HTMLElement>(ANCHOR);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  // Hidden (collapsed sidebar on small screens) or off screen: nothing to point at.
  if (r.width < 40 || r.right <= 0 || r.bottom <= 0 || r.left >= innerWidth || getComputedStyle(el).visibility === 'hidden') return null;
  // The arrow tip lands just under the chevron at the button's right end.
  const left = r.right - 18, top = r.bottom - 8;
  // On the site the tool strip sits right below: run the arrow along its top edge and put the pill past it.
  const strip = document.querySelector<HTMLElement>(STRIP)?.getBoundingClientRect();
  if (strip && strip.width > 0 && strip.right > left) return { left, top, w: Math.round(strip.right + 16 - left), h: Math.max(10, Math.round(strip.top - top)) };
  return { left, top, w: 112, h: 30 };
}

export default function PresetHint() {
  const started = useStore(st => st.started);
  const modal = useStore(st => st.modal);
  const tool = useStore(st => st.tool); // site drawing tools show their own hint
  const galleryOpen = presetStore(st => st.open);
  const [phase, setPhase] = useState<'wait' | 'on' | 'leaving' | 'done'>(shown ? 'done' : 'wait');
  const [spot, setSpot] = useState<Spot | null>(null);

  // Appear shortly after the start screen closes, once nothing else is open.
  const ready = started && modal === 'none' && !galleryOpen && tool !== 'route';
  useEffect(() => {
    if (phase !== 'wait' || !ready) return;
    const t = setTimeout(() => { shown = true; setPhase('on'); }, DELAY);
    return () => clearTimeout(t);
  }, [phase, ready]);

  // Leave when presets are reached another way, or something else takes over the screen.
  useEffect(() => {
    if (phase === 'on' && (galleryOpen || modal !== 'none' || !started)) setPhase('leaving');
  }, [phase, galleryOpen, modal, started]);

  useEffect(() => {
    if (phase !== 'on') return;
    const life = setTimeout(() => setPhase('leaving'), LIFE);
    const place = () => setSpot(measure());
    place();
    const tick = setInterval(place, 400);
    addEventListener('resize', place);
    // The project menu opening is the goal: watch the button's expanded state.
    const mo = new MutationObserver(list => {
      // Folding the library away also means the menu has been found: retire the hint instead of replaying it.
      if (list.some(m => (m.target as Element).classList?.contains('rail-tab'))) { setPhase('leaving'); return; }
      if (document.querySelector(ANCHOR)?.getAttribute('aria-expanded') === 'true') setPhase('leaving');
    });
    mo.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['aria-expanded'] });
    return () => { clearTimeout(life); clearInterval(tick); removeEventListener('resize', place); mo.disconnect(); };
  }, [phase]);

  useEffect(() => {
    if (phase !== 'leaving') return;
    const t = setTimeout(() => setPhase('done'), 220);
    return () => clearTimeout(t);
  }, [phase]);

  if ((phase !== 'on' && phase !== 'leaving') || !spot) return null;
  return (
    <div className={s.hint} data-leaving={phase === 'leaving' || undefined} style={{ left: spot.left, top: spot.top }}>
      <div className={s.nudge}>
        <svg className={s.arrow} width={spot.w} height={spot.h + 4} viewBox={`0 0 ${spot.w} ${spot.h + 4}`} fill="none"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          {/* The curve arrives straight up at the tip, so the symmetric head sits on it. */}
          <path d={`M${spot.w - 4} ${spot.h}C${Math.round(spot.w * 0.45)} ${spot.h} 6 ${Math.round(spot.h * 0.8)} 6 4`} />
          <path d="M1.5 8.5L6 4L10.5 8.5" />
        </svg>
        <div className={s.pill} role="status" style={{ left: spot.w, top: spot.h - 15 }}>
          <span>Change preset</span>
          <button className={s.close} onClick={() => setPhase('leaving')} aria-label="Close"><X size={13} aria-hidden /></button>
        </div>
      </div>
    </div>
  );
}
