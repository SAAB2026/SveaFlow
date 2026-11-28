import { useEffect, useRef, useState } from 'react';
import { MousePointer2, Ruler, Waypoints, SquareDashed, ChevronUp, Undo2, Redo2, StickyNote } from 'lucide-react';
import type { ComponentType } from 'react';
import { useStore } from '../core/store';
import Hotbar from './Hotbar';
import RadialMenu from './RadialMenu';
import { useHistoryUi } from './HistoryStrip';
import NotesList, { useNotesUi, useBuildingNotes, isResolved } from './NotesList';

type Slot = { id: string; label: string; tip: string; key: string; Icon: ComponentType<{ size?: number; strokeWidth?: number }>; on: boolean; run: () => void };

const isTyping = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el?.tagName && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
};

/** Bottom dock: recent assets and the few tools needed while arranging. Also hosts the radial object menu. */
export default function Toolbar() {
  const tool = useStore(s => s.tool);
  const showFlow = useStore(s => s.showFlow);
  const view = useStore(s => s.view);
  const set = useStore(s => s.set);
  const canUndo = useStore(s => s.past.length > 0);
  const canRedo = useStore(s => s.future.length > 0);
  const undo = useStore(s => s.undo);
  const redo = useStore(s => s.redo);
  const setHist = useHistoryUi(s => s.setOpen);
  // Long-press or right-click on undo/redo opens the history strip.
  const press = useRef<{ t: number; fired: boolean }>({ t: 0, fired: false });
  const holdProps = (act: () => void) => ({
    onPointerDown: () => { press.current.fired = false; window.clearTimeout(press.current.t); press.current.t = window.setTimeout(() => { press.current.fired = true; setHist(true); }, 400); },
    onPointerUp: () => window.clearTimeout(press.current.t),
    onPointerLeave: () => window.clearTimeout(press.current.t),
    onClick: () => { if (press.current.fired) { press.current.fired = false; return; } act(); },
    onContextMenu: (e: React.MouseEvent) => { e.preventDefault(); window.clearTimeout(press.current.t); setHist(true); },
  });

  // Measure is two tools in one slot: distance (M) and floor area. The chevron or a long-press swaps the mode.
  const [mMode, setMMode] = useState<'measure' | 'area'>('measure');
  const mPress = useRef<{ t: number; fired: boolean }>({ t: 0, fired: false });
  const pickMode = (m: 'measure' | 'area') => { setMMode(m); set({ tool: m, placing: null }); };
  const swapMode = () => pickMode(mMode === 'measure' ? 'area' : 'measure');
  const measureProps = {
    onPointerDown: () => { mPress.current.fired = false; window.clearTimeout(mPress.current.t); mPress.current.t = window.setTimeout(() => { mPress.current.fired = true; swapMode(); }, 450); },
    onPointerUp: () => window.clearTimeout(mPress.current.t),
    onPointerLeave: () => window.clearTimeout(mPress.current.t),
    onContextMenu: (e: React.MouseEvent) => { e.preventDefault(); window.clearTimeout(mPress.current.t); swapMode(); },
  };
  useEffect(() => { if (tool === 'measure' || tool === 'area') setMMode(tool); }, [tool]);

  const openNotes = useBuildingNotes().some(c => !isResolved(c));
  const setNotesOpen = useNotesUi(s => s.setOpen);
  const notePress = useRef<{ t: number; fired: boolean }>({ t: 0, fired: false });
  const toggleNotes = () => setNotesOpen(!useNotesUi.getState().open);
  const noteProps = {
    onPointerDown: () => { notePress.current.fired = false; window.clearTimeout(notePress.current.t); notePress.current.t = window.setTimeout(() => { notePress.current.fired = true; toggleNotes(); }, 400); },
    onPointerUp: () => window.clearTimeout(notePress.current.t),
    onPointerLeave: () => window.clearTimeout(notePress.current.t),
    onContextMenu: (e: React.MouseEvent) => { e.preventDefault(); window.clearTimeout(notePress.current.t); toggleNotes(); },
  };

  // Routes and their animation travel together, whichever way flow is toggled.
  useEffect(() => { useStore.getState().set({ animateFlow: showFlow }); }, [showFlow]);

  // V returns to the select tool.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 'n' && !e.ctrlKey && !e.metaKey && !e.altKey && !isTyping(e.target)) {
        const s = useStore.getState();
        if (s.modal === 'none') s.set({ tool: s.tool === 'comment' ? 'select' : 'comment', placing: null });
        return;
      }
      if (e.key.toLowerCase() !== 'v' || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
      const s = useStore.getState();
      if (s.modal === 'none') s.set({ tool: 'select', placing: null });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Clearance bands show by themselves for whatever is selected or carried; X still toggles them for everything.
  const slots: Slot[] = [
    { id: 'select', label: 'Select', tip: '', key: 'V', Icon: MousePointer2, on: tool === 'select', run: () => set({ tool: 'select', placing: null }) },
    { id: 'measure', label: mMode === 'area' ? 'Area' : 'Measure', tip: '', key: 'M', Icon: mMode === 'area' ? SquareDashed : Ruler, on: tool === 'measure' || tool === 'area', run: () => { if (mPress.current.fired) { mPress.current.fired = false; return; } set({ tool: tool === 'measure' || tool === 'area' ? 'select' : mMode, placing: null }); } },
    { id: 'note', label: 'Note', tip: '', key: 'N', Icon: StickyNote, on: tool === 'comment', run: () => { if (notePress.current.fired) { notePress.current.fired = false; return; } set({ tool: tool === 'comment' ? 'select' : 'comment', placing: null }); } },
    { id: 'flow', label: 'Flow', tip: '', key: 'F', Icon: Waypoints, on: showFlow, run: () => set({ showFlow: !showFlow, animateFlow: !showFlow }) },
  ];

  return (
    <>
    <RadialMenu />
    {view !== 'walk' && view !== 'world' && (
    <nav className="dock pill" data-chrome aria-label="Tools">
      <button className="hist" title="Undo (Ctrl+Z)" aria-label="Undo" aria-keyshortcuts="Control+Z" disabled={!canUndo} {...holdProps(undo)}>
        <Undo2 size={18} aria-hidden />
      </button>
      <button className="hist" title="Redo (Ctrl+Shift+Z)" aria-label="Redo" aria-keyshortcuts="Control+Shift+Z" disabled={!canRedo} {...holdProps(redo)}>
        <Redo2 size={18} aria-hidden />
      </button>
      <span className="sep" aria-hidden />
      <Hotbar />
      {slots.map(({ id, label, tip, key, Icon, on, run }) => (
        <span key={id} style={{ position: 'relative', display: 'inline-flex' }}>
        <button className={`${on ? 'on' : ''}${id === 'flow' ? ' toggle' : ''}`} aria-pressed={on} aria-keyshortcuts={key} onClick={run} {...(id === 'note' ? noteProps : id === 'measure' ? measureProps : {})}>
          <Icon size={20} strokeWidth={on ? 2.2 : 1.9} />
          {id === 'note' && openNotes && <span aria-label="Open notes" style={{ position: 'absolute', top: 6, right: 12, width: 7, height: 7, borderRadius: '50%', background: '#f5c518' }} />}
          <span className="lbl">{label}</span>
          <span className={`tip${tip ? '' : ' key-only'}`} aria-hidden>{tip}<kbd className="kbd">{key}</kbd></span>
        </button>
        {id === 'measure' && (
          <button aria-label={mMode === 'measure' ? 'Switch to area' : 'Switch to distance'} title={mMode === 'measure' ? 'Area' : 'Distance'} onClick={swapMode}
            style={{ position: 'absolute', top: 1, right: 1, width: 16, height: 14, borderRadius: 6, opacity: .7, color: 'inherit' }}>
            <ChevronUp size={11} aria-hidden />
          </button>
        )}
        </span>
      ))}
    </nav>
    )}
    {view !== 'walk' && view !== 'world' && <NotesList />}
    </>
  );
}
