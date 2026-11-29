import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type RefObject } from 'react';
import {
  AlignHorizontalSpaceAround, Box, ChevronRight, Download, Eye, Factory, FileImage, Footprints, Globe, LayoutTemplate,
  Map as MapIcon, MapPin, Mic, Moon, Package, Play, Plus, Presentation, Save, ScanEye, Sparkles, Square, Sun, Undo2,
  Waypoints, Wind, type LucideIcon,
} from 'lucide-react';
import { useStore } from '../core/store';
import type { Project, ViewMode } from '../core/types';
import { siteExamples } from '../ai/siteParse';
import { suggest, type Suggestion } from '../ai/commands';
import { runPlace } from '../ai/runCommand';
import { bottleneck } from '../analysis/station';
import { heard as hear, useJarvis, type Turn } from '../jarvis/contract';
import { startJarvis } from '../jarvis/index';
import { MODE_LINE, Progress, Steps, StopButton, useBusy, useMode, type ShownStep } from '../jarvis/ui/Captions';
import { useCamSpot } from '../jarvis/ui/camSpot';
import CloseButton from './CloseButton';
import { useHandoff, clearHandoff, useAskCard } from './handoff';
import { Alternatives, cycle, offer, plan, useOffers } from './Alternatives';
import s from './Assistant.module.css';

// The conversation with the pilot, opened with / (or Ask) beside his cam. Typed and spoken requests go to the same
// pilot and land in the same scrollback: what was asked, the steps he took, his answer. A long job shows a bar,
// Stop ends whatever is running, and the header says honestly what he is doing or what still works offline.

const GAP = 12;
const EDGE = 16;
/** Fallback anchor when the cam has not reported where it is. */
const AVATAR = 56;
const MAX_H = 480;
/** Steps kept in view while a request runs; earlier ones fold behind a toggle. */
const LIVE_STEPS = 5;

/** Three requests that show the range when the conversation is empty: a bulk build, a site change, a question. */
function examples(p: Project, view: ViewMode, smart: boolean): string[] {
  const site = p.buildings?.length ? siteExamples(p) : [];
  const change = site.find(q => q.startsWith('Move')) ?? site[0];
  let list: (string | undefined)[];
  if ((view === 'site' || view === 'world') && site.length) {
    const parking = p.site.elements.some(e => e.kind === 'parking');
    list = [smart ? (parking ? 'Fill the parking with cars' : 'Add a row of three warehouses') : site[0], change, smart ? 'Which building is busiest?' : 'Where is the bottleneck?'];
  } else {
    const bn = bottleneck(p);
    const it = bn ? p.items.find(i => i.id === bn.itemId) : undefined;
    list = [
      smart ? 'Add two rows of 8 workbenches' : 'Place 6 workbenches along the north wall',
      change ?? 'Plan view',
      smart && it ? `Why is ${it.label || it.name} slow?` : 'Where is the bottleneck?',
    ];
  }
  return list.filter((q, k, all): q is string => !!q && all.indexOf(q) === k);
}

const ICONS: Record<string, LucideIcon> = {
  plan: MapIcon, orbit: Box, walk: Footprints, site: MapPin, world: Globe, lens: Eye, sim: Play, sun: Sun, wind: Wind,
  presets: LayoutTemplate, flow: Waypoints, tidy: AlignHorizontalSpaceAround, export: Download, version: Save, theme: Moon,
  xray: ScanEye, present: Presentation, import: FileImage, add: Plus, undo: Undo2, building: Factory, room: Square, item: Package,
};

// ---------------------------------------------------------------- undo per request

/** Undo depth when each request began, by the user turn that started it. */
const marks = new Map<string, number>();
useJarvis.subscribe((j, prev) => {
  if (j.turns === prev.turns) return;
  const ids = new Set(j.turns.map(t => t.id));
  for (const t of j.turns) if (t.role === 'user' && !marks.has(t.id)) marks.set(t.id, useStore.getState().past.length);
  for (const id of marks.keys()) if (!ids.has(id)) marks.delete(id);
});

/** Hand a typed request to the pilot, as soon as his core has loaded. The last answer clears so it cannot pass for this one's. */
function ask(text: string, tries = 0) {
  startJarvis();
  useJarvis.getState().set({ heard: '', reply: '' });
  hear(text, true, { silent: true });
  if (useJarvis.getState().heard) return;
  if (tries < 20) window.setTimeout(() => ask(text, tries + 1), 150);
  else useStore.getState().set({ toast: 'Pilot unavailable' });
}

// ---------------------------------------------------------------- where the panel fits

const isPilot = (el: Element) => el.matches('.stage, .nav-scrim, .toast, [data-pilot]');
/** Chrome whose top sits this close above the panel's bottom edge counts as below it (the walk chips): lift over it. */
const LIFT = 160;

/** Visible chrome in the panel's columns; pass-through wrappers are opened up so only their visible parts count. */
function inColumns(left: number, right: number): DOMRect[] {
  const out: DOMRect[] = [];
  const visit = (el: Element, depth: number) => {
    if (isPilot(el)) return;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return;
    const r = el.getBoundingClientRect();
    const empty = r.width <= 0 || r.height <= 0;
    if ((empty || cs.pointerEvents === 'none') && el.children.length && depth < 4) {
      for (const c of Array.from(el.children)) visit(c, depth + 1);
      return;
    }
    if (empty || r.width * r.height > innerWidth * innerHeight * 0.4) return;
    if (r.right > left - GAP && r.left < right + GAP) out.push(r);
  };
  for (const c of Array.from(document.querySelector('.app')?.children ?? [])) visit(c, 0);
  return out;
}

/**
 * The panel's bottom (lifted over anything low in its columns) and the tallest it may grow upward from there
 * without covering other chrome.
 */
function useFit(ref: RefObject<HTMLElement | null>, anchor: number): { bottom: number; room: number } {
  const [fit, setFit] = useState({ bottom: anchor, room: MAX_H });
  useEffect(() => {
    const tick = () => {
      const r = ref.current?.getBoundingClientRect();
      if (!r) return;
      const boxes = inColumns(r.left, r.right);
      let floor = innerHeight - anchor;
      for (let lifted = true, k = 0; lifted && k < 4; k++) {
        lifted = false;
        for (const o of boxes) if (o.top < floor + GAP && o.top > floor - LIFT && o.bottom > floor - GAP) { floor = o.top - GAP; lifted = true; }
      }
      let ceil = EDGE;
      for (const o of boxes) if (o.bottom <= floor) ceil = Math.max(ceil, o.bottom + GAP);
      const next = { bottom: Math.round(innerHeight - floor), room: Math.min(MAX_H, Math.max(0, Math.floor(floor - ceil))) };
      setFit(prev => (prev.bottom === next.bottom && prev.room === next.room ? prev : next));
    };
    tick();
    const id = window.setInterval(tick, 300);
    window.addEventListener('resize', tick);
    return () => { window.clearInterval(id); window.removeEventListener('resize', tick); };
  }, [ref, anchor]);
  return fit;
}

// ---------------------------------------------------------------- panel

export default function Assistant() {
  const open = useStore(st => st.started && st.modal === 'assistant');
  return open ? <Conversation /> : null;
}

const close = () => useStore.getState().set({ modal: 'none' });

function Conversation() {
  const project = useStore(st => st.project);
  const view = useStore(st => st.view);
  const theme = useStore(st => st.theme);
  const turns = useJarvis(j => j.turns);
  const offers = useOffers(st => st.byTurn);
  const phase = useJarvis(j => j.phase);
  const partial = useJarvis(j => j.partial);
  const smart = useJarvis(j => j.smart);
  const busy = useBusy();
  const mode = useMode();
  const spot = useCamSpot(c => c.spot);
  const [text, setText] = useState(() => {
    const t = useHandoff.getState().assistantText ?? '';
    if (t) clearHandoff('assistantText');
    return t;
  });
  // The suggestion chosen with the arrow keys; Enter sends it. The pointer only highlights (a click picks), so
  // Enter always sends what was typed unless the user moved the selection on purpose.
  const [sel, setSel] = useState(-1);
  const [hover, setHover] = useState(-1);
  const root = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const log = useRef<HTMLOListElement>(null);
  const pinned = useRef(true);

  const right = spot ? spot.right + spot.size + GAP : EDGE + AVATAR + GAP;
  const anchor = spot ? spot.bottom + (spot.avatar ? 8 : Math.round(spot.size * 0.4)) : 64;
  const { bottom, room } = useFit(root, anchor);

  const suggestions = useMemo<Suggestion[]>(
    () => (text.trim() ? suggest(text, project, { view, theme }) : []),
    [text, project, view, theme],
  );
  useEffect(() => { setSel(-1); setHover(-1); }, [text]);
  const empty = !turns.length && !busy && !partial;
  const tries = useMemo(() => (empty ? examples(project, view, smart) : []), [empty, project, view, smart]);

  // The cam's caption bubble stands down while the conversation shows the same work.
  useEffect(() => {
    useAskCard.setState({ on: true });
    input.current?.focus();
    return () => {
      useAskCard.setState({ on: false });
      if (root.current?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
    };
  }, []);

  // A press anywhere outside the pilot closes it, and so does walking (the keys are needed to move).
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (t?.closest?.('[data-pilot], [aria-keyshortcuts="/"]')) return;
      close();
    };
    window.addEventListener('pointerdown', down, true);
    return () => window.removeEventListener('pointerdown', down, true);
  }, []);
  const startView = useRef(view);
  useEffect(() => { if (view === 'walk' && startView.current !== 'walk') close(); }, [view]);

  // Follow the newest line unless the user has scrolled back to read.
  useLayoutEffect(() => {
    const el = log.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  });
  const onScroll = () => {
    const el = log.current;
    if (el) pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  };

  const send = (q: string) => {
    const query = q.trim();
    if (!query) return;
    setText('');
    setSel(-1);
    pinned.current = true;
    input.current?.focus();
    // A layout request the planner can place comes back as alternatives to pick from; the rest go to the pilot.
    plan(query).then(planned => (planned ? offer(planned) : ask(query)), () => ask(query));
  };

  const pick = (sg: Suggestion) => {
    if (!sg.place) { send(sg.phrase); return; }
    runPlace(sg.place);
    setText('');
    input.current?.focus();
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const sg = sel >= 0 ? suggestions[sel] : undefined;
    if (sg) pick(sg); else send(text);
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (suggestions.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = suggestions.length;
        setSel(i => (e.key === 'ArrowDown' ? (i + 1) % n : i <= 0 ? n - 1 : i - 1));
      } else if (e.key === 'Tab' && !e.shiftKey) {
        e.preventDefault();
        const sg = suggestions[Math.max(0, sel)];
        setText(sg.place ? `Go to ${sg.label}` : sg.phrase);
      }
      return;
    }
    // On an empty line the arrows walk the latest request's alternatives, if it has any on show.
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !text && lastPilot > lastUser
      && cycle(turns[lastPilot].id, e.key === 'ArrowDown' ? 1 : -1)) {
      e.preventDefault();
      return;
    }
    // Up on an empty line brings back the last thing typed.
    if (e.key === 'ArrowUp' && !text) {
      const last = [...turns].reverse().find(t => t.role === 'user' && t.typed);
      if (last) { e.preventDefault(); setText(last.text); }
    }
  };

  const live = phase === 'listening' && partial;
  const lastUser = turns.findLastIndex(t => t.role === 'user');
  const lastPilot = turns.findLastIndex(t => t.role === 'pilot');
  const answered = lastPilot > lastUser && (turns[lastPilot].steps.length > 0 || !!turns[lastPilot].text);
  // What still works when the model is out of reach; "Listening" only when the folded cam cannot say it.
  const notice = mode !== 'smart' ? MODE_LINE[mode] : phase === 'listening' && spot?.avatar ? 'Listening' : '';
  const listId = 'ask-suggestions';

  return (
    <section ref={root} className={s.panel} data-pilot role="dialog" aria-label="Pilot conversation" aria-busy={busy}
      style={{ right, bottom, maxHeight: room, ['--right' as string]: `${right}px` }}>
      {notice && <p className={s.notice}>{notice}</p>}

      {empty ? (
        <div className={s.examples} role="group" aria-label="Examples">
          {tries.map(q => <button key={q} type="button" className={s.example} onClick={() => send(q)}>{q}</button>)}
        </div>
      ) : (
        <ol ref={log} className={s.log} aria-label="Conversation" onScroll={onScroll}>
          {turns.map((t, k) => {
            if (t.role === 'user') return <UserLine key={t.id} turn={t} />;
            const latest = k === lastPilot && lastPilot > lastUser;
            const asked = turns.slice(0, k).findLast(u => u.role === 'user');
            if (offers[t.id]) return <OfferLine key={t.id} turn={t} latest={latest} asked={asked} onSend={send} />;
            // A pilot line opens with the request and fills as he works.
            if (latest && busy && !t.text && !t.steps.length) return null;
            return <PilotLine key={t.id} turn={t} latest={latest} running={busy && latest} asked={asked} onSend={send} />;
          })}
          {live && <li className={s.user} data-live=""><p className={s.userText}><span className="sr-only">Hearing: </span>{partial}</p></li>}
          {busy && !answered && (
            <li className={s.pilot}>
              <span className="sr-only">Pilot: </span>
              <Steps steps={[{ text: phase === 'acting' ? 'Working' : 'Thinking', status: 'doing' }]} />
              <Progress />
            </li>
          )}
        </ol>
      )}

      <form className={s.form} onSubmit={submit}>
        {suggestions.length > 0 && (
          <ul className={s.list} id={listId} role="listbox" aria-label="Suggestions">
            {suggestions.map((sg, k) => {
              const Icon = ICONS[sg.icon] ?? Sparkles;
              return (
                <li key={sg.key} id={`${listId}-${k}`} role="option" aria-selected={k === sel}
                  className={`${s.row} ${k === sel || k === hover ? s.rowOn : ''}`}
                  onMouseEnter={() => setHover(k)} onMouseLeave={() => setHover(-1)} onMouseDown={e => e.preventDefault()} onClick={() => pick(sg)}>
                  <span className={s.rowIcon}><Icon size={14} aria-hidden /></span>
                  <span className={s.rowLabel}>{sg.label}</span>
                  {sg.hint && <span className={s.rowHint}>{sg.hint}</span>}
                </li>
              );
            })}
          </ul>
        )}
        <input
          ref={input}
          className={s.input}
          value={text}
          onChange={e => setText(e.target.value)}
          onKeyDown={onKey}
          placeholder="Ask the pilot…"
          aria-label="Ask the pilot"
          role="combobox"
          aria-expanded={suggestions.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={sel >= 0 && suggestions[sel] ? `${listId}-${sel}` : undefined}
          spellCheck={false}
          autoComplete="off"
        />
        <StopButton className={s.stop} after={() => input.current?.focus()} />
        <CloseButton onClick={close} />
      </form>
    </section>
  );
}

function UserLine({ turn }: { turn: Turn }) {
  return (
    <li className={s.user}>
      <p className={s.userText}>
        <span className="sr-only">{turn.typed ? 'You: ' : 'You said: '}</span>
        {!turn.typed && <Mic size={11} className={s.said} aria-hidden />}
        {turn.text}
      </p>
    </li>
  );
}

const TRY = /\s*Try:\s*(.+)$/;
const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** What the pilot did and said for one request. Finished turns keep only failed steps in view. */
function PilotLine({ turn, latest, running, asked, onSend }: {
  turn: Turn; latest: boolean; running: boolean; asked?: Turn; onSend: (q: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const m = TRY.exec(turn.text);
  const reply = m ? turn.text.slice(0, m.index) : turn.text;
  const near = m ? m[1].split(' · ').map(q => q.trim()).filter(Boolean).slice(0, 3) : [];
  // A step that only repeats the answer is shown once, as the answer.
  const steps: ShownStep[] = turn.steps.filter(st => !(reply && norm(reply).startsWith(norm(st.text))));
  // A stopped request folds everything (its cut-off step is not a failure); a finished one keeps failures in view.
  const stopped = !reply && !running;
  const folded = running ? steps.slice(-LIVE_STEPS) : stopped ? [] : steps.filter(st => st.status === 'failed');
  const extra = steps.length - folded.length;
  // Routine steps behind a finished answer earn a row only when there are several.
  const toggle = running || stopped ? extra > 0 : extra > 2;
  const failed = !!reply && turn.steps.some(st => st.status === 'failed') && !turn.steps.some(st => st.status === 'done');
  return (
    <li className={s.pilot}>
      <span className="sr-only">Pilot: </span>
      {toggle && (
        <button type="button" className={s.more} aria-expanded={open} onClick={() => setOpen(o => !o)}>
          <ChevronRight size={12} strokeWidth={2.4} aria-hidden />{extra === 1 ? '1 step' : `${extra} steps`}
        </button>
      )}
      <Steps steps={open ? steps : folded} />
      {running && <Progress />}
      {reply && <p className={s.reply} data-error={failed || undefined}>{reply}</p>}
      {/* Every finished request ends in words; one that ended without them was stopped. */}
      {stopped && <p className={s.stopped}>Stopped</p>}
      {latest && !running && <Follow asked={asked} near={near} onSend={onSend} />}
    </li>
  );
}

/** A layout request answered with alternatives to pick from; once one is applied, one undo takes it back. */
function OfferLine({ turn, latest, asked, onSend }: { turn: Turn; latest: boolean; asked?: Turn; onSend: (q: string) => void }) {
  const applied = useOffers(st => st.byTurn[turn.id]?.applied);
  return (
    <li className={s.pilot}>
      <span className="sr-only">Pilot: </span>
      <Alternatives turn={turn.id} latest={latest} onReplan={onSend} />
      {latest && applied && <Follow key={applied} asked={asked} near={[]} onSend={onSend} />}
    </li>
  );
}

/** After the latest answer: nearby commands, a retry when the line failed, and one undo for everything it changed. */
function Follow({ asked, near, onSend }: { asked?: Turn; near: string[]; onSend: (q: string) => void }) {
  const error = useJarvis(j => j.error);
  const route = useJarvis(j => j.route);
  const smart = useJarvis(j => j.smart);
  const depth = useStore(st => st.past.length);
  const top = useStore(st => st.past[st.past.length - 1]);
  const [end] = useState(() => useStore.getState().past[useStore.getState().past.length - 1]);
  const mark = asked ? marks.get(asked.id) : undefined;
  // Undo only while nothing else has changed the layout since the request finished.
  const undoable = mark !== undefined && depth > mark && top === end;
  const retry = !!asked && !!error && route !== 'brain' && smart;
  if (!near.length && !retry && !undoable) return null;
  const undo = () => {
    for (let k = useStore.getState().past.length; k > (mark ?? k); k--) useStore.getState().undo();
  };
  return (
    <div className={s.acts}>
      {retry && <button type="button" className={s.chip} onClick={() => onSend(asked!.text)}>Retry</button>}
      {near.map(q => <button key={q} type="button" className={s.chip} onClick={() => onSend(q)}>{q}</button>)}
      {undoable && <button type="button" className={s.chip} onClick={undo}><Undo2 size={12} aria-hidden />Undo</button>}
    </div>
  );
}
