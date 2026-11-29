import { useStore } from '../../core/store';
import type { Item, Project } from '../../core/types';
import { enterBuilding, resolvedBuildings } from '../../core/site';
import { useEnvStore, defaultTime, type EnvOverlay } from '../../env/envStore';
import { sunTimes } from '../../env/sun';
import { useWeather } from '../../env/weather';
import { availableLenses, useLens } from '../look/lensStore';
import { useSimStore, stationStateAt } from '../../sim/simStore';
import type { Scenario } from '../../sim/engine';
import { siteShowcase } from '../scene/pose';
import { WALK_TO_EVENT } from '../WalkMode';
import { playGesture } from '../../jarvis/pilot';
import { pickAsk, runPilot, type PilotRun } from './pilot';

// The auto tour: six short chapters told through store state the scene already reacts to.
// Site and weather, into the busiest hall, a busy day under a data lens, the pilot placing a set of
// stations, a walk beside him, and the compound again.

export type TourCard = { kind: 'weather' } | { kind: 'pilot'; ask: string; reply: string };
export interface Step { at: number; run: () => void }
export interface Chapter { label: string; ms: number; card?: TourCard; steps: Step[] }

export interface ScriptCtx {
  /** False once the tour has ended: late async work must not touch the model. */
  alive: () => boolean;
  /** Replace the card on screen in the current chapter. */
  card: (c: TourCard | null) => void;
  /** Register an animation frame handle so stopping cancels it. */
  frame: (id: number) => void;
  /** The pilot's placement, kept so the tour can take it back out when it ends. */
  pilot: (job: Promise<PilotRun | null>) => void;
  restore: { overlay: EnvOverlay; scenario: Scenario };
}

const core = () => useStore.getState();
const now = () => performance.now();
const enter = (id: string) => useStore.setState(s => ({ project: enterBuilding(s.project, id) }));
export const reducedMotion = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Sweep the sun from mid-morning to late afternoon, or hold it at noon when motion is reduced. */
function sweepSun(ctx: ScriptCtx, ms: number) {
  const loc = core().project.site.location;
  const env = useEnvStore.getState();
  const noon = defaultTime(loc);
  let from = noon - 4 * 3600000, to = noon + 4 * 3600000;
  if (loc) {
    const t = sunTimes(loc.lat, loc.lon, env.timeUtc);
    if (t.sunrise && t.sunset) { const pad = (t.sunset - t.sunrise) * 0.12; from = t.sunrise + pad; to = t.sunset - pad; }
  }
  env.setPlaying(false);
  env.setOverlay('sun');
  if (reducedMotion()) { env.setTime((from + to) / 2); return; }
  const t0 = now();
  const tick = () => {
    if (!ctx.alive()) return;
    const k = Math.min(1, (now() - t0) / ms);
    const e = k * k * (3 - 2 * k);
    useEnvStore.getState().setTime(from + (to - from) * e);
    if (k < 1) ctx.frame(requestAnimationFrame(tick));
  };
  ctx.frame(requestAnimationFrame(tick));
}

/** Ease the camera to whichever station has the longest queue right now. */
function followBusiest() {
  const st = stationStateAt(useSimStore.getState().t);
  let best = '', q = -1;
  st.forEach((v, id) => { if (v.queue > q) { q = v.queue; best = id; } });
  if (best && core().project.items.some(i => i.id === best)) core().set({ focus: { kind: 'item', id: best, t: now() } });
}

const itemsOf = (p: Project, id: string): Item[] =>
  id === p.activeBuildingId ? p.items : resolvedBuildings(p).find(b => b.id === id)?.doc.items ?? [];

/** The hall with the most equipment: the one worth flying into. */
function busiestHall(p: Project) {
  return [...p.buildings].sort((a, b) => itemsOf(p, b.id).length - itemsOf(p, a.id).length)[0];
}

function stopSim(scenario: Scenario) {
  const sim = useSimStore.getState();
  sim.pause();
  if (sim.on) sim.toggle();
  sim.setScenario(scenario);
}

const walkTo = (id: string) => window.dispatchEvent(new CustomEvent(WALK_TO_EVENT, { detail: { id } }));

export function buildScript(ctx: ScriptCtx): Chapter[] {
  const p = core().project;
  const hall = busiestHall(p);
  const chapters: Chapter[] = [];
  let placed: Item[] = [];

  chapters.push({ label: 'Site and sun', ms: 7000, card: { kind: 'weather' }, steps: [
    { at: 0, run: () => {
      const loc = core().project.site.location;
      if (loc) void useWeather.getState().load(loc.lat, loc.lon);
      if (core().view !== 'site') core().set({ view: 'site', focus: null });
      siteShowcase.request();
      sweepSun(ctx, 6600);
    } },
  ] });

  if (!hall) return chapters;

  chapters.push({ label: 'Into the hall', ms: 5000, steps: [
    { at: 0, run: () => {
      useEnvStore.getState().setOverlay(ctx.restore.overlay);
      enter(hall.id);
      core().set({ view: 'orbit', focus: { kind: 'hall', t: now() } });
    } },
  ] });

  chapters.push({ label: 'A busy day', ms: 8000, steps: [
    { at: 0, run: () => {
      const st = core();
      const lenses = availableLenses(st.project);
      useLens.getState().setLens(lenses.includes('flow') ? 'flow' : 'status');
      st.set({ showFlow: true, animateFlow: true });
      const sim = useSimStore.getState();
      sim.setScenario({ demandFactor: 3 });
      if (!useSimStore.getState().on) useSimStore.getState().toggle();
      useSimStore.getState().play();
    } },
    // The day reel picks its own speed when the day starts: take the fast one just after.
    { at: 150, run: () => useSimStore.getState().setSpeed(60) },
    { at: 2600, run: followBusiest },
    { at: 5200, run: followBusiest },
    { at: 7600, run: () => {
      stopSim(ctx.restore.scenario);
      useLens.getState().setLens('normal');
      core().set({ focus: { kind: 'hall', t: now() } });
    } },
  ] });

  chapters.push({ label: 'The pilot lays it out', ms: 7000, steps: [
    { at: 0, run: () => void pickAsk().then(pick => {
      if (!pick || !ctx.alive()) return;
      ctx.card({ kind: 'pilot', ask: pick.ask, reply: '' });
      playGesture('think', null);
      ctx.pilot(new Promise<PilotRun | null>(resolve => {
        window.setTimeout(() => {
          if (!ctx.alive()) { resolve(null); return; }
          runPilot(pick.ask, pick.act).then(run => {
            placed = run.items;
            if (ctx.alive()) ctx.card({ kind: 'pilot', ask: pick.ask, reply: run.reply });
            resolve(run);
          }, () => resolve(null));
        }, 1200);
      }));
    }) },
  ] });

  chapters.push({ label: 'Walk the floor', ms: 7500, steps: [
    { at: 0, run: () => {
      const st = core();
      const first = placed.find(i => st.project.items.some(x => x.id === i.id));
      useStore.setState({ selection: first ? [first.id] : [] });
      st.set({ view: 'walk', focus: null });
    } },
    { at: 2600, run: () => {
      const items = core().project.items;
      const next = placed.length > 1 ? placed[placed.length - 1] : items.find(i => i.id !== placed[0]?.id);
      if (next && items.some(i => i.id === next.id)) walkTo(next.id);
    } },
    { at: 4600, run: () => playGesture('point') },
  ] });

  chapters.push({ label: 'Plan your site', ms: 5500, steps: [
    { at: 0, run: () => {
      useStore.setState({ selection: [] });
      playGesture('idle', null);
      core().set({ view: 'site', focus: null, showFlow: false, animateFlow: false });
      siteShowcase.request();
    } },
  ] });

  return chapters;
}
