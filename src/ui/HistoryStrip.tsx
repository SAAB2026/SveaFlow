import { useEffect, useRef } from 'react';
import type { ComponentType } from 'react';
import { create } from 'zustand';
import { Move, RotateCw, Plus, Trash2, Pencil, Waypoints, Warehouse, Map as MapIcon, Repeat, Building2, Square, Download, StickyNote, Layers, Image as ImageIcon, Type, Circle } from 'lucide-react';
import { useStore } from '../core/store';
import type { Project } from '../core/types';
import { useSimStore } from '../render/sim/bridge';
import MiniPlan from './MiniPlan';
import * as sfx from './sfx';
import css from './HistoryStrip.module.css';
import CloseButton from './CloseButton';

/** Open state of the undo timeline, shared with the undo/redo buttons. */
export const useHistoryUi = create<{ open: boolean; setOpen: (o: boolean) => void }>(set => ({ open: false, setOpen: open => set({ open }) }));

type Ic = ComponentType<{ size?: number; strokeWidth?: number }>;
const ICON: Record<string, Ic> = {
  Move, Rotate: RotateCw, Add: Plus, Delete: Trash2, Edit: Pencil, Flows: Waypoints, Hall: Warehouse, Site: MapIcon,
  'Switch building': Repeat, 'Add building': Building2, 'Move building': Building2, 'Remove building': Building2,
  Rooms: Square, Import: Download, Notes: StickyNote, Versions: Layers, 'Save version': Layers, 'Delete version': Layers,
  Drawing: ImageIcon, Rename: Type,
};
const WORDS: Record<string, string> = { 'Switch building': 'Switch', 'Add building': 'Add', 'Move building': 'Move', 'Remove building': 'Remove' };
const MAX = 30;

const isTyping = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el?.tagName && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
};

interface Chip { key: string; label: string; full: string; snap: Project; n: number; future: boolean }

function Thumb({ p, site }: { p: Project; site: boolean }) {
  return site
    ? <MiniPlan site={{ site: p.site, buildings: p.buildings }} height={64} title="Preview" />
    : <MiniPlan doc={p} height={64} title="Preview" />;
}

function NowChip({ p, site }: { p: Project; site: boolean }) {
  return (
    <span className={`${css.chip} ${css.now}`} aria-current="step">
      <span className={css.thumb} aria-hidden><Thumb p={p} site={site} /></span>
      <span className={css.dot} aria-hidden />
      <span className={css.lbl}>Now</span>
    </span>
  );
}

/** Slim timeline of recent edits above the dock. Each chip is one step; click to travel there. */
export default function HistoryStrip() {
  const open = useHistoryUi(s => s.open);
  const setOpen = useHistoryUi(s => s.setOpen);
  const view = useStore(s => s.view);
  const past = useStore(s => s.past);
  const future = useStore(s => s.future);
  const pastLabels = useStore(s => s.pastLabels);
  const futureLabels = useStore(s => s.futureLabels);
  const project = useStore(s => s.project);
  const reelOn = useSimStore(s => s.on);
  const hostRef = useRef<HTMLDivElement>(null);
  const hidden = view === 'walk' || view === 'world';

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 'h' && !e.ctrlKey && !e.metaKey && !e.altKey && !isTyping(e.target)) {
        const s = useStore.getState();
        if (s.modal !== 'none' || s.view === 'walk' || s.view === 'world') return;
        const o = useHistoryUi.getState();
        o.setOpen(!o.open);
      } else if (e.key === 'Escape' && useHistoryUi.getState().open) {
        e.preventDefault(); e.stopPropagation();
        useHistoryUi.getState().setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const el = e.target as HTMLElement | null;
      if (hostRef.current?.contains(el) || el?.closest('.hist')) return;
      setOpen(false);
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [open, setOpen]);

  useEffect(() => { if (hidden) setOpen(false); }, [hidden, setOpen]);

  if (!open || hidden) return null;

  // As many chips as fit beside the mini map (about 90 px each, plus the Now chip and close button).
  const room = Math.max(4, Math.min(MAX, Math.floor((window.innerWidth - 280 - 384 - 150) / 90)));
  const nf = Math.min(future.length, Math.min(10, Math.floor(room / 3)));
  const np = Math.min(past.length, room - nf);
  const chips: Chip[] = [];
  for (let i = past.length - np; i < past.length; i++) {
    const full = pastLabels[i] ?? 'Edit';
    chips.push({ key: `p${i}`, label: WORDS[full] ?? full, full, snap: past[i], n: i - past.length, future: false });
  }
  const cut = chips.length;
  for (let j = 0; j < nf; j++) {
    const full = futureLabels[j] ?? 'Edit';
    chips.push({ key: `f${j}`, label: WORDS[full] ?? full, full, snap: future[j], n: j + 1, future: true });
  }
  const site = view === 'site';
  const go = (n: number) => { useStore.getState().travel(n); sfx.drop(); };

  return (
    <div className={css.host} ref={hostRef} style={{ bottom: reelOn ? 156 : 76 }} data-chrome role="group" aria-label="History">
      {!chips.length && <span className={css.empty}>No edits yet</span>}
      {chips.map((c, i) => {
        const Icon = ICON[c.full] ?? Circle;
        return (
          <span key={c.key} style={{ display: 'contents' }}>
            {i === cut && <NowChip p={project} site={site} />}
            <button className={`${css.chip} ${c.future ? css.future : ''}`} onClick={() => go(c.n)} aria-label={`${c.full}, ${c.future ? 'redo to here' : 'undo to before this'}`}>
              <span className={css.thumb} aria-hidden><Thumb p={c.snap} site={site} /></span>
              <Icon size={15} strokeWidth={1.9} />
              <span className={css.lbl}>{c.label}</span>
            </button>
          </span>
        );
      })}
      {cut === chips.length && <NowChip p={project} site={site} />}
      <CloseButton className={css.x} onClick={() => setOpen(false)} />
    </div>
  );
}
