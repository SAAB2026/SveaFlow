import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  Move3d, ZoomIn, Layers, MousePointerClick, Globe, PackagePlus, RotateCw, XCircle, PaintBucket,
  Copy, Ruler, Workflow, Eye, Clapperboard, CloudSun, History, StickyNote, Search, } from 'lucide-react';
import Helmet from '../jarvis/ui/Helmet';
import s from './HelpSheet.module.css';
import CloseButton from './CloseButton';
import { useFocusTrap } from './useFocusTrap';

type Tile = [ReactNode, string, string[]?];
const COLS: [string, Tile[]][] = [
  ['Move around', [
    [<Move3d size={16} />, 'Drag ground to orbit'],
    [<ZoomIn size={16} />, 'Wheel to zoom'],
    [<Layers size={16} />, 'Switch views', ['Tab']],
    [<MousePointerClick size={16} />, 'Double-click to enter'],
    [<Globe size={16} />, 'Globe for world'],
  ]],
  ['Build', [
    [<PackagePlus size={16} />, 'Drag from library'],
    [<RotateCw size={16} />, 'Wheel rotates held'],
    [<XCircle size={16} />, 'Right-click cancels'],
    [<PaintBucket size={16} />, 'Drag paints a row'],
    [<Copy size={16} />, 'Copy, paste', ['Ctrl', 'C']],
    [<Ruler size={16} />, 'Dimensions', ['I']],
  ]],
  ['Understand', [
    [<Workflow size={16} />, 'Flow', ['F']],
    [<Eye size={16} />, 'Lenses', ['L']],
    [<Clapperboard size={16} />, 'Day reel'],
    [<CloudSun size={16} />, 'Sun & climate', ['⋯']],
    [<History size={16} />, 'History', ['H']],
    [<StickyNote size={16} />, 'Notes', ['N']],
    [<Search size={16} />, 'Jump anywhere', ['Ctrl', 'P']],
    [<Helmet size={16} />, 'Ask', ['/']],
  ]],
];

export function openHelp() { window.dispatchEvent(new Event('sveaflow:help')); }

export default function HelpSheet() {
  const [open, setOpen] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLDivElement>(null);
  useFocusTrap(card, open);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setOpen(false); return; }
      if (e.key !== '?' || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      e.preventDefault();
      setOpen(o => !o);
    };
    const onOpen = () => setOpen(true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('sveaflow:help', onOpen);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('sveaflow:help', onOpen); };
  }, []);

  useEffect(() => { if (open) closeRef.current?.focus(); }, [open]);
  // Floating hints step aside while the sheet is open.
  useEffect(() => {
    if (!open) return;
    document.body.dataset.help = '1';
    return () => { delete document.body.dataset.help; };
  }, [open]);

  if (!open) return null;
  return (
    <div className={s.layer}>
      <div className={s.scrim} onMouseDown={() => setOpen(false)} />
      <div ref={card} className={s.card} role="dialog" aria-modal="true" aria-label="Help">
        <div className={s.head}>
          <h2 className={s.title}>How it works</h2>
          <span className={s.close}>
            <kbd className="kbd" aria-hidden>Esc</kbd>
            <CloseButton btnRef={closeRef} onClick={() => setOpen(false)} />
          </span>
        </div>
        <div className={s.cols}>
          {COLS.map(([title, tiles]) => (
            <section key={title} className={s.col}>
              <h3>{title}</h3>
              <div className={s.tiles}>
                {tiles.map(([icon, cap, keys]) => (
                  <div key={cap} className={s.tile}>
                    <span className={s.ico} aria-hidden>{icon}</span>
                    <span className={s.cap}>{cap}</span>
                    {keys && <span className={s.keys}>{keys.map(k => <kbd key={k} className="kbd">{k}</kbd>)}</span>}
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
