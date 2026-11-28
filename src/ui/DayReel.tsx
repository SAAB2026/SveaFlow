import { useEffect, useMemo, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { Clock3, Coffee, Pause, Play, Truck, Users } from 'lucide-react';
import { useStore } from '../core/store';
import { DAY, dayMarks, pressureRuns, useSimStore } from '../render/sim/bridge';
import type { Scenario } from '../sim/engine';
import css from './DayReel.module.css';

// The working day as a reel: shift band, breaks, deliveries and shift changes on a 24 h track, the worst
// station pressure underneath, and a playhead that scrubs the hall and the site instantly.

const SPEEDS = [{ v: 1, label: 'Slow' }, { v: 10, label: 'Normal' }, { v: 60, label: 'Fast' }] as const;
const ICON_GAP = 45; // minutes; closer marks collapse into plain ticks
const DEMAND = [2, 3] as const;
/** The engine reads demand as a plain multiplier. */
const demand = (k: number) => k as number as Scenario['demandFactor'];

const hhmm = (t: number) => {
  const m = ((Math.floor(t) % DAY) + DAY) % DAY;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};
const pct = (t: number) => `${(Math.max(0, Math.min(DAY, t)) / DAY) * 100}%`;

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
    return Math.round(Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * (DAY - 1));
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
    const to = e.key === 'ArrowRight' ? t + step : e.key === 'ArrowLeft' ? t - step : e.key === 'Home' ? 0 : e.key === 'End' ? DAY - 1 : null;
    if (to === null) return;
    e.preventDefault();
    e.stopPropagation();
    sim.setT(Math.max(0, Math.min(DAY - 1, to)));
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
        aria-valuemin={0}
        aria-valuemax={DAY - 1}
        aria-valuenow={Math.floor(t)}
        aria-valuetext={hhmm(t)}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onKeyDown={key}
      >
        <div className={css.base} />
        {day.shifts.map((s, i) => <div key={`s${i}`} className={css.shift} style={{ left: pct(s.start), width: pct(s.end - s.start) }} />)}
        {day.breaks.map((b, i) => <div key={`b${i}`} className={css.break} style={{ left: pct(b.start), width: pct(b.end - b.start) }} />)}
        {marks.map((m, i) => (
          <span key={`m${i}`} className={`${css.mark} ${css[m.kind]} ${m.icon ? '' : css.dot}`} style={{ left: pct(m.t) }}>
            {m.kind === 'truck' ? <Truck size={13} aria-hidden /> : m.kind === 'coffee' ? <Coffee size={13} aria-hidden /> : <Users size={13} aria-hidden />}
          </span>
        ))}
        <div className={css.strip}>
          {runs.map((r, i) => r.pressure === 'overflow' && r.itemId ? (
            <button
              key={i}
              className={`${css.seg} ${css.overflow}`}
              style={{ width: pct(r.end - r.start) }}
              aria-label={`Overflow at ${hhmm(r.start)}, ${names.get(r.itemId) ?? 'station'}`}
              title={`${hhmm(r.start)} · ${names.get(r.itemId) ?? ''}`}
              onPointerDown={e => e.stopPropagation()}
              onClick={() => jump(r.start, r.itemId!)}
            />
          ) : <span key={i} className={`${css.seg} ${css[r.pressure]}`} style={{ width: pct(r.end - r.start) }} />)}
        </div>
        {[6, 12, 18].map(h => <div key={h} className={css.grid} style={{ left: pct(h * 60) }} aria-hidden />)}
        <div className={css.head} style={{ left: pct(t) }} />
      </div>

      <div className={`${css.seg3} ${css.speed}`} role="group" aria-label="Speed">
        {SPEEDS.map(s => (
          <button key={s.v} className={css.chip} aria-pressed={speed === s.v} onClick={() => sim.setSpeed(s.v)}>{s.label}</button>
        ))}
      </div>

      <div className={css.foot}>
        <button className={css.scen} aria-pressed={scenario.extraShift} onClick={() => sim.setScenario({ extraShift: !scenario.extraShift })}>+ Shift</button>
        {DEMAND.map(k => (
          <button key={k} className={css.scen} aria-pressed={scenario.demandFactor === k} onClick={() => sim.setScenario({ demandFactor: demand(scenario.demandFactor === k ? 1 : k) })}>{k}× demand</button>
        ))}
        <span className={css.note}>From your step times</span>
      </div>
    </section>
  );
}

export default function DayReel() {
  const view = useStore(s => s.view);
  const started = useStore(s => s.started);
  const on = useSimStore(s => s.on);
  const show = started && view !== 'world';
  const inSite = view === 'site';

  // Hall trips last seconds, so the hall opens slow; the compound plays at the normal pace.
  useEffect(() => {
    if (on) useSimStore.getState().setSpeed(inSite ? 10 : 1);
  }, [on, inSite]);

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
