import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, GripVertical, MousePointer2, MousePointerClick, RotateCw, ZoomIn } from 'lucide-react';
import { useStore } from '../core/store';
import { buildingKey } from '../render/fx/state';
import { useAnalysis } from '../analysis/useAnalysis';
import { useSimStore } from '../sim/simStore';
import { useNav } from '../nav/navStore';
import { useRadial } from './RadialMenu';
import { useScoreOpen } from './ScoreBadge';
import s from './Coach.module.css';
import CloseButton from './CloseButton';

// One-time micro-hints. Each is shown once ever, one at a time, and goes away on the next action or after 6 s.

type Anchor = 'cursor' | 'sidebar' | 'reel';
interface Hint { id: string; anchor: Anchor; icon: ReactNode; text: ReactNode; keepOnWheel?: boolean }

const ic = { size: 14, 'aria-hidden': true } as const;
const HINTS: Record<string, Hint> = {
  site: { id: 'site', anchor: 'cursor', icon: <MousePointerClick {...ic} />, text: 'Double-click a building to enter' },
  library: { id: 'library', anchor: 'sidebar', icon: <GripVertical {...ic} />, text: 'Drag equipment from the library' },
  held: { id: 'held', anchor: 'cursor', icon: <RotateCw {...ic} />, text: <>Wheel to rotate · right-click to cancel</> },
  select: { id: 'select', anchor: 'cursor', icon: <MousePointer2 {...ic} />, text: 'Right-click for actions' },
  dive: { id: 'dive', anchor: 'cursor', icon: <ZoomIn {...ic} />, text: 'Keep scrolling to dive in', keepOnWheel: true },
  conflict: { id: 'conflict', anchor: 'cursor', icon: <AlertTriangle {...ic} />, text: <>Red ring = won&rsquo;t fit</> },
};
const key = (id: string) => `sveaflow:hint:${id}`;
const seen = (id: string) => { try { return localStorage.getItem(key(id)) === '1'; } catch { return true; } };
const mark = (id: string) => { try { localStorage.setItem(key(id), '1'); } catch { /* storage blocked */ } };
const inBuilding = (v: string) => v === 'plan' || v === 'orbit' || v === 'walk';

export default function Coach() {
  const [cur, setCur] = useState<{ h: Hint; x: number; y: number } | null>(null);
  const live = useRef<{ id: string; at: number; view: string } | null>(null);
  const ptr = useRef({ x: 400, y: 300 });
  const conflicts = useAnalysis().conflicts.length;
  const cRef = useRef(conflicts);
  cRef.current = conflicts;

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const hide = () => { clearTimeout(timer); live.current = null; setCur(null); };
    const show = (id: string) => {
      const h = HINTS[id];
      mark(id);
      const st = useStore.getState();
      live.current = { id, at: performance.now(), view: st.view };
      let x = ptr.current.x + 16, y = ptr.current.y + 22;
      if (h.anchor === 'sidebar') {
        const r = document.querySelector('aside')?.getBoundingClientRect();
        x = (r?.right ?? 280) + 12; y = innerHeight * 0.38;
      } else if (h.anchor === 'reel') {
        const r = document.querySelector('[aria-label="Working day"]')?.getBoundingClientRect();
        x = r ? r.left + 16 : innerWidth / 2 - 90; y = (r?.top ?? innerHeight - 60) - 44;
      }
      // Below the top bar, so a hint never sits on its buttons.
      setCur({ h, x: Math.max(8, Math.min(x, innerWidth - 320)), y: Math.max(64, Math.min(y, innerHeight - 44)) });
      clearTimeout(timer);
      timer = setTimeout(hide, 6000);
    };
    const tick = () => {
      const st = useStore.getState();
      const l = live.current;
      if (l && (st.view !== l.view || useScoreOpen.getState().open)) hide();
      if (live.current || !st.started || st.modal !== 'none' || document.body.dataset.presenting === '1') return;
      const v = st.view;
      const want = (id: string) => !seen(id) && (show(id), true);
      if (v === 'site') {
        if (useNav.getState().pressure > 0 && useNav.getState().dir === 'in' && want('dive')) return;
        const entered = (() => { try { return localStorage.getItem('sveaflow:entered') === '1'; } catch { return true; } })();
        if (entered && buildingKey(st.hover) && want('site')) return;
      } else if (inBuilding(v)) {
        if ((st.placing || st.gestureBase) && want('held')) return;
        // Nothing else mid-gesture: a hint at the cursor would sit on the item being carried.
        if (st.placing || st.gestureBase) return;
        if (cRef.current > 0 && want('conflict')) return;
        if (!useRadial.getState().open && st.selection.some(id => !buildingKey(id)) && want('select')) return;
        // Only where there is a library to drag from.
        if (v !== 'walk' && st.sidebarTab === 'library' && want('library')) return;
      }
    };
    const act = (e: Event) => {
      const l = live.current;
      if (!l || performance.now() - l.at < 700) return;
      if (e.type === 'wheel' && HINTS[l.id].keepOnWheel) return;
      hide();
    };
    const move = (e: PointerEvent) => { ptr.current = { x: e.clientX, y: e.clientY }; };
    const unsub = [useScoreOpen.subscribe(tick), useStore.subscribe(tick), useSimStore.subscribe(tick), useNav.subscribe(tick)];
    const iv = setInterval(tick, 600);
    window.addEventListener('pointermove', move, { passive: true });
    for (const t of ['pointerdown', 'keydown', 'wheel']) window.addEventListener(t, act, { capture: true, passive: true });
    tick();
    return () => {
      clearTimeout(timer); clearInterval(iv); unsub.forEach(u => u());
      window.removeEventListener('pointermove', move);
      for (const t of ['pointerdown', 'keydown', 'wheel']) window.removeEventListener(t, act, true);
    };
  }, []);

  if (!cur) return null;
  return (
    <div className={s.pill} style={{ left: cur.x, top: cur.y }} role="status" aria-live="polite">
      {cur.h.icon}<span>{cur.h.text}</span>
      <CloseButton className={s.x} onClick={() => { live.current = null; setCur(null); }} />
    </div>
  );
}
