import { useEffect, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useStore } from '../core/store';
import type { ViewMode } from '../core/types';
import { enterBuilding } from '../core/site';
import { useEnvStore, defaultTime, type EnvOverlay } from '../env/envStore';
import { sunTimes } from '../env/sun';
import { useLens, type LensId } from './look/lensStore';
import { useSimStore, stationStateAt, type Speed } from '../sim/simStore';
import type { Scenario } from '../sim/engine';
import { useDims } from './dims/dimsStore';
import { useJig } from './jig/jigModel';
import { getCameraPose, type CameraPose } from './scene/pose';
import styles from '../ui/PresentButton.module.css';

// Presentations are told only through store state the scene already reacts to:
// the auto tour follows a fixed script, a story steps through moments the user saved.

/** Everything needed to show one moment of the model again. */
export interface StoryMoment {
  view: ViewMode;
  building: string;
  pose: CameraPose;
  lens: LensId;
  flow: { show: boolean; animate: boolean };
  sim: { on: boolean; t: number };
  env: { timeUtc: number; overlay: EnvOverlay };
}
export interface StoryStop extends StoryMoment { id: string; caption: string; thumb: string }

export const STOP_MS = 5000;

interface Step { at: number; run: () => void }
interface Chapter { label: string; ms: number; steps: Step[] }
interface TourState { running: boolean; mode: 'tour' | 'story'; label: string; chapter: number; count: number; chapterStart: number; chapterMs: number }

const idle: TourState = { running: false, mode: 'tour', label: '', chapter: 0, count: 0, chapterStart: 0, chapterMs: 1 };
let state: TourState = idle;
const listeners = new Set<() => void>();
const publish = (s: TourState) => { state = s; listeners.forEach(l => l()); };

let timers: number[] = [];
let raf = 0;
let story: StoryStop[] = [];

type Core = ReturnType<typeof useStore.getState>;
interface Saved {
  view: Core['view']; building: string; pose: CameraPose; showFlow: boolean; animateFlow: boolean; panel: Core['panel']; selection: string[];
  lens: LensId;
  sim: { on: boolean; t: number; speed: Speed; playing: boolean; scenario: Scenario };
  dims: boolean; jig: string | null;
  env: { timeUtc: number; overlay: EnvOverlay; playing: boolean };
}
let saved: Saved | null = null;

const core = () => useStore.getState();
const enter = (id: string) => useStore.setState(s => ({ project: enterBuilding(s.project, id) }));
const reduced = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const buildingLevel = (v: ViewMode) => v === 'plan' || v === 'orbit' || v === 'walk';

/** The moment on screen right now. */
export function captureMoment(): StoryMoment {
  const st = core();
  const sim = useSimStore.getState();
  const env = useEnvStore.getState();
  return {
    view: st.view, building: st.project.activeBuildingId, pose: getCameraPose(),
    lens: useLens.getState().lens,
    flow: { show: st.showFlow, animate: st.animateFlow },
    sim: { on: sim.on, t: sim.t },
    env: { timeUtc: env.timeUtc, overlay: env.overlay },
  };
}

/** Glide to a saved moment: building, view, camera, lens, routes and both clocks. */
export function showMoment(m: StoryMoment) {
  const p = core().project;
  if (buildingLevel(m.view) && m.building !== p.activeBuildingId && p.buildings.some(b => b.id === m.building)) enter(m.building);
  core().set({ view: m.view, focus: { kind: 'pose', pose: m.pose, t: performance.now() }, showFlow: m.flow.show, animateFlow: m.flow.animate });
  useLens.getState().setLens(m.lens);
  const sim = useSimStore.getState();
  sim.pause();
  if (sim.on !== m.sim.on) sim.toggle();
  if (m.sim.on) useSimStore.getState().setT(m.sim.t);
  const env = useEnvStore.getState();
  env.setPlaying(false);
  env.setTime(m.env.timeUtc);
  env.setOverlay(m.env.overlay);
}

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

/** Ease the camera to whichever station has the longest queue right now. */
function followBusiest() {
  const st = stationStateAt(useSimStore.getState().t);
  let best = '', q = -1;
  st.forEach((v, id) => { if (v.queue > q) { q = v.queue; best = id; } });
  if (best) core().set({ focus: { kind: 'item', id: best, t: performance.now() } });
}

function buildScript(): Chapter[] {
  const quick = reduced();
  const k = quick ? 0.5 : 1;
  const p = core().project;
  const count = (b: { id: string; doc: { items: unknown[] } }) => (b.id === p.activeBuildingId ? p.items.length : b.doc.items.length);
  const hall = [...p.buildings].sort((a, b) => count(b) - count(a))[0];
  const jigIn = (hall && hall.id === p.activeBuildingId ? p.items : (hall?.doc.items ?? []) as typeof p.items).find(i => i.assetId.includes('jig'));
  const chapters: Chapter[] = [];
  chapters.push({ label: 'Our site', ms: 6000 * k, steps: [
    { at: 0, run: () => core().set({ view: 'world', focus: null }) },
    { at: 2500 * k, run: () => core().set({ view: 'site', focus: hall ? { kind: 'building', id: hall.id, t: performance.now() } : { kind: 'hall', t: performance.now() } }) },
  ] });
  chapters.push({ label: 'Sun sweep', ms: 5000 * k, steps: [
    { at: 0, run: () => { core().set({ view: 'site', focus: null }); sweepSun(4500 * k); } },
  ] });
  chapters.push({ label: 'Flows moving', ms: 4000 * k, steps: [
    { at: 0, run: () => { useEnvStore.getState().setOverlay(saved?.env.overlay ?? null); core().set({ view: 'site', showFlow: true, animateFlow: true }); } },
  ] });
  if (hall) {
    chapters.push({ label: 'Inside', ms: 4000 * k, steps: [
      { at: 0, run: () => { enter(hall.id); core().set({ view: 'orbit', focus: { kind: 'hall', t: performance.now() } }); } },
    ] });
  }
  if (!quick) {
    chapters.push({ label: 'Blueprint', ms: 3000, steps: [
      { at: 0, run: () => useLens.getState().setLens('blueprint') },
      { at: 2800, run: () => useLens.getState().setLens('normal') },
    ] });
    chapters.push({ label: 'Dimensions', ms: 2000, steps: [
      { at: 0, run: () => { if (!useDims.getState().on) useDims.getState().toggle(); } },
      { at: 1800, run: () => { if (useDims.getState().on) useDims.getState().toggle(); } },
    ] });
  }
  chapters.push({ label: 'Day reel', ms: 8000 * k, steps: [
    { at: 0, run: () => {
      const sim = useSimStore.getState();
      sim.setScenario({ demandFactor: 3 });
      if (!useSimStore.getState().on) useSimStore.getState().toggle();
      useSimStore.getState().setSpeed(60);
      useSimStore.getState().play();
    } },
    { at: 2500 * k, run: followBusiest },
    { at: 5000 * k, run: followBusiest },
    { at: 7500 * k, run: () => { const sim = useSimStore.getState(); sim.pause(); if (sim.on) sim.toggle(); sim.setScenario(saved?.sim.scenario ?? { extraShift: false, demandFactor: 1 }); core().set({ focus: { kind: 'hall', t: performance.now() } }); } },
  ] });
  if (jigIn && !quick) {
    chapters.push({ label: 'Jig focus', ms: 4000, steps: [
      { at: 0, run: () => {
        core().set({ view: 'orbit' });
        useStore.setState({ selection: [jigIn.id] });
        useJig.getState().enter(jigIn.id);
        core().set({ focus: { kind: 'item', id: jigIn.id, t: performance.now() } });
      } },
      { at: 3800, run: () => { useJig.getState().exit(); useStore.setState({ selection: [] }); } },
    ] });
  }
  chapters.push({ label: 'Operator walk', ms: 5000 * k, steps: [{ at: 0, run: () => core().set({ view: 'walk', focus: null }) }] });
  chapters.push({ label: 'Back out', ms: 5000 * k, steps: [{ at: 0, run: () => core().set({ view: 'site', focus: null }) }] });
  return chapters;
}

const clearTimers = () => {
  timers.forEach(clearTimeout);
  timers = [];
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
};

/** End any presentation and put the model back exactly as it was. */
export function stopTour() {
  clearTimers();
  if (!state.running) return;
  const s = saved;
  saved = null;
  story = [];
  delete document.body.dataset.presenting;
  window.removeEventListener('keydown', onKey, true);
  if (s) {
    useJig.getState().exit();
    if (useDims.getState().on !== s.dims) useDims.getState().toggle();
    useSimStore.getState().setScenario(s.sim.scenario);
    const sim = useSimStore.getState();
    sim.pause();
    if (sim.on !== s.sim.on) sim.toggle();
    useSimStore.getState().setSpeed(s.sim.speed);
    useSimStore.setState({ t: s.sim.t });
    if (s.sim.playing && s.sim.on) useSimStore.getState().play();
    useLens.getState().setLens(s.lens);
    useEnvStore.setState({ timeUtc: s.env.timeUtc, overlay: s.env.overlay, playing: s.env.playing });
    if (core().project.activeBuildingId !== s.building) enter(s.building);
    core().set({ view: s.view, focus: { kind: 'pose', pose: s.pose, t: performance.now() }, showFlow: s.showFlow, animateFlow: s.animateFlow, panel: s.panel });
    useStore.setState({ selection: s.selection });
    if (s.jig) useJig.getState().enter(s.jig);
  }
  publish(idle);
}

const NEXT = new Set(['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter']);
const PREV = new Set(['ArrowLeft', 'ArrowUp', 'PageUp']);

function onKey(e: KeyboardEvent) {
  const take = () => { e.preventDefault(); e.stopImmediatePropagation(); };
  if (e.key === 'Escape') { take(); stopTour(); return; }
  if (state.mode !== 'story' || e.ctrlKey || e.metaKey || e.altKey) return;
  if (NEXT.has(e.key)) { take(); stepStory(1); }
  else if (PREV.has(e.key)) { take(); stepStory(-1); }
  else if (e.key === 'Home') { take(); showStop(0); }
}

/** Remember the current state and switch the app into presenting. */
function begin() {
  const st = core();
  const sim = useSimStore.getState();
  const env = useEnvStore.getState();
  saved = {
    view: st.view, building: st.project.activeBuildingId, pose: getCameraPose(), showFlow: st.showFlow, animateFlow: st.animateFlow, panel: st.panel,
    selection: st.selection,
    lens: useLens.getState().lens,
    sim: { on: sim.on, t: sim.t, speed: sim.speed, playing: sim.playing, scenario: sim.scenario },
    dims: useDims.getState().on, jig: useJig.getState().id,
    env: { timeUtc: env.timeUtc, overlay: env.overlay, playing: env.playing },
  };
  st.set({ placing: null, panel: 'none', modal: 'none', tool: 'select', hover: null });
  useStore.setState({ selection: [] });
  (document.activeElement as HTMLElement | null)?.blur?.();
  document.body.dataset.presenting = '1';
  window.addEventListener('keydown', onKey, true);
}

export function startTour() {
  if (state.running) return;
  begin();
  useLens.getState().setLens('normal');
  const script = buildScript();
  const total = script.reduce((a, c) => a + c.ms, 0);
  const t0 = performance.now();
  let at = 0;
  script.forEach((c, i) => {
    const base = at;
    const info: TourState = { running: true, mode: 'tour', label: c.label, chapter: i, count: script.length, chapterStart: t0 + base, chapterMs: c.ms };
    if (i === 0) publish(info);
    else timers.push(window.setTimeout(() => publish({ ...info, chapterStart: performance.now() }), base));
    c.steps.forEach(step => timers.push(window.setTimeout(step.run, base + step.at)));
    at += c.ms;
  });
  timers.push(window.setTimeout(stopTour, total));
}

function showStop(i: number) {
  clearTimers();
  const stop = story[i];
  if (!stop) return;
  showMoment(stop);
  publish({ running: true, mode: 'story', label: stop.caption.trim(), chapter: i, count: story.length, chapterStart: performance.now(), chapterMs: STOP_MS });
  // The last stop stays on screen until the presenter steps past it or exits.
  if (i < story.length - 1) timers.push(window.setTimeout(() => showStop(i + 1), STOP_MS));
}

function stepStory(d: number) {
  if (state.mode !== 'story' || !state.running) return;
  const i = state.chapter + d;
  if (i >= story.length) stopTour();
  else showStop(Math.max(0, i));
}

/** Play saved stops full screen, gliding from one to the next. */
export function playStory(stops: StoryStop[], from = 0) {
  if (state.running || !stops.length) return;
  begin();
  story = stops.slice();
  showStop(Math.min(Math.max(0, from), story.length - 1));
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const getState = () => state;
export const useTourState = () => useSyncExternalStore(subscribe, getState);

/** Caption pill, progress and exit button. Rendered by PresentButton. */
export default function Tour() {
  const s = useTourState();
  const theme = useStore(st => st.theme);
  useEffect(() => stopTour, []);
  if (!s.running) return null;
  const isStory = s.mode === 'story';
  return createPortal(
    <div className={styles.overlay} role="region" aria-label="Presentation" data-theme={theme}>
      <button className={styles.exit} onClick={stopTour} title="Exit (Esc)"><X size={14} aria-hidden /> Exit</button>
      <div className={styles.caption}>
        {isStory && (
          <button className={styles.step} onClick={() => stepStory(-1)} disabled={s.chapter === 0} aria-label="Previous stop"><ChevronLeft size={16} aria-hidden /></button>
        )}
        <div className={styles.body}>
          <span className={styles.label} key={`${s.mode}-${s.chapter}`} aria-live="polite">
            {s.label || <span className="sr-only">Stop {s.chapter + 1}</span>}
          </span>
          <span className={styles.segments} aria-hidden>
            {Array.from({ length: s.count }, (_, i) => (
              <span key={i} className={i < s.chapter ? styles.done : undefined}>
                {i === s.chapter && <i key={s.chapterStart} style={{ animationDuration: `${s.chapterMs}ms` }} />}
              </span>
            ))}
          </span>
        </div>
        {isStory && (
          <button className={styles.step} onClick={() => stepStory(1)} aria-label={s.chapter === s.count - 1 ? 'End story' : 'Next stop'}><ChevronRight size={16} aria-hidden /></button>
        )}
      </div>
    </div>,
    document.body,
  );
}
