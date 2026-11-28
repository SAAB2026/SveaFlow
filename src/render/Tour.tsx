import { useEffect, useSyncExternalStore, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useStore } from '../core/store';
import { enterBuilding } from '../core/site';
import { useEnvStore, defaultTime, type EnvOverlay } from '../env/envStore';
import { sunTimes } from '../env/sun';
import { useLens, type LensId } from './look/lensStore';
import { useSimStore, type Speed } from '../sim/simStore';
import styles from '../ui/PresentButton.module.css';

// Cinematic story told only through store state the scene already reacts to.
interface Step { at: number; run: () => void }
interface Chapter { label: string; ms: number; steps: Step[] }
interface TourState { running: boolean; label: string; chapter: number; count: number; startedAt: number; total: number; chapterStart: number; chapterMs: number }

const idle: TourState = { running: false, label: '', chapter: 0, count: 0, startedAt: 0, total: 1, chapterStart: 0, chapterMs: 1 };
let state: TourState = idle;
const listeners = new Set<() => void>();
const publish = (s: TourState) => { state = s; listeners.forEach(l => l()); };

let timers: number[] = [];
let raf = 0;

type Core = ReturnType<typeof useStore.getState>;
interface Saved {
  view: Core['view']; building: string; focus: Core['focus']; showFlow: boolean; animateFlow: boolean; panel: Core['panel'];
  lens: LensId;
  sim: { on: boolean; t: number; speed: Speed; playing: boolean };
  env: { timeUtc: number; overlay: EnvOverlay; playing: boolean };
}
let saved: Saved | null = null;

const core = () => useStore.getState();
const enter = (id: string) => useStore.setState(s => ({ project: enterBuilding(s.project, id) }));
const reduced = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Sweep the env clock from sunrise to sunset (or a plain morning-to-evening span when the sun does not cross the horizon). */
function sweepSun(ms: number) {
  const loc = core().project.site.location;
  const env = useEnvStore.getState();
  let from = defaultTime(loc) - 6 * 3600000;
  let to = defaultTime(loc) + 6 * 3600000;
  if (loc) {
    const t = sunTimes(loc.lat, loc.lon, env.timeUtc);
    if (t.sunrise && t.sunset) { from = t.sunrise; to = t.sunset; }
  }
  env.setPlaying(false);
  env.setOverlay('sun');
  const t0 = performance.now();
  const tick = () => {
    const k = Math.min(1, (performance.now() - t0) / ms);
    useEnvStore.getState().setTime(from + (to - from) * k);
    raf = k < 1 ? requestAnimationFrame(tick) : 0;
  };
  raf = requestAnimationFrame(tick);
}

function buildScript(): Chapter[] {
  const quick = reduced();
  const k = quick ? 0.5 : 1;
  const p = core().project;
  const count = (b: { id: string; doc: { items: unknown[] } }) => (b.id === p.activeBuildingId ? p.items.length : b.doc.items.length);
  const hall = [...p.buildings].sort((a, b) => count(b) - count(a))[0];
  const chapters: Chapter[] = [];
  chapters.push({ label: 'Our site', ms: 8000 * k, steps: [
    { at: 0, run: () => core().set({ view: 'world', focus: null }) },
    { at: 3000 * k, run: () => core().set({ view: 'site', focus: hall ? { kind: 'building', id: hall.id, t: performance.now() } : { kind: 'hall', t: performance.now() } }) },
  ] });
  chapters.push({ label: 'Sun and shadow', ms: 6000 * k, steps: [
    { at: 0, run: () => { core().set({ view: 'site', focus: null }); sweepSun(5000 * k); } },
  ] });
  chapters.push({ label: 'Everything moving', ms: 5000 * k, steps: [
    { at: 0, run: () => { useEnvStore.getState().setOverlay(saved?.env.overlay ?? null); core().set({ view: 'site', showFlow: true, animateFlow: true }); } },
  ] });
  if (hall) {
    chapters.push({ label: 'Inside the hall', ms: 5000 * k, steps: [
      { at: 0, run: () => { enter(hall.id); core().set({ view: 'orbit', focus: { kind: 'hall', t: performance.now() } }); } },
    ] });
  }
  if (!quick) {
    chapters.push({ label: 'Flow lens', ms: 4000, steps: [
      { at: 0, run: () => useLens.getState().setLens('flow') },
      { at: 3000, run: () => useLens.getState().setLens('normal') },
    ] });
  }
  chapters.push({ label: 'A day in 10 seconds', ms: 7000 * k, steps: [
    { at: 0, run: () => {
      const sim = useSimStore.getState();
      if (!sim.on) sim.toggle();
      useSimStore.getState().setSpeed(60);
      useSimStore.getState().play();
    } },
    { at: 6000 * k, run: () => { const sim = useSimStore.getState(); sim.pause(); if (sim.on) sim.toggle(); } },
  ] });
  chapters.push({ label: 'Operator view', ms: 5000 * k, steps: [{ at: 0, run: () => core().set({ view: 'walk', focus: null }) }] });
  chapters.push({ label: 'Back to site', ms: 4000 * k, steps: [{ at: 0, run: () => core().set({ view: 'site', focus: null }) }] });
  return chapters;
}

export function stopTour() {
  timers.forEach(clearTimeout);
  timers = [];
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
  if (!state.running) return;
  const s = saved;
  saved = null;
  delete document.body.dataset.presenting;
  window.removeEventListener('keydown', onKey, true);
  if (s) {
    const sim = useSimStore.getState();
    sim.pause();
    if (sim.on !== s.sim.on) sim.toggle();
    useSimStore.getState().setSpeed(s.sim.speed);
    useSimStore.setState({ t: s.sim.t });
    if (s.sim.playing && s.sim.on) useSimStore.getState().play();
    useLens.getState().setLens(s.lens);
    useEnvStore.setState({ timeUtc: s.env.timeUtc, overlay: s.env.overlay, playing: s.env.playing });
    if (core().project.activeBuildingId !== s.building) enter(s.building);
    core().set({ view: s.view, focus: s.focus, showFlow: s.showFlow, animateFlow: s.animateFlow, panel: s.panel });
  }
  publish(idle);
}

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') { e.stopPropagation(); stopTour(); }
}

export function startTour() {
  if (state.running) return;
  const st = core();
  const sim = useSimStore.getState();
  const env = useEnvStore.getState();
  saved = {
    view: st.view, building: st.project.activeBuildingId, focus: st.focus, showFlow: st.showFlow, animateFlow: st.animateFlow, panel: st.panel,
    lens: useLens.getState().lens,
    sim: { on: sim.on, t: sim.t, speed: sim.speed, playing: sim.playing },
    env: { timeUtc: env.timeUtc, overlay: env.overlay, playing: env.playing },
  };
  st.set({ placing: null, panel: 'none', modal: 'none', tool: 'select' });
  useLens.getState().setLens('normal');
  const script = buildScript();
  const total = script.reduce((a, c) => a + c.ms, 0);
  document.body.dataset.presenting = '1';
  window.addEventListener('keydown', onKey, true);
  const t0 = performance.now();
  let at = 0;
  script.forEach((c, i) => {
    const base = at;
    const info = { running: true, label: c.label, chapter: i, count: script.length, startedAt: t0, total, chapterStart: t0 + base, chapterMs: c.ms };
    if (i === 0) publish(info);
    else timers.push(window.setTimeout(() => publish(info), base));
    c.steps.forEach(step => timers.push(window.setTimeout(step.run, base + step.at)));
    at += c.ms;
  });
  timers.push(window.setTimeout(stopTour, total));
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const getState = () => state;

/** Caption pill, per-chapter progress bar and exit button. Rendered by PresentButton. */
export default function Tour() {
  const s = useSyncExternalStore(subscribe, getState);
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (!s.running) return;
    let r = 0;
    const tick = () => { setNow(performance.now()); r = requestAnimationFrame(tick); };
    r = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(r);
  }, [s.running]);
  useEffect(() => stopTour, []);
  if (!s.running) return null;
  const pct = Math.min(100, Math.max(0, ((now - s.chapterStart) / s.chapterMs) * 100));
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
