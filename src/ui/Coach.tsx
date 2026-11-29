import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, GripVertical, Keyboard, MousePointer2, MousePointerClick, RotateCw, ZoomIn } from 'lucide-react';
import { useStore } from '../core/store';
import { buildingKey } from '../render/fx/state';
import { useAnalysis } from '../analysis/useAnalysis';
import { useSimStore } from '../sim/simStore';
import { useNav } from '../nav/navStore';
import { useJarvis } from '../jarvis/contract';
import { useRadial } from './RadialMenu';
import { useScoreOpen } from './ScoreBadge';
import s from './Coach.module.css';
import CloseButton from './CloseButton';

// One-time micro-hints. Each is shown once ever, one at a time, and goes away on the next action or after 6 s.

type Anchor = 'cursor' | 'sidebar' | 'reel' | 'pilot';
interface Hint { id: string; anchor: Anchor; icon: ReactNode; text: ReactNode; keepOnWheel?: boolean }

const ic = { size: 14, 'aria-hidden': true } as const;
const HINTS: Record<string, Hint> = {
  site: { id: 'site', anchor: 'cursor', icon: <MousePointerClick {...ic} />, text: 'Double-click a building to enter' },
  library: { id: 'library', anchor: 'sidebar', icon: <GripVertical {...ic} />, text: 'Drag equipment from the library' },
  held: { id: 'held', anchor: 'cursor', icon: <RotateCw {...ic} />, text: <>Wheel to rotate · right-click to cancel</> },
  select: { id: 'select', anchor: 'cursor', icon: <MousePointer2 {...ic} />, text: 'Right-click for actions' },
  dive: { id: 'dive', anchor: 'cursor', icon: <ZoomIn {...ic} />, text: 'Keep scrolling to dive in', keepOnWheel: true },
  conflict: { id: 'conflict', anchor: 'cursor', icon: <AlertTriangle {...ic} />, text: <>Red ring = won&rsquo;t fit</> },
  ask: { id: 'ask', anchor: 'pilot', icon: <Keyboard {...ic} />, text: <>Press <kbd>/</kbd> to ask</> },
};
// The start screen's preset hint has had its turn by then (it leaves after 12 s).
const ASK_AFTER_MS = 14_000;
// A conflict counts as the user's own when it appears this soon after their edit.
const EDIT_MS = 3000;
const key = (id: string) => `sveaflow:hint:${id}`;
const seen = (id: string) => { try { return localStorage.getItem(key(id)) === '1'; } catch { return true; } };
const mark = (id: string) => { try { localStorage.setItem(key(id), '1'); } catch { /* storage blocked */ } };
const inBuilding = (v: string) => v === 'plan' || v === 'orbit' || v === 'walk';

type Box = { left: number; top: number; right: number; bottom: number };
const GAP = 6;
/** On-screen boxes of the library and the floating controls (deck bar, dock, history, pilot…), which a hint must never cover. */
function chromeBoxes(): Box[] {
  return [...document.querySelectorAll<HTMLElement>('[data-chrome], aside[aria-label="Sidebar"]')]
    .map(el => el.getBoundingClientRect())
    .filter(r => r.width > 0 && r.height > 0);
}
const hits = (a: Box, b: Box) => a.left < b.right + GAP && a.right > b.left - GAP && a.top < b.bottom + GAP && a.bottom > b.top - GAP;

/**
 * Where a w × h hint goes: the first spot around the anchor that is clear of the controls; failing that, the same spots
 * slid right past whatever they cover; failing that, the anchor itself.
 */
export function placeHint(at: { x: number; y: number }, w: number, h: number, around: boolean, boxes: Box[], vw: number, vh: number) {
  const clamp = (x: number, y: number) => ({
    x: Math.max(8, Math.min(x, vw - w - 8)),
    // Below the top bar, so a hint never sits on its buttons.
    y: Math.max(64, Math.min(y, vh - h - 8)),
  });
  const blocker = (p: { x: number; y: number }) => boxes.find(b => hits({ left: p.x, top: p.y, right: p.x + w, bottom: p.y + h }, b));
  const slide = (p: { x: number; y: number }) => {
    for (let i = 0; i < 4; i++) {
      const b = blocker(p);
      if (!b) return p;
      const next = clamp(b.right + GAP + 2, p.y);
      if (next.x <= p.x) return null;
      p = next;
    }
    return blocker(p) ? null : p;
  };
  const spots = around
    ? [[16, 22], [16, -h - 14], [-w - 16, 22], [-w - 16, -h - 14]].map(([dx, dy]) => clamp(at.x + dx, at.y + dy))
    : [clamp(at.x, at.y)];
  return spots.find(p => !blocker(p)) ?? spots.map(slide).find(p => p !== null) ?? spots[0];
}

export default function Coach() {
  const [cur, setCur] = useState<{ h: Hint; x: number; y: number } | null>(null);
  const pill = useRef<HTMLDivElement>(null);
  const live = useRef<{ id: string; at: number; view: string } | null>(null);
  const ptr = useRef({ x: 400, y: 300 });
  const conflicts = useAnalysis().conflicts.length;
  const cRef = useRef(conflicts);
  cRef.current = conflicts;
  const startedAt = useRef(0);
  const pastLen = useRef(0);
  const where = useRef('');
  const edit = useRef<{ at: number; before: number } | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const hide = () => { clearTimeout(timer); live.current = null; setCur(null); };
    const show = (id: string) => {
      const h = HINTS[id];
      const cam = h.anchor === 'pilot' ? document.querySelector('[data-pilot]')?.getBoundingClientRect() : undefined;
      if (h.anchor === 'pilot' && !cam?.width) return false;
      mark(id);
      const st = useStore.getState();
      live.current = { id, at: performance.now(), view: st.view };
      // The cursor itself for cursor hints; placeHint picks the side once the pill's size is known.
      let x = ptr.current.x, y = ptr.current.y;
      if (h.anchor === 'sidebar') {
        const r = document.querySelector('aside')?.getBoundingClientRect();
        x = (r?.right ?? 280) + 12; y = innerHeight * 0.38;
      } else if (h.anchor === 'reel') {
        const r = document.querySelector('[aria-label="Working day"]')?.getBoundingClientRect();
        x = r ? r.left + 16 : innerWidth / 2 - 90; y = (r?.top ?? innerHeight - 60) - 44;
      } else if (cam) {
        // The cam's top-right corner; the pill sits just above it, right-aligned.
        x = cam.right; y = cam.top;
      }
      setCur({ h, x, y });
      clearTimeout(timer);
      timer = setTimeout(hide, 6000);
      return true;
    };
    const tick = () => {
      const st = useStore.getState();
      const now = performance.now();
      const pilotIdle = useJarvis.getState().phase === 'idle';
      // An edit of the user's own (the pilot is idle), with the conflict count from just before it: the store has
      // changed but the analysis has not caught up yet. Opening another project or building is not such an edit.
      const here = `${st.project.id}:${st.project.activeBuildingId}`;
      if (here !== where.current) { where.current = here; edit.current = null; }
      else if (st.past.length > pastLen.current && pilotIdle) edit.current = { at: now, before: cRef.current };
      pastLen.current = st.past.length;
      if (st.started && !startedAt.current) startedAt.current = now;
      // Someone who has opened the ask box needs no pointer to it.
      if (st.modal === 'assistant' && !seen('ask')) mark('ask');
      const l = live.current;
      if (l && (st.view !== l.view || useScoreOpen.getState().open)) hide();
      if (live.current || !st.started || st.modal !== 'none' || document.body.dataset.presenting === '1') return;
      const v = st.view;
      const want = (id: string) => !seen(id) && show(id);
      if (v === 'site') {
        if (useNav.getState().pressure > 0 && useNav.getState().dir === 'in' && want('dive')) return;
        const entered = (() => { try { return localStorage.getItem('sveaflow:entered') === '1'; } catch { return true; } })();
        if (entered && buildingKey(st.hover) && want('site')) return;
        if (pilotIdle && !st.placing && now - startedAt.current > ASK_AFTER_MS && want('ask')) return;
      } else if (inBuilding(v)) {
        if ((st.placing || st.gestureBase) && want('held')) return;
        // Nothing else mid-gesture: a hint at the cursor would sit on the item being carried.
        if (st.placing || st.gestureBase) return;
        // Only right after the user's own placement or move made a new conflict, so the red ring is where they look.
        const e = edit.current;
        if (e && now - e.at < EDIT_MS && cRef.current > e.before && want('conflict')) return;
        if (!useRadial.getState().open && st.selection.some(id => !buildingKey(id)) && want('select')) return;
        // Only where there is a library to drag from, and not while it is being searched (they have found it).
        const search = document.querySelector<HTMLInputElement>('input[aria-label="Search library"]');
        const searching = !!search && (search.value !== '' || document.activeElement === search);
        if (v !== 'walk' && st.sidebarTab === 'library' && !searching && want('library')) return;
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

  // Measure the pill, then move it to a side of the anchor where it covers none of the floating controls. Once more a
  // moment later, for controls that were still sliding in when the hint appeared.
  useLayoutEffect(() => {
    const el = pill.current;
    if (!cur || !el) return;
    const place = () => {
      const w = el.offsetWidth, h = el.offsetHeight;
      const at = cur.h.anchor === 'pilot' ? { x: cur.x - w, y: cur.y - h - 10 } : cur;
      const p = placeHint(at, w, h, cur.h.anchor === 'cursor', chromeBoxes(), innerWidth, innerHeight);
      el.style.left = `${p.x}px`;
      el.style.top = `${p.y}px`;
      el.style.visibility = '';
    };
    place();
    const again = setTimeout(place, 350);
    return () => clearTimeout(again);
  }, [cur]);

  if (!cur) return null;
  return (
    <div ref={pill} className={s.pill} style={{ visibility: 'hidden' }} role="status" aria-live="polite">
      {cur.h.icon}<span>{cur.h.text}</span>
      <CloseButton className={s.x} onClick={() => { live.current = null; setCur(null); }} />
    </div>
  );
}
