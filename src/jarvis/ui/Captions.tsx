import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, Square, X } from 'lucide-react';
import { create } from 'zustand';
import { useJarvis, type JarvisState, type ReasonStep, type TurnStep } from '../contract';
import { useAskCard } from '../../ui/handoff';
import s from './JarvisPanel.module.css';

// What the pilot hears and says: a speech bubble beside his cam, or a pill above the walk chips in walk view.
// Both fade out a few seconds after he finishes; the X or Esc closes them at once, until he has something new.

const QUIET_MS = 4000;
const GAP = 10;
/** Timings are for development only, and only with ?debug in the address. */
const DEBUG = import.meta.env.DEV && typeof location !== 'undefined' && /[?&]debug\b/.test(location.search);

/** Captions closed by hand, and whether one is on screen (so Esc knows there is something to close). */
const useCaption = create<{ closed: boolean; shown: boolean }>(() => ({ closed: false, shown: false }));

// Closed captions stay closed for the rest of the turn; the next thing said (by either side) opens them again.
useJarvis.subscribe((j, prev) => {
  const next = (!!j.partial && !prev.partial) || (!!j.heard && j.heard !== prev.heard) || (!!j.reply && j.reply !== prev.reply) || (!!j.error && j.error !== prev.error);
  if (next && useCaption.getState().closed) useCaption.setState({ closed: false });
});

const closeCaptions = () => useCaption.setState({ closed: true, shown: false });

// When the conversation closes, its reply leaves with it rather than popping up again beside the cam; work still
// running carries on in the bubble, with its stop control.
useAskCard.subscribe((a, prev) => { if (prev.on && !a.on && !isBusy(useJarvis.getState())) closeCaptions(); });

const isTyping = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el?.tagName && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
};

/** Esc closes the captions first (before it leaves the walk or clears the selection). */
function useEscCloses(shown: boolean) {
  useEffect(() => {
    useCaption.setState({ shown });
    if (!shown) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || isTyping(e.target) || !useCaption.getState().shown) return;
      e.preventDefault();
      e.stopPropagation();
      closeCaptions();
    };
    window.addEventListener('keydown', onKey, true);
    return () => { window.removeEventListener('keydown', onKey, true); useCaption.setState({ shown: false }); };
  }, [shown]);
}

function Close() {
  return (
    <button type="button" className={s.capClose} onClick={closeCaptions} aria-label="Close captions" title="Close">
      <X size={13} strokeWidth={2.2} aria-hidden />
    </button>
  );
}

/** True once the pilot has been idle for QUIET_MS since anything last changed. */
function useQuiet(): boolean {
  const phase = useJarvis(j => j.phase);
  const partial = useJarvis(j => j.partial);
  const reply = useJarvis(j => j.reply);
  const steps = useJarvis(j => j.steps);
  const error = useJarvis(j => j.error);
  const [quiet, setQuiet] = useState(false);
  useEffect(() => {
    setQuiet(false);
    if (phase !== 'idle') return;
    const id = window.setTimeout(() => setQuiet(true), QUIET_MS);
    return () => window.clearTimeout(id);
  }, [phase, partial, reply, steps, error]);
  return quiet;
}

/** A step as the live captions and the conversation both show it. */
export type ShownStep = { id?: string; text: string; status: ReasonStep['status'] | TurnStep['status'] };

function StepIcon({ status }: { status: ShownStep['status'] }) {
  if (status === 'done') return <Check size={12} strokeWidth={2.5} className={s.ok} aria-hidden />;
  if (status === 'failed') return <X size={12} strokeWidth={2.5} className={s.bad} aria-hidden />;
  return <span className={s.doing} aria-hidden />;
}

const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** A step that only repeats the reply ("Walking" / "Walking.") is shown once, as the reply. */
const echoes = (step: ReasonStep, reply: string) => !!reply && norm(reply).startsWith(norm(step.text));

/** Steps show while he works; once the reply lands only failed ones stay beside it. */
function useShownSteps(max: number): ReasonStep[] {
  const steps = useJarvis(j => j.steps);
  const reply = useJarvis(j => j.reply);
  const working = useJarvis(j => j.phase === 'thinking' || j.phase === 'acting');
  return steps.filter(st => !echoes(st, reply) && (working || !reply || st.status === 'failed')).slice(-max);
}

/** Reasoning lines, one style wherever the pilot shows his work (cam bubble, walk pill, conversation). */
export function Steps({ steps }: { steps: ShownStep[] }) {
  if (!steps.length) return null;
  return (
    <ul className={s.steps} aria-label="Steps">
      {steps.map((st, k) => (
        <li key={st.id ?? k} className={s.step} data-status={st.status === 'run' ? 'doing' : st.status}>
          <StepIcon status={st.status} />
          <span className={s.stepText}>{st.text}</span>
          <span className="sr-only">{st.status === 'done' ? 'done' : st.status === 'failed' ? 'failed' : 'in progress'}</span>
        </li>
      ))}
    </ul>
  );
}

function Reply() {
  const reply = useJarvis(j => j.reply);
  const error = useJarvis(j => j.error);
  // The reply takes the red of a failed step it stands in for.
  const failed = useJarvis(j => j.steps.some(st => st.status === 'failed' && echoes(st, j.reply)));
  const text = reply || error || '';
  if (!text) return null;
  return <p key={text} className={s.reply} data-error={(!reply && error) || failed ? '' : undefined}>{text}</p>;
}

/** Replies for screen readers, announced once whether they show in the captions or the conversation. */
export function Announcer() {
  const reply = useJarvis(j => j.reply);
  const error = useJarvis(j => j.error);
  return <p className="sr-only" aria-live="polite">{reply || error || ''}</p>;
}

// ---------------------------------------------------------------- work in progress and honest states

/** The pilot is on a request: thinking, acting, running a long job, or between rounds of one. */
export const isBusy = (j: JarvisState) => j.phase === 'thinking' || j.phase === 'acting' || !!j.progress || (j.round > 0 && j.phase !== 'idle');
export function useBusy(): boolean { return useJarvis(isBusy); }

/** True once `on` has held for `ms`, false at once when it drops: quick requests never flash a control. */
export function useHeld(on: boolean, ms: number): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!on) { setHeld(false); return; }
    const id = window.setTimeout(() => setHeld(true), ms);
    return () => window.clearTimeout(id);
  }, [on, ms]);
  return on && held;
}

const STOP_AFTER_MS = 400;

/** Stops the current request and any job it started; `after` runs once it has (to put focus somewhere useful). */
export function StopButton({ className, after }: { className?: string; after?: () => void }) {
  const shown = useHeld(useBusy(), STOP_AFTER_MS);
  if (!shown) return null;
  const stop = () => { useJarvis.getState().cancel(); after?.(); };
  return (
    <button type="button" className={className ?? s.stop} onClick={stop} title="Stop">
      <Square size={9} fill="currentColor" strokeWidth={0} aria-hidden />Stop
    </button>
  );
}

/** A long job's bar, without figures. It names the job only when no live step already does. */
export function Progress() {
  const p = useJarvis(j => j.progress);
  const named = useJarvis(j => j.steps.some(st => st.status === 'doing'));
  if (!p || p.total <= 0) return null;
  const share = Math.max(0, Math.min(1, p.done / p.total));
  return (
    <div className={s.progress} role="progressbar" aria-label={p.label} aria-valuemin={0} aria-valuemax={p.total}
      aria-valuenow={Math.min(p.done, p.total)} aria-valuetext={`${Math.min(p.done, p.total)} of ${p.total}`}>
      {!named && <span className={s.progressLabel}>{p.label}</span>}
      <span className={s.bar}><i style={{ transform: `scaleX(${share})` }} /></span>
    </div>
  );
}

/** Progress and the stop control under the steps while a request runs. */
function Work() {
  const progress = useJarvis(j => !!j.progress);
  const busy = useHeld(useBusy(), STOP_AFTER_MS);
  if (!progress && !busy) return null;
  return <div className={s.work}><Progress /><StopButton /></div>;
}

export type Mode = 'smart' | 'offline' | 'limit';

/** What still works when the model is out of reach, in the user's words. */
export const MODE_LINE: Record<Exclude<Mode, 'smart'>, string> = {
  offline: 'Offline · local commands only',
  limit: 'Daily limit reached · local commands only',
};

/** Whether the pilot can reason freely, is offline, or has reached the daily limit. */
export function useMode(): Mode {
  const smart = useJarvis(j => j.smart);
  const limit = useJarvis(j => j.limit);
  return smart ? 'smart' : limit ? 'limit' : 'offline';
}

function Latency() {
  const route = useJarvis(j => j.route);
  const total = useJarvis(j => j.latency.total);
  if (!route) return null;
  return <span className={s.lat} data-testid="jarvis-latency">{route} · {total != null ? `${Math.round(total)} ms` : '…'}</span>;
}

/** Live words wrap over up to three lines with the newest at the bottom; older lines fade out at the top. */
function Words({ text, live }: { text: string; live: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [over, setOver] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el) setOver(el.scrollHeight > el.clientHeight + 1);
  }, [text]);
  return (
    <span ref={ref} className={s.words} data-live={live ? '' : undefined} data-over={over ? '' : undefined} title={text}>
      <span key={live ? 'live' : text} className={s.wordsIn}>{text}</span>
    </span>
  );
}

/** Speech bubble to the left of the cam: live words while listening, then steps and the reply. */
export function Bubble() {
  const phase = useJarvis(j => j.phase);
  const partial = useJarvis(j => j.partial);
  const heardText = useJarvis(j => j.heard);
  const reply = useJarvis(j => j.reply);
  const error = useJarvis(j => j.error);
  const steps = useShownSteps(3);
  const quiet = useQuiet();
  // What was heard stays up, muted, until the reply replaces it.
  const words = partial || (!reply && !error && phase !== 'idle' ? heardText : '');
  const closed = useCaption(c => c.closed);
  // While the Ask card shows his work, the caption would only repeat it.
  const ask = useAskCard(a => a.on);
  const busy = useHeld(useBusy(), STOP_AFTER_MS);
  const shown = !ask && !quiet && !closed && !!(words || reply || error || steps.length || busy);
  useEscCloses(shown);
  return (
    <div className={s.bubble} data-hidden={shown ? undefined : ''}>
      {/* While Stop shows, an X beside it would read as cancel; Esc still closes the bubble. */}
      {shown && !busy && <Close />}
      {words && <Words text={words} live={!!partial} />}
      <Steps steps={steps} />
      <Work />
      <Reply />
      {DEBUG && <Latency />}
    </div>
  );
}

/** Distance from the bottom of the window to just above the highest element `pick` finds (or `fallback`). */
function useAnchor(pick: () => (Element | null | undefined)[], fallback: number): number {
  const [bottom, setBottom] = useState(fallback);
  const pickRef = useRef(pick);
  pickRef.current = pick;
  useEffect(() => {
    const tick = () => {
      let b = fallback;
      for (const el of pickRef.current()) {
        const r = el?.getBoundingClientRect();
        if (r && r.height > 0) b = Math.max(b, Math.round(window.innerHeight - r.top + GAP));
      }
      setBottom(prev => (prev === b ? prev : b));
    };
    tick();
    const id = window.setInterval(tick, 300);
    window.addEventListener('resize', tick);
    return () => { window.clearInterval(id); window.removeEventListener('resize', tick); };
  }, [fallback]);
  return bottom;
}

/** Walk chips, the place row and the day reel all sit at the bottom centre. */
const pickWalk = () => [
  document.querySelector('button[title^="Walk to"]')?.parentElement,
  document.querySelector('[role="img"][aria-label^="Facing"]')?.parentElement,
  document.querySelector('section[aria-label="Working day"]'),
];

/** Walk view: live words, steps and reply in a compact pill above the walk chips. */
export function WalkPill() {
  const phase = useJarvis(j => j.phase);
  const partial = useJarvis(j => j.partial);
  const heardText = useJarvis(j => j.heard);
  const reply = useJarvis(j => j.reply);
  const error = useJarvis(j => j.error);
  const steps = useShownSteps(3);
  const quiet = useQuiet();
  const closed = useCaption(c => c.closed);
  const bottom = useAnchor(pickWalk, 16);
  const words = partial || (!reply && !error && phase !== 'idle' ? heardText : '');
  // While the Ask card shows his work, the caption would only repeat it.
  const ask = useAskCard(a => a.on);
  const busy = useHeld(useBusy(), STOP_AFTER_MS);
  const shown = !ask && !quiet && !closed && !!(words || reply || error || steps.length || busy);
  useEscCloses(shown);
  if (!shown) return null;
  return (
    <section className={s.walk} style={{ bottom }} data-chrome data-pilot aria-label="Pilot">
      {!busy && <Close />}
      {words && <Words text={words} live={!!partial} />}
      <Steps steps={steps} />
      <Work />
      <Reply />
    </section>
  );
}
