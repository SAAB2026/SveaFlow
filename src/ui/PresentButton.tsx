import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronDown, Clapperboard, Film, Play } from 'lucide-react';
import Tour, { startTour } from '../render/Tour';
import StoryPanel, { openStory } from './StoryPanel';
import styles from './PresentButton.module.css';

export default function PresentButton() {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const btn = useRef<HTMLButtonElement>(null);

  // The menu closes on any outside press and on Esc; it opens with focus on its first item.
  useEffect(() => {
    if (!open) return;
    wrap.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    const down = (e: PointerEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); btn.current?.focus(); } };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key, true);
    return () => { window.removeEventListener('pointerdown', down, true); window.removeEventListener('keydown', key, true); };
  }, [open]);

  const arrows = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = [...(wrap.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
  };
  const pick = (run: () => void) => { setOpen(false); run(); };

  return (
    <span className={styles.wrap} ref={wrap}>
      <button ref={btn} className={styles.btn} onClick={() => setOpen(o => !o)} aria-haspopup="menu" aria-expanded={open}>
        <Play size={13} fill="currentColor" aria-hidden /> Present <ChevronDown size={12} className={styles.chev} aria-hidden />
      </button>
      {open && (
        <div className={`menu ${styles.menu}`} role="menu" aria-label="Present" onKeyDown={arrows}>
          <button role="menuitem" className="menu-item" onClick={() => pick(startTour)}>
            <Clapperboard size={15} aria-hidden /> Auto tour
          </button>
          <button role="menuitem" className="menu-item" onClick={() => pick(openStory)}>
            <Film size={15} aria-hidden /> Story
          </button>
        </div>
      )}
      <Tour />
      <StoryPanel />
    </span>
  );
}
