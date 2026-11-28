import { useEffect, useRef } from 'react';
import { MousePointer2, Ruler, Waypoints, Undo2, Redo2 } from 'lucide-react';
import type { ComponentType } from 'react';
import { useStore } from '../core/store';
import Hotbar from './Hotbar';
import RadialMenu from './RadialMenu';
import { useHistoryUi } from './HistoryStrip';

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

  // Routes and their animation travel together, whichever way flow is toggled.
  useEffect(() => { useStore.getState().set({ animateFlow: showFlow }); }, [showFlow]);

  // V returns to the select tool.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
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
    { id: 'measure', label: 'Measure', tip: '', key: 'M', Icon: Ruler, on: tool === 'measure', run: () => set({ tool: tool === 'measure' ? 'select' : 'measure', placing: null }) },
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
        <button key={id} className={`${on ? 'on' : ''}${id === 'flow' ? ' toggle' : ''}`} aria-pressed={on} aria-keyshortcuts={key} onClick={run}>
          <Icon size={20} strokeWidth={on ? 2.2 : 1.9} />
          <span className="lbl">{label}</span>
          <span className={`tip${tip ? '' : ' key-only'}`} aria-hidden>{tip}<kbd className="kbd">{key}</kbd></span>
        </button>
      ))}
    </nav>
    )}
    </>
  );
}
