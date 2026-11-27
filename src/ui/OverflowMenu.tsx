import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { MoreHorizontal, History, Waypoints, FileUp, Moon, Sun, Volume2, VolumeX, Keyboard } from 'lucide-react';
import { useStore } from '../core/store';

const KEYS: [string, string[]][] = [
  ['Select', ['V']],
  ['Measure', ['M']],
  ['Flow', ['F']],
  ['X-ray', ['X']],
  ['Rotate 90°', ['R']],
  ['Duplicate', ['Ctrl', 'D']],
  ['Delete', ['Del']],
  ['Nudge', ['←', '→', '↑', '↓']],
  ['Group', ['G']],
  ['Plan · 3D · Walk', ['1', '2', '3']],
  ['Undo', ['Ctrl', 'Z']],
  ['Redo', ['Ctrl', 'Shift', 'Z']],
  ['Ask', ['/']],
];

export default function OverflowMenu() {
  const [open, setOpen] = useState<'none' | 'menu' | 'keys'>('none');
  const ref = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useStore(s => s.panel);
  const theme = useStore(s => s.theme);
  const muted = useStore(s => s.muted);
  const set = useStore(s => s.set);

  useEffect(() => {
    if (open === 'none') return;
    const down = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen('none'); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen('none'); btn.current?.focus(); } };
    document.addEventListener('pointerdown', down);
    document.addEventListener('keydown', key);
    ref.current?.querySelector<HTMLElement>('[role="menuitem"], [role="dialog"]')?.focus();
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key); };
  }, [open]);

  const act = (fn: () => void) => () => { fn(); setOpen('none'); };

  // Arrow keys move between menu items.
  const onMenuKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>('button')];
    const i = items.indexOf(document.activeElement as HTMLElement);
    items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
  };

  return (
    <div className="overflow" ref={ref}>
      <button
        ref={btn}
        className={`icon-btn float${open !== 'none' ? ' on' : ''}`}
        title="More"
        aria-label="More"
        aria-haspopup="menu"
        aria-expanded={open !== 'none'}
        onClick={() => setOpen(o => (o === 'none' ? 'menu' : 'none'))}
      >
        <MoreHorizontal size={18} aria-hidden />
      </button>

      {open === 'menu' && (
        <div className="menu" role="menu" aria-label="More" onKeyDown={onMenuKey}>
          <button role="menuitem" className="menu-item" onClick={act(() => set({ panel: panel === 'proposals' ? 'none' : 'proposals' }))}>
            <History size={16} aria-hidden />Versions
          </button>
          <button role="menuitem" className="menu-item" onClick={act(() => set({ panel: panel === 'flow' ? 'none' : 'flow' }))}>
            <Waypoints size={16} aria-hidden />Flow details
          </button>
          <button role="menuitem" className="menu-item" onClick={act(() => set({ modal: 'import' }))}>
            <FileUp size={16} aria-hidden />Import drawing
          </button>
          <div className="menu-sep" role="separator" />
          <button role="menuitem" className="menu-item" onClick={act(() => set({ theme: theme === 'dark' ? 'light' : 'dark' }))}>
            {theme === 'dark' ? <Sun size={16} aria-hidden /> : <Moon size={16} aria-hidden />}
            {theme === 'dark' ? 'Light' : 'Dark'}
          </button>
          <button role="menuitemcheckbox" aria-checked={!muted} className="menu-item" onClick={() => set({ muted: !muted })}>
            {muted ? <VolumeX size={16} aria-hidden /> : <Volume2 size={16} aria-hidden />}
            Sound<span className="end">{muted ? 'Off' : 'On'}</span>
          </button>
          <button role="menuitem" className="menu-item" onClick={() => setOpen('keys')}>
            <Keyboard size={16} aria-hidden />Shortcuts
          </button>
        </div>
      )}

      {open === 'keys' && (
        <div className="menu keys" role="dialog" aria-label="Keyboard shortcuts" tabIndex={-1}>
          <dl>
            {KEYS.map(([label, keys]) => (
              <div key={label} style={{ display: 'contents' }}>
                <dt>{label}</dt>
                <dd>{keys.map(k => <kbd key={k} className="kbd">{k}</kbd>)}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </div>
  );
}
