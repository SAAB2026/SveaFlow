import { useEffect, useMemo, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { Clock3, Coffee, Pause, Play, Truck, Users } from 'lucide-react';
import { useStore } from '../core/store';
import { DAY, dayMarks, pressureRuns, useSimStore } from '../render/sim/bridge';
import { cameraTouch } from '../render/scene/pose';
import type { Scenario } from '../sim/engine';
import css from './DayReel.module.css';
import CloseButton from './CloseButton';

// The working day as a reel: shift band, breaks, deliveries and shift changes on a track spanning the working
// day, the worst station pressure underneath, and a playhead that scrubs the hall and the site instantly.

const SPEEDS = [{ v: 1, label: 'Slow' }, { v: 10, label: 'Normal' }, { v: 60, label: 'Fast' }] as const;
const ICON_GAP = 45; // minutes; closer marks collapse into plain ticks
const MARGIN = 30;   // minutes of track shown before the first shift and after the last
const GRID_H = 6;    // hours between grid lines
const HANDS_OFF = 5000; // ms after the user steers the camera before the reel may move it
const RANK = { idle: 0, flowing: 1, backing: 2, overflow: 3 } as const;
const DEMAND = [2, 3] as const;
/** The engine reads demand as a plain multiplier. */
const demand = (k: number) => k as number as Scenario['demandFactor'];

const hhmm = (t: number) => {
  const m = ((Math.floor(t) % DAY) + DAY) % DAY;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

function DayToggle() {
  const on = useSimStore(s => s.on);
  const toggle = useSimStore(s => s.toggle);
  return (
    <button className={css.toggle} aria-pressed={on} onClick={toggle} title="Simulate a working day" data-chrome>
      <Clock3 size={16} aria-hidden />
      Day
    </button>
  );
}

type Mark = { t: number; kind: 'truck' | 'people' | 'coffee'; icon: boolean };

function Reel() {
  const project = useStore(s => s.project);
  const t = useSimStore(s => s.t);
  const playing = useSimStore(s => s.playing);
  const speed = useSimStore(s => s.speed);
  const scenario = useSimStore(s => s.scenario);
  const result = useSimStore(s => s.result);
  const sim = useSimStore.getState();
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<{ resume: boolean } | null>(null);

  const day = useMemo(() => dayMarks(result), [result]);
  const runs = useMemo(() => pressureRuns(result), [result]);
  const names = useMemo(() => new Map(project.items.map(i => [i.id, i.label || i.name])), [project.items]);
  // Inside a building with no stations there is nothing to simulate yet.
  const inside = useStore(s => s.view !== 'site' && s.view !== 'world');
  const idle = inside && !!result && result.factory.stations.size === 0;

  // The track spans the working day plus a margin, not the whole 24 hours.
  const [lo, hi] = useMemo(() => {
    const s0 = Math.min(...day.shifts.map(s => s.start)), s1 = Math.max(...day.shifts.map(s => s.end));
    if (!Number.isFinite(s0) || !Number.isFinite(s1)) return [0, DAY];
    const a = Math.max(0, Math.min(s0 - MARGIN, result?.start ?? Infinity));
    return [a, Math.max(a + 60, s1 + MARGIN, result?.end ?? 0)];
  }, [day, result]);
  const span = hi - lo;
  const pct = (at: number) => `${((Math.max(lo, Math.min(hi, at)) - lo) / span) * 100}%`;
  const len = (a: number, b: number) => `${(Math.max(0, Math.min(hi, b) - Math.max(lo, a)) / span) * 100}%`;
  const grid = useMemo(() => {
    const out: number[] = [];
    for (let h = Math.ceil(lo / 60 / GRID_H) * GRID_H; h * 60 < hi; h += GRID_H) if (h * 60 > lo) out.push(h);
    return out;
  }, [lo, hi]);

  // Once per opening: when a station starts backing up, ease the camera toward the busiest one,
  // unless the user has steered the camera in the last few seconds.
  const eased = useRef(false);
  useEffect(() => useSimStore.subscribe((s, prev) => {
    if (eased.current || !s.playing || !s.result || Math.floor(s.t / 5) === Math.floor(prev.t / 5)) return;
    let best: { id: string; rank: number; queue: number } | null = null;
    for (const [id, st] of s.stationStateAt(s.t)) {
      const rank = RANK[st.pressure];
      if (rank < RANK.backing) continue;
      if (!best || rank > best.rank || (rank === best.rank && st.queue > best.queue)) best = { id, rank, queue: st.queue };
    }
    if (!best) return;
    const core = useStore.getState();
    if (performance.now() - cameraTouch.at < HANDS_OFF || core.placing || core.gestureBase || core.view === 'walk') return;
    if (!core.project.items.some(i => i.id === best!.id)) return;
    eased.current = true;
    // On the site the station sits inside the active building: glide to that building instead of diving in.
    core.set({ focus: core.view === 'site' ? { kind: 'building', id: core.project.activeBuildingId, t: Date.now() } : { kind: 'item', id: best.id, t: Date.now() } });
  }), []);

  const marks = useMemo<Mark[]>(() => {
    const all: Omit<Mark, 'icon'>[] = [
      ...day.changes.map(t => ({ t, kind: 'people' as const })),
      ...day.breaks.map(b => ({ t: b.start, kind: 'coffee' as const })),
      ...day.deliveries.map(t => ({ t, kind: 'truck' as const })),
    ].sort((a, b) => a.t - b.t);
    // Shift changes and breaks carry an icon; deliveries are ticks, the first one labelled with a truck.
    const shown: number[] = all.filter(m => m.kind !== 'truck').map(m => m.t);
    let truckIcon = false;
    return all.map(m => {
      if (m.kind !== 'truck') return { ...m, icon: true };
      const icon = !truckIcon && !shown.some(s => Math.abs(s - m.t) < ICON_GAP);
      if (icon) truckIcon = true;
      return { ...m, icon };
    });
  }, [day]);

  const timeAt = (clientX: number) => {
    const r = track.current!.getBoundingClientRect();
    return Math.round(lo + Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * span);
  };
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { resume: sim.playing };
    if (sim.playing) sim.pause();
    sim.setT(timeAt(e.clientX));
  };
  const move = (e: PointerEvent<HTMLDivElement>) => { if (drag.current) sim.setT(timeAt(e.clientX)); };
  const up = () => {
    if (drag.current?.resume) useSimStore.getState().play();
    drag.current = null;
  };
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 60 : 10;
    const to = e.key === 'ArrowRight' ? t + step : e.key === 'ArrowLeft' ? t - step : e.key === 'Home' ? lo : e.key === 'End' ? hi : null;
    if (to === null) return;
    e.preventDefault();
    e.stopPropagation();
    sim.setT(Math.max(lo, Math.min(hi, to)));
  };
  const jump = (at: number, itemId: string) => {
    sim.pause();
    sim.setT(at);
    useStore.getState().set({ focus: { kind: 'item', id: itemId, t: Date.now() } });
  };

  return (
    <section className={css.reel} aria-label="Working day" data-chrome>
      <button className={css.play} onClick={() => (playing ? sim.pause() : sim.play())} aria-label={playing ? 'Pause' : 'Play'}>
        {playing ? <Pause size={16} aria-hidden fill="currentColor" /> : <Play size={16} aria-hidden fill="currentColor" style={{ marginLeft: 2 }} />}
      </button>
      <span className={css.clock} aria-live="off">{hhmm(t)}</span>

      <div
        ref={track}
        className={css.track}
        role="slider"
        tabIndex={0}
        aria-label="Time of day"
        aria-valuemin={lo}
        aria-valuemax={hi}
        aria-valuenow={Math.floor(t)}
        aria-valuetext={hhmm(t)}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onKeyDown={key}
      >
        <div className={css.base} />
        {day.shifts.map((s, i) => <div key={`s${i}`} className={css.shift} style={{ left: pct(s.start), width: len(s.start, s.end) }} />)}
        {day.breaks.map((b, i) => <div key={`b${i}`} className={css.break} style={{ left: pct(b.start), width: len(b.start, b.end) }} />)}
        {marks.filter(m => m.t >= lo && m.t <= hi).map((m, i) => (
          <span key={`m${i}`} className={`${css.mark} ${css[m.kind]} ${m.icon ? '' : css.dot}`} style={{ left: pct(m.t) }}>
            {m.kind === 'truck' ? <Truck size={13} aria-hidden /> : m.kind === 'coffee' ? <Coffee size={13} aria-hidden /> : <Users size={13} aria-hidden />}
          </span>
        ))}
        <div className={css.strip}>
          {runs.filter(r => r.end > lo && r.start < hi).map((r, i) => r.pressure === 'overflow' && r.itemId ? (
            <button
              key={i}
              className={`${css.seg} ${css.overflow}`}
              style={{ width: len(r.start, r.end) }}
              aria-label={`Overflow at ${hhmm(r.start)}, ${names.get(r.itemId) ?? 'station'}`}
              title={`${hhmm(r.start)} · ${names.get(r.itemId) ?? ''}`}
              onPointerDown={e => e.stopPropagation()}
              onClick={() => jump(r.start, r.itemId!)}
            />
          ) : <span key={i} className={`${css.seg} ${css[r.pressure]}`} style={{ width: len(r.start, r.end) }} />)}
        </div>
        {grid.map(h => <div key={h} className={css.grid} style={{ left: pct(h * 60) }} aria-hidden />)}
        <div className={css.head} style={{ left: pct(t) }} />
      </div>

      <div className={`${css.seg3} ${css.speed}`} role="group" aria-label="Speed">
        {SPEEDS.map(s => (
          <button key={s.v} className={css.chip} aria-pressed={speed === s.v} onClick={() => sim.setSpeed(s.v)}>{s.label}</button>
        ))}
      </div>
      <CloseButton className={css.x} onClick={() => sim.toggle()} />

      <div className={css.foot}>
        <button className={css.scen} aria-pressed={scenario.extraShift} onClick={() => sim.setScenario({ extraShift: !scenario.extraShift })}>+ Shift</button>
        {DEMAND.map(k => (
          <button key={k} className={css.scen} aria-pressed={scenario.demandFactor === k} onClick={() => sim.setScenario({ demandFactor: demand(scenario.demandFactor === k ? 1 : k) })}>{k}× demand</button>
        ))}
        <span className={css.note}>{idle ? 'Add work steps to stations' : 'From your step times'}</span>
      </div>
    </section>
  );
}

export default function DayReel() {
  const view = useStore(s => s.view);
  const started = useStore(s => s.started);
  const on = useSimStore(s => s.on);
  const show = started && view !== 'world';

  // Opening the reel starts the day straight away. Hall trips last seconds, so the hall opens slow and the
  // compound plays at the normal pace; moving between them while the reel is open switches pace. A story or tour
  // sets and restores the clock itself, so these listen to the stores directly and stand aside while one runs.
  useEffect(() => {
    const presenting = () => !!document.body.dataset.presenting;
    const pace = () => useSimStore.getState().setSpeed(useStore.getState().view === 'site' ? 10 : 1);
    const offSim = useSimStore.subscribe((s, prev) => {
      if (!s.on || prev.on || presenting()) return;
      pace();
      useSimStore.getState().play();
    });
    const offView = useStore.subscribe((s, prev) => {
      if ((s.view === 'site') === (prev.view === 'site') || !useSimStore.getState().on || presenting()) return;
      pace();
    });
    return () => { offSim(); offView(); };
  }, []);

  // Esc closes the reel once nothing else is waiting for it (a carried item, a selection, an open dialog).
  useEffect(() => {
    if (!on) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
      const s = useStore.getState();
      if (s.placing || s.selection.length || s.modal !== 'none') return;
      // Closing the reel is all this Esc does: it never also leaves walk mode or changes the view.
      e.preventDefault();
      e.stopPropagation();
      useSimStore.getState().toggle();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [on]);

  if (!show) return null;
  return (
    <>
      {on && <Reel />}
      {view !== 'walk' && <DayToggle />}
    </>
  );
}
