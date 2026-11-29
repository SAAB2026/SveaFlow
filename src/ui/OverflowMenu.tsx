import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { MoreHorizontal, History, Waypoints, Moon, Sun, Volume2, VolumeX, Keyboard, Play, Share, CloudSun, PencilRuler, Lightbulb, Clapperboard } from 'lucide-react';
import Helmet from '../jarvis/ui/Helmet';
import { openHallEditor } from './HallEditor';
import { openInsights } from './Insights';
import { openStory } from './StoryPanel';
import { useStore } from '../core/store';
import type { Id, ViewMode } from '../core/types';
import CloseButton from './CloseButton';

/** Sun and climate draw on the site; opened from inside a building, closing the panel goes back there. */
export const envReturn: { view: ViewMode | null; building: Id | null } = { view: null, building: null };
/** The flow panel switches flows on to show them; if it did, closing it switches them off again. */
export const flowReturn = { off: false };

const KEYS: [string, string[]][] = [
  ['Select', ['V']],
  ['Measure', ['M']],
  ['Note', ['N']],
  ['Flow', ['F']],
  ['X-ray clearance', ['X']],
  ['Group', ['G']],
  ['Ungroup', ['Shift', 'G']],
  ['Rotate 90°', ['R', 'Q', 'E']],
  ['Duplicate', ['Ctrl', 'D']],
  ['Copy, paste', ['Ctrl', 'C', 'V']],
  ['Select all', ['Ctrl', 'A']],
  ['Dimensions', ['I']],
  ['Help', ['?']],
  ['Delete', ['Del']],
  ['Nudge', ['←', '→', '↑', '↓']],
  ['Recent items', ['1', '…', '9']],
  ['Next view', ['Tab']],
  ['Site or building', ['B']],
  ['Jump to anything', ['Ctrl', 'P']],
  ['Lens', ['L']],
  ['History', ['H']],
  ['Rotate held item', ['Wheel']],
  ['Cancel or remove held item', ['Esc', 'Right-click']],
  ['Undo', ['Ctrl', 'Z']],
  ['Redo', ['Ctrl', 'Shift', 'Z']],
  ['Save', ['Ctrl', 'S']],
  ['Open', ['Ctrl', 'O']],
  ['Ask', ['/']],
];

type Props = { folded?: { present: boolean; share: boolean; ask: boolean }; onPresent?: () => void; onAsk?: () => void; onShare?: () => void };

export default function OverflowMenu({ folded, onPresent, onAsk, onShare }: Props = {}) {
  const [open, setOpen] = useState<'none' | 'menu' | 'keys'>('none');
  const ref = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useStore(s => s.panel);
  const view = useStore(s => s.view);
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
          {folded?.ask && (
            <button role="menuitem" className="menu-item" onClick={act(() => onAsk?.())}>
              <Helmet size={16} />Ask<span className="end"><kbd className="kbd">/</kbd></span>
            </button>
          )}
          {folded?.present && (
            <button role="menuitem" className="menu-item" onClick={act(() => onPresent?.())}>
              <Play size={16} aria-hidden />Present
            </button>
          )}
          {folded?.share && (
            <button role="menuitem" className="menu-item" onClick={act(() => onShare?.())}>
              <Share size={16} aria-hidden />Share
            </button>
          )}
          {(folded?.ask || folded?.present || folded?.share) && <div className="menu-sep" role="separator" />}
          <button role="menuitem" className="menu-item" onClick={act(() => set({ panel: panel === 'proposals' ? 'none' : 'proposals' }))}>
            <History size={16} aria-hidden />Versions
          </button>
          <button role="menuitem" className="menu-item" onClick={act(() => openStory())}>
            <Clapperboard size={16} aria-hidden />Story
          </button>
          <button role="menuitem" className="menu-item" onClick={act(() => {
            if (panel === 'flow') { set({ panel: 'none' }); return; }
            flowReturn.off = !useStore.getState().showFlow;
            set({ panel: 'flow', showFlow: true });
          })}>
            <Waypoints size={16} aria-hidden />{view === 'site' || view === 'world' ? 'Routes' : 'Processes'}
          </button>
          <button role="menuitem" className="menu-item" onClick={act(() => {
            if (panel === 'env') { set({ panel: 'none' }); return; }
            envReturn.view = view === 'plan' || view === 'orbit' ? view : null;
            envReturn.building = useStore.getState().project.activeBuildingId;
            set({ panel: 'env', view: 'site' });
          })}>
            <CloudSun size={16} aria-hidden />Sun &amp; climate
          </button>
          <button role="menuitem" className="menu-item" onClick={act(() => openInsights())}>
            <Lightbulb size={16} aria-hidden />Insights
          </button>
          {(view === 'plan' || view === 'orbit') && (
            <button role="menuitem" className="menu-item" onClick={act(() => openHallEditor())}>
              <PencilRuler size={16} aria-hidden />Edit building
            </button>
          )}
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
          <div className="keys-head">
            <b>Shortcuts</b>
            <CloseButton onClick={() => { setOpen('none'); btn.current?.focus(); }} />
          </div>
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
