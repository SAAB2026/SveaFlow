import { useEffect, useSyncExternalStore, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useStore } from '../core/store';
import { enterBuilding } from '../core/site';
import styles from '../ui/PresentButton.module.css';

// Timed presentation script driven only through store state the scene already reacts to.
interface Chapter { label: string; ms: number; run: () => void }
interface TourState { running: boolean; label: string; chapter: number; count: number; startedAt: number; total: number }

const idle: TourState = { running: false, label: '', chapter: 0, count: 0, startedAt: 0, total: 1 };
let state: TourState = idle;
const listeners = new Set<() => void>();
const publish = (s: TourState) => { state = s; listeners.forEach(l => l()); };

let timers: number[] = [];
let saved: { view: ReturnType<typeof useStore.getState>['view']; building: string; focus: ReturnType<typeof useStore.getState>['focus']; showFlow: boolean; animateFlow: boolean } | null = null;

const enter = (id: string) => useStore.setState(s => ({ project: enterBuilding(s.project, id) }));
const focusBuilding = (id: string) => useStore.getState().set({ focus: { kind: 'building', id, t: performance.now() } });

function buildScript(): Chapter[] {
  const st = useStore.getState();
  const buildings = st.project.buildings;
  const hall = buildings.find(b => b.kind === 'assembly') ?? buildings[buildings.length - 1];
  const chapters: Chapter[] = [
    { label: 'Site overview', ms: 4000, run: () => st.set({ view: 'site', animateFlow: true, showFlow: true, focus: null }) },
  ];
  for (const b of buildings) {
    chapters.push({ label: b.name, ms: 3000, run: () => { useStore.getState().set({ view: 'site' }); focusBuilding(b.id); } });
  }
  if (hall) {
    chapters.push({ label: hall.name, ms: 3000, run: () => { enter(hall.id); useStore.getState().set({ view: 'orbit', focus: { kind: 'hall', t: performance.now() } }); } });
  }
  chapters.push({ label: 'Operator view', ms: 5000, run: () => useStore.getState().set({ view: 'walk' }) });
  chapters.push({ label: 'Back to site', ms: 2000, run: () => { useStore.getState().set({ view: 'site', focus: null }); } });
  return chapters;
}

export function stopTour() {
  timers.forEach(clearTimeout);
  timers = [];
  if (!state.running) return;
  const s = saved;
  saved = null;
  delete document.body.dataset.presenting;
  window.removeEventListener('keydown', onKey, true);
  if (s) {
    enter(s.building);
    useStore.getState().set({ view: s.view, focus: s.focus, showFlow: s.showFlow, animateFlow: s.animateFlow });
  }
  publish(idle);
}

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') { e.stopPropagation(); stopTour(); }
}

export function startTour() {
  if (state.running) return;
  const st = useStore.getState();
  saved = { view: st.view, building: st.project.activeBuildingId, focus: st.focus, showFlow: st.showFlow, animateFlow: st.animateFlow };
  st.set({ placing: null, panel: 'none', modal: 'none', tool: 'select' });
  const script = buildScript();
  const total = script.reduce((a, c) => a + c.ms, 0);
  document.body.dataset.presenting = '1';
  window.addEventListener('keydown', onKey, true);
  const t0 = performance.now();
  let at = 0;
  script.forEach((c, i) => {
    timers.push(window.setTimeout(() => {
      c.run();
      publish({ running: true, label: c.label, chapter: i, count: script.length, startedAt: t0, total });
    }, at));
    at += c.ms;
  });
  timers.push(window.setTimeout(stopTour, total));
  publish({ running: true, label: script[0]?.label ?? '', chapter: 0, count: script.length, startedAt: t0, total });
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const getState = () => state;

/** Caption pill, progress bar and exit button. Rendered by PresentButton. */
export default function Tour() {
  const s = useSyncExternalStore(subscribe, getState);
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (!s.running) return;
    let raf = 0;
    const tick = () => { setNow(performance.now()); raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [s.running]);
  useEffect(() => stopTour, []);
  if (!s.running) return null;
  const pct = Math.min(100, Math.max(0, ((now - s.startedAt) / s.total) * 100));
  return createPortal(
    <div className={styles.overlay} role="region" aria-label="Presentation">
      <button className={styles.exit} onClick={stopTour} aria-label="Exit presentation"><X size={14} /> Exit</button>
      <div className={styles.caption} aria-live="polite">
        <span className={styles.label}>{s.label}</span>
        <span className={styles.bar}><span style={{ width: `${pct}%` }} /></span>
      </div>
    </div>,
    document.body,
  );
}
