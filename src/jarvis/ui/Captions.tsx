import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, X } from 'lucide-react';
import { create } from 'zustand';
import { useJarvis, type ReasonStep } from '../contract';
import { useAskCard } from '../../ui/handoff';
import s from './JarvisPanel.module.css';

// What the pilot hears and says: a speech bubble beside his cam, or a pill above the walk chips in walk view.
// Both fade out a few seconds after he finishes; the X or Esc closes them at once, until he has something new.

const QUIET_MS = 4000;
const GAP = 10;
/** Timings are for development only, and only with ?debug in the address. */
const DEBUG = import.meta.env.DEV && typeof location !== 'undefined' && /[?&]debug/.test(location.search);

/** Captions closed by hand, and whether one is on screen (so Esc knows there is something to close). */
const useCaption = create<{ closed: boolean; shown: boolean }>(() => ({ closed: false, shown: false }));

// Closed captions stay closed for the rest of the turn; the next thing said (by either side) opens them again.
useJarvis.subscribe((j, prev) => {
  const next = (!!j.partial && !prev.partial) || (!!j.reply && j.reply !== prev.reply) || (!!j.error && j.error !== prev.error);
  if (next && useCaption.getState().closed) useCaption.setState({ closed: false });
});

const closeCaptions = () => useCaption.setState({ closed: true, shown: false });

// When the Ask card goes away, its reply leaves with it rather than popping up again beside the cam.
useAskCard.subscribe((a, prev) => { if (prev.on && !a.on) closeCaptions(); });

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

function StepIcon({ status }: { status: ReasonStep['status'] }) {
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

/** Reasoning lines, one style wherever the pilot shows his work (cam bubble, walk pill, Ask). */
export function Steps({ steps }: { steps: ReasonStep[] }) {
  if (!steps.length) return null;
  return (
    <ul className={s.steps} aria-label="Steps">
      {steps.map(st => (
        <li key={st.id} className={s.step} data-status={st.status}>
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

/** Spoken replies for screen readers, announced once whatever the captions are showing. */
export function Announcer() {
  const reply = useJarvis(j => j.reply);
  const error = useJarvis(j => j.error);
  // The Ask card announces its own reply.
  const ask = useAskCard(a => a.on);
  return <p className="sr-only" aria-live="polite">{ask ? '' : reply || error || ''}</p>;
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
  const shown = !ask && !quiet && !closed && !!(words || reply || error || steps.length);
  useEscCloses(shown);
  return (
    <div className={s.bubble} data-hidden={shown ? undefined : ''}>
      {shown && <Close />}
      {words && <Words text={words} live={!!partial} />}
      <Steps steps={steps} />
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
  const shown = !ask && !quiet && !closed && !!(words || reply || error || steps.length);
  useEscCloses(shown);
  if (!shown) return null;
  return (
    <section className={s.walk} style={{ bottom }} data-chrome data-pilot aria-label="Pilot">
      <Close />
      {words && <Words text={words} live={!!partial} />}
      <Steps steps={steps} />
      <Reply />
    </section>
  );
}
