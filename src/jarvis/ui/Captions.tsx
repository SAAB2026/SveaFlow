import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, X } from 'lucide-react';
import { useJarvis, type ReasonStep } from '../contract';
import s from './JarvisPanel.module.css';

// What the pilot hears and says: a speech bubble beside his cam, or a pill above the walk chips in walk view.
// Both fade out a few seconds after he finishes.

const QUIET_MS = 4000;
const GAP = 10;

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

function Steps({ steps }: { steps: ReasonStep[] }) {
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
  return <p className="sr-only" aria-live="polite">{reply || error || ''}</p>;
}

function Latency() {
  const route = useJarvis(j => j.route);
  const total = useJarvis(j => j.latency.total);
  if (!route) return null;
  return <span className={s.lat} data-testid="jarvis-latency">{route} · {total != null ? `${Math.round(total)} ms` : '…'}</span>;
}

/** Live words keep the newest words in view; the start fades only when the line is too long to fit. */
function Words({ text, live }: { text: string; live: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [over, setOver] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el) setOver(el.scrollWidth > el.clientWidth + 1);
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
  const shown = !quiet && !!(words || reply || error || steps.length);
  return (
    <div className={s.bubble} data-hidden={shown ? undefined : ''}>
      {words && <Words text={words} live={!!partial} />}
      <Steps steps={steps} />
      <Reply />
      {import.meta.env.DEV && <Latency />}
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

/** Walk view: steps and reply in a compact pill above the walk chips. */
export function WalkPill() {
  const reply = useJarvis(j => j.reply);
  const error = useJarvis(j => j.error);
  const steps = useShownSteps(3);
  const quiet = useQuiet();
  const bottom = useAnchor(pickWalk, 16);
  if (quiet || (!reply && !error && !steps.length)) return null;
  return (
    <section className={s.walk} style={{ bottom }} data-chrome data-pilot aria-label="Pilot">
      <Steps steps={steps} />
      <Reply />
    </section>
  );
}
