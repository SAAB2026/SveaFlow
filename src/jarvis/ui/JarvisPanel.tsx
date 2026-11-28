import { Suspense, lazy, useEffect, useRef, useState, type ComponentType, type PointerEvent as ReactPointerEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { Check, Mic, MicOff, Minus, Volume2, VolumeX, X } from 'lucide-react';
import { useStore } from '../../core/store';
import { stopSpeaking, useJarvis, type ReasonStep } from '../contract';
import { currentVoice, loadVoice, onVoice, startJarvis, startVoiceNow, type VoiceModule } from '../index';
import Helmet from './Helmet';
import s from './JarvisPanel.module.css';

// The pilot's corner: the figure above the mini-map with a compact strip beside him (mic, live words,
// reasoning steps, reply). In walk view the figure walks in the world, so only steps and reply show,
// as a pill above the walk chips.

type CornerProps = { width: number; height: number };
const pilotLoader = Object.values(import.meta.glob<{ PilotCorner?: ComponentType<CornerProps> }>('../pilot/index.ts'))[0];

function PilotPlaceholder({ width, height }: CornerProps) {
  return <div className={s.placeholder} style={{ width, height }}><Helmet size={44} /></div>;
}

function Nothing(_: CornerProps) { return null; }

// Placeholder while the figure's module is missing; a module that fails to load collapses the column instead.
const PilotCorner = lazy(async () => {
  try {
    const m = pilotLoader ? await pilotLoader() : null;
    return { default: m ? m.PilotCorner ?? Nothing : PilotPlaceholder };
  } catch (e) {
    console.warn('[Jarvis] pilot unavailable', e);
    return { default: Nothing };
  }
});

const PREF = 'sveaflow.jarvis.panel';
const HOLD_MS = 350;
const GAP = 10;

function readOpen(): boolean {
  try { return localStorage.getItem(PREF) !== 'closed'; } catch { return true; }
}
function writeOpen(open: boolean) {
  try { localStorage.setItem(PREF, open ? 'open' : 'closed'); } catch { /* storage unavailable */ }
}

/** Distance from the bottom of the window to just above the highest element `pick` finds (or `fallback`). */
function useAnchor(pick: () => (Element | null | undefined)[], fallback: number, active: boolean): number {
  const [bottom, setBottom] = useState(fallback);
  const pickRef = useRef(pick);
  pickRef.current = pick;
  useEffect(() => {
    if (!active) return;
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
  }, [active, fallback]);
  return bottom;
}

const pickMap = () => [document.querySelector('section[aria-label="Map"], button[aria-label="Show map"]')];
/** Walk chips, the place row and the day reel all sit at the bottom centre. */
const pickWalk = () => [
  document.querySelector('button[title^="Walk to"]')?.parentElement,
  document.querySelector('[role="img"][aria-label^="Facing"]')?.parentElement,
  document.querySelector('section[aria-label="Working day"]'),
];

function useViewport() {
  const [size, setSize] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
  useEffect(() => {
    const on = () => setSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return size;
}

function useVoiceModule(): VoiceModule | null {
  const [mod, setMod] = useState<VoiceModule | null>(currentVoice);
  useEffect(() => {
    const off = onVoice(setMod);
    void loadVoice().then(setMod);
    return off;
  }, []);
  return mod;
}

export default function JarvisPanel() {
  const started = useStore(st => st.started);
  const view = useStore(st => st.view);
  useEffect(() => { startJarvis(); }, []);
  if (!started) return null;
  return view === 'walk' ? <WalkPill /> : <Corner />;
}

function Corner() {
  const [open, setOpen] = useState(readOpen);
  const { w: vw, h: vh } = useViewport();
  // Small screens hide the map; the lens switch and dock then sit near the bottom edge.
  const bottom = useAnchor(pickMap, vw < 760 ? 120 : 68, true);
  const voice = useVoiceModule();
  const compact = vh < 820;
  const pw = compact ? 120 : 150, ph = compact ? 160 : 200;
  const toggle = (next: boolean) => { setOpen(next); writeOpen(next); };

  if (!open) {
    return (
      <button type="button" className={s.helmet} style={{ bottom }} data-chrome onClick={() => toggle(true)} title="Pilot" aria-label="Show pilot">
        <Helmet />
      </button>
    );
  }
  return (
    <section className={s.corner} style={{ bottom }} data-chrome aria-label="Pilot">
      <div className={s.figure}>
        <Suspense fallback={<PilotPlaceholder width={pw} height={ph} />}>
          <PilotCorner width={pw} height={ph} />
        </Suspense>
      </div>
      <div className={s.strip}>
        <div className={s.micCol}>
          {voice?.useVoice ? <LiveMic voice={voice} useVoice={voice.useVoice} /> : <MicButton voice={voice} level={0} />}
          <StatusDot />
        </div>
        <div className={s.body}>
          <div className={s.bar}>
            <Words />
            <VoiceOut />
            <button type="button" className={s.icon} onClick={() => toggle(false)} title="Hide" aria-label="Hide pilot">
              <Minus size={14} aria-hidden />
            </button>
          </div>
          <Steps max={4} />
          <Reply />
        </div>
        {import.meta.env.DEV && <Latency />}
      </div>
    </section>
  );
}

/** Mic with the live level from the voice module (mounted only once that module exists, so hook order is stable). */
function LiveMic({ voice, useVoice }: { voice: VoiceModule; useVoice: () => unknown }) {
  const v = (useVoice() ?? {}) as { level?: unknown; listening?: unknown };
  const level = typeof v.level === 'number' && Number.isFinite(v.level) ? Math.max(0, Math.min(1, v.level)) : 0;
  return <MicButton voice={voice} level={level} listening={v.listening === true} />;
}

/** Hold to talk; a short click toggles listening. */
function MicButton({ voice, level, listening: live = false }: { voice: VoiceModule | null; level: number; listening?: boolean }) {
  const phase = useJarvis(j => j.phase);
  const listening = live || phase === 'listening';
  const downAt = useRef(0);
  const latched = useRef(false);
  const usable = !!voice?.pushToTalk;

  const talk = async (down: boolean) => {
    const m = await startVoiceNow();
    try { await m?.pushToTalk?.(down); } catch (e) { console.warn('[Jarvis] mic', e); }
  };
  const onDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || !usable) return;
    e.preventDefault();
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
    if (useJarvis.getState().phase === 'speaking') stopSpeaking();
    if (latched.current && listening) { latched.current = false; downAt.current = 0; void talk(false); return; }
    downAt.current = performance.now();
    void talk(true);
  };
  const onUp = () => {
    if (!downAt.current) return;
    const held = performance.now() - downAt.current;
    downAt.current = 0;
    if (held > HOLD_MS) { latched.current = false; void talk(false); } else latched.current = true;
  };
  // Keyboard activation (Enter/Space) arrives as a click with no pointer: toggle.
  const onClick = (e: ReactMouseEvent<HTMLButtonElement>) => {
    if (e.detail !== 0 || !usable) return;
    latched.current = !listening;
    void talk(!listening);
  };

  return (
    <button type="button" className={s.mic} data-on={listening || undefined} disabled={!usable}
      style={{ ['--lvl' as string]: listening ? level.toFixed(2) : '0' }}
      onPointerDown={onDown} onPointerUp={onUp} onPointerCancel={onUp} onClick={onClick}
      aria-pressed={listening} aria-label={listening ? 'Stop listening' : 'Talk'} title={usable ? 'Hold to talk' : 'Mic unavailable'}>
      {usable ? <Mic size={15} aria-hidden /> : <MicOff size={15} aria-hidden />}
    </button>
  );
}

/** Live words while speaking (muted, fading), else the last thing heard. */
function Words() {
  const partial = useJarvis(j => j.partial);
  const heardText = useJarvis(j => j.heard);
  const text = partial || heardText;
  if (!text) return <span className={s.words} />;
  return (
    <span className={s.words} data-live={partial ? '' : undefined} title={text}>
      <span key={partial ? 'live' : text} className={s.wordsIn}>{text}</span>
    </span>
  );
}

function StatusDot() {
  const smart = useJarvis(j => j.smart);
  const label = smart ? 'Smart' : 'Basic';
  return <span className={s.dot} data-smart={smart || undefined} role="img" aria-label={label} title={label} />;
}

function VoiceOut() {
  const on = useJarvis(j => j.voiceOut);
  const flip = () => {
    if (on) stopSpeaking();
    useJarvis.getState().set({ voiceOut: !on });
  };
  return (
    <button type="button" className={s.icon} onClick={flip} aria-pressed={on} title="Voice" aria-label="Spoken replies">
      {on ? <Volume2 size={14} aria-hidden /> : <VolumeX size={14} aria-hidden />}
    </button>
  );
}

function StepIcon({ status }: { status: ReasonStep['status'] }) {
  if (status === 'done') return <Check size={12} strokeWidth={2.5} className={s.ok} aria-hidden />;
  if (status === 'failed') return <X size={12} strokeWidth={2.5} className={s.bad} aria-hidden />;
  return <span className={s.doing} aria-hidden />;
}

const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** A step that only repeats the reply ("Walking" / "Walking.") is shown once, as the reply. */
const echoes = (step: ReasonStep, reply: string) => !!reply && norm(reply).startsWith(norm(step.text));

function Steps({ max }: { max: number }) {
  const steps = useJarvis(j => j.steps);
  const reply = useJarvis(j => j.reply);
  const shown = steps.filter(st => !echoes(st, reply)).slice(-max);
  if (!shown.length) return null;
  return (
    <ul className={s.steps} aria-label="Steps">
      {shown.map(st => (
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
  return (
    <p className={s.reply} data-error={(!reply && error) || failed ? '' : undefined} aria-live="polite">{text}</p>
  );
}

function Latency() {
  const route = useJarvis(j => j.route);
  const total = useJarvis(j => j.latency.total);
  if (!route) return null;
  return <span className={s.lat} data-testid="jarvis-latency">{route} · {total != null ? `${Math.round(total)} ms` : '…'}</span>;
}

/** Walk view: steps and reply only, above the walk chips; fades out once the pilot has been quiet a while. */
function WalkPill() {
  const reply = useJarvis(j => j.reply);
  const steps = useJarvis(j => j.steps);
  const phase = useJarvis(j => j.phase);
  const bottom = useAnchor(pickWalk, 16, true);
  const [quiet, setQuiet] = useState(false);
  useEffect(() => {
    setQuiet(false);
    if (phase !== 'idle') return;
    const id = window.setTimeout(() => setQuiet(true), 8000);
    return () => window.clearTimeout(id);
  }, [reply, steps, phase]);
  if (quiet || (!reply && !steps.length)) return null;
  return (
    <section className={s.walk} style={{ bottom }} data-chrome aria-label="Pilot">
      <Steps max={3} />
      <Reply />
    </section>
  );
}
