import { Component, Suspense, lazy, useEffect, useId, useRef, useState, type ComponentType, type ReactNode, type PointerEvent as ReactPointerEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { Mic, MicOff, Volume2, VolumeX, X } from 'lucide-react';
import { useStore } from '../../core/store';
import { stopSpeaking, useJarvis } from '../contract';
import { currentVoice, loadVoice, onVoice, startJarvis, startVoiceNow, type VoiceModule } from '../index';
import { Announcer, Bubble, MODE_LINE, WalkPill, useMode } from './Captions';
import { useCamSpot } from './camSpot';
import Helmet from './Helmet';
import Meter from './Meter';
import { useSpot } from './place';
import s from './JarvisPanel.module.css';

// The pilot's cam: a talking bust in the bottom-right corner of the stage, with his speech bubble to its left.
// Hold V (or hold the cam) to talk; / opens the conversation beside it to type. The X folds it to a round avatar;
// a tap on the avatar or holding V brings it back. It also folds when there is no room, and in walk view (where the
// pilot walks in the world and his words show as a pill above the walk chips). A small "Hold V" hint shows until
// the first time he is spoken to.

type CamProps = { width: number; height: number };
type PilotModule = { PilotCam?: ComponentType<CamProps>; PilotCorner?: ComponentType<CamProps> };
const pilotLoader = Object.values(import.meta.glob<PilotModule>('../pilot/index.ts'))[0];

function Placeholder({ width, height }: CamProps) {
  return <div className={s.placeholder} style={{ width, height }}><Helmet size={Math.round(width * 0.3)} /></div>;
}

// The bust when it exists, else the full figure, else the helmet.
const Bust = lazy(async () => {
  try {
    const m = pilotLoader ? await pilotLoader() : null;
    return { default: m?.PilotCam ?? m?.PilotCorner ?? Placeholder };
  } catch (e) {
    console.warn('[Jarvis] pilot unavailable', e);
    return { default: Placeholder };
  }
});

/** A bust that throws while drawing falls back to the helmet; the cam itself keeps working. */
class Guard extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(e: unknown) { console.warn('[Jarvis] pilot view failed', e); }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

const PREF = 'sveaflow.jarvis.panel';
const HINT_PREF = 'sveaflow.jarvis.hint';
const HOLD_MS = 350;
const KEY = 'V';

function readOpen(): boolean {
  try { return localStorage.getItem(PREF) !== 'closed'; } catch { return true; }
}
function writeOpen(open: boolean) {
  try { localStorage.setItem(PREF, open ? 'open' : 'closed'); } catch { /* storage unavailable */ }
}

function readHint(): boolean {
  try { return localStorage.getItem(HINT_PREF) !== 'done'; } catch { return true; }
}

function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => window.innerWidth < 760);
  useEffect(() => {
    const on = () => setNarrow(window.innerWidth < 760);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return narrow;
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

type VoiceSnapshot = { listening?: unknown; level?: unknown; held?: unknown };
type VoiceStore = { getState?: () => VoiceSnapshot; subscribe?: (f: (st: VoiceSnapshot) => void) => () => void };
const voiceStore = (voice: VoiceModule | null) => voice?.useVoice as unknown as VoiceStore | undefined;

/** The microphone is capturing a command (push-to-talk held, or the wake word heard). */
function useListening(voice: VoiceModule | null): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const st = voiceStore(voice);
    if (!st?.getState || !st.subscribe) return;
    const read = (v: VoiceSnapshot | undefined) => setOn(v?.listening === true);
    read(st.getState());
    return st.subscribe(read);
  }, [voice]);
  return on;
}

/** Runs `f` each time hold-to-talk goes down (V or a press on the cam). */
function useOnHold(voice: VoiceModule | null, f: () => void) {
  const cb = useRef(f);
  cb.current = f;
  useEffect(() => {
    const st = voiceStore(voice);
    if (!st?.subscribe) return;
    let was = st.getState?.()?.held === true;
    return st.subscribe(v => {
      const now = v?.held === true;
      if (now && !was) cb.current();
      was = now;
    });
  }, [voice]);
}

const micLevel = (voice: VoiceModule | null) => () => {
  const v = voiceStore(voice)?.getState?.()?.level;
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
};

async function talk(down: boolean) {
  const m = await startVoiceNow();
  try { await m?.pushToTalk?.(down); } catch (e) { console.warn('[Jarvis] mic', e); }
}

/**
 * Press handling. Without `onTap`: listening starts on press, stops on release after a hold, and a short press
 * latches it on until the next press. With `onTap`: a short press taps, a hold talks until release.
 */
function usePress(usable: boolean, listening: boolean, onTap?: () => void) {
  const downAt = useRef(0);
  const latched = useRef(false);
  const holding = useRef(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const onPointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || (!onTap && !usable)) return;
    e.preventDefault();
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
    if (onTap) {
      downAt.current = performance.now();
      if (usable) timer.current = window.setTimeout(() => {
        holding.current = true;
        if (useJarvis.getState().phase === 'speaking') stopSpeaking();
        void talk(true);
      }, HOLD_MS);
      return;
    }
    if (useJarvis.getState().phase === 'speaking') stopSpeaking();
    if (latched.current && listening) { latched.current = false; downAt.current = 0; void talk(false); return; }
    downAt.current = performance.now();
    void talk(true);
  };
  const release = (cancelled: boolean) => {
    window.clearTimeout(timer.current);
    if (!downAt.current) return;
    const held = performance.now() - downAt.current;
    downAt.current = 0;
    if (onTap) {
      if (holding.current) { holding.current = false; void talk(false); } else if (!cancelled) onTap();
      return;
    }
    if (held > HOLD_MS || cancelled) { latched.current = false; void talk(false); } else latched.current = true;
  };
  // Keyboard activation (Enter/Space) arrives as a click with no pointer.
  const onClick = (e: ReactMouseEvent<HTMLButtonElement>) => {
    if (e.detail !== 0) return;
    if (onTap) { onTap(); return; }
    if (!usable) return;
    latched.current = !listening;
    void talk(!listening);
  };
  return { onPointerDown, onPointerUp: () => release(false), onPointerCancel: () => release(true), onClick };
}

export default function JarvisPanel() {
  const started = useStore(st => st.started);
  const view = useStore(st => st.view);
  useEffect(() => { startJarvis(); }, []);
  if (!started) return null;
  const walk = view === 'walk';
  return <>{walk && <WalkPill />}<Cam walk={walk} /></>;
}

type Live = 'listen' | 'speak' | 'busy' | undefined;

const LIVE_LABEL: Record<NonNullable<Live>, string> = { listen: 'Listening', speak: 'Speaking', busy: 'Thinking' };
const liveLabel = (live: NonNullable<Live>, acting: boolean) => (live === 'busy' && acting ? 'Working' : LIVE_LABEL[live]);

function Cam({ walk }: { walk: boolean }) {
  const [open, setOpen] = useState(readOpen);
  const [hint, setHint] = useState(readHint);
  const narrow = useNarrow();
  const spot = useSpot(walk || narrow || !open, !walk);
  const voice = useVoiceModule();
  const heard = useListening(voice);
  const phase = useJarvis(j => j.phase);
  const listening = heard || phase === 'listening';
  const live: Live = listening ? 'listen' : phase === 'speaking' ? 'speak' : phase === 'idle' ? undefined : 'busy';
  const usable = !!voice?.pushToTalk;
  const toggle = (next: boolean) => { setOpen(next); writeOpen(next); };
  // Talking to him brings the cam back and retires the key hint.
  useOnHold(voice, () => {
    if (!open) toggle(true);
    if (hint) { setHint(false); try { localStorage.setItem(HINT_PREF, 'done'); } catch { /* storage unavailable */ } }
  });
  // The conversation opens beside the cam wherever it sits.
  useEffect(() => { useCamSpot.setState({ spot }); }, [spot]);
  useEffect(() => () => useCamSpot.setState({ spot: null }), []);
  const style = { right: spot.right, bottom: spot.bottom, ['--cam' as string]: `${spot.size}px` };
  const showHint = hint && usable && !live;

  if (spot.avatar) {
    const Tag = walk ? 'div' : 'section';
    return (
      <Tag className={s.cam} style={style} data-avatar="" data-chrome data-pilot aria-label={walk ? undefined : 'Pilot'}>
        <Avatar usable={usable} listening={listening} live={live} hint={showHint} expand={!walk && !narrow && !open ? () => toggle(true) : undefined} />
        {!walk && <Bubble />}
        <Announcer />
      </Tag>
    );
  }

  const inner = spot.size - 2;
  return (
    <section className={s.cam} style={style} data-chrome data-pilot aria-label="Pilot">
      <div className={s.card} data-state={live}>
        <div className={s.bust} aria-hidden>
          <Guard fallback={<Placeholder width={inner} height={inner} />}>
            <Suspense fallback={<Placeholder width={inner} height={inner} />}>
              <Bust width={inner} height={inner} />
            </Suspense>
          </Guard>
        </div>
        <TalkSurface usable={usable} listening={listening} live={live} hint={showHint} mode={listening ? 'mic' : phase === 'speaking' ? 'speech' : 'off'} level={micLevel(voice)} />
        <div className={s.tools}>
          <VoiceOut />
          <button type="button" className={s.tool} onClick={() => toggle(false)} title="Hide" aria-label="Hide pilot">
            <X size={15} strokeWidth={2.2} aria-hidden />
          </button>
        </div>
      </div>
      <Bubble />
      <Announcer />
    </section>
  );
}

/** The whole cam is the talk button: mic badge top left, name tag with level bars bottom left. */
function TalkSurface({ usable, listening, live, hint, mode, level }: {
  usable: boolean; listening: boolean; live: Live; hint: boolean; mode: 'off' | 'mic' | 'speech'; level: () => number;
}) {
  const press = usePress(usable, listening);
  const reach = useMode();
  const acting = useJarvis(j => j.phase === 'acting');
  const statusId = useId();
  const limited = reach === 'smart' ? undefined : MODE_LINE[reach];
  return (
    <button type="button" className={s.talk} disabled={!usable} {...press}
      aria-pressed={listening} aria-label={listening ? 'Stop listening' : 'Talk'} aria-describedby={limited ? statusId : undefined}
      title={usable ? `Hold ${KEY} to talk, / to type` : 'No mic · / to type'}>
      <span className={s.badge} data-on={listening || undefined} data-off={usable ? undefined : ''} title={limited}>
        {usable ? <Mic size={13} aria-hidden /> : <MicOff size={13} aria-hidden />}
        {limited && <i className={s.status} />}
      </span>
      {limited && <span id={statusId} className="sr-only">{limited}</span>}
      <span className={s.tag} data-state={live}>
        {!live && <i className={s.live} />}
        {live ? liveLabel(live, acting) : 'Pilot'}
        {mode !== 'off' && <Meter mode={mode} mic={level} />}
        {hint && <span className={s.hint} aria-hidden>Hold <kbd className="kbd">{KEY}</kbd></span>}
      </span>
    </button>
  );
}

/** Folded cam: tap to unfold (when it can), hold to talk; pulses while he speaks. */
function Avatar({ usable, listening, live, hint, expand }: { usable: boolean; listening: boolean; live: Live; hint: boolean; expand?: () => void }) {
  const press = usePress(usable, listening, expand);
  const label = expand ? 'Show pilot' : listening ? 'Stop listening' : 'Talk';
  return (
    <button type="button" className={s.avatar} data-state={live} disabled={!expand && !usable} {...press}
      aria-pressed={expand ? undefined : listening} aria-label={label} title={`Hold ${KEY}`}>
      <Helmet size={26} />
      {hint && <kbd className={`kbd ${s.avatarKey}`} aria-hidden>{KEY}</kbd>}
    </button>
  );
}

function VoiceOut() {
  const on = useJarvis(j => j.voiceOut);
  const flip = () => {
    if (on) stopSpeaking();
    useJarvis.getState().set({ voiceOut: !on });
  };
  return (
    <button type="button" className={s.tool} onClick={flip} aria-pressed={on} title="Voice" aria-label="Spoken replies">
      {on ? <Volume2 size={14} aria-hidden /> : <VolumeX size={14} aria-hidden />}
    </button>
  );
}
