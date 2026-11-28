import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  AlignHorizontalSpaceAround, ArrowDown, ArrowUp, Box, Check, Download, Eye, Factory, FileImage, Footprints, Globe,
  LayoutTemplate, LoaderCircle, Map as MapIcon, MapPin, Moon, Package, Play, Plus, Presentation, Save, ScanEye, Sparkles, Square, Sun,
  TriangleAlert, Undo2, Waypoints, Wind, X, type LucideIcon,
} from 'lucide-react';
import { useStore } from '../core/store';
import type { Id, Project } from '../core/types';
import type { Place } from '../nav/place';
import { getProvider } from '../ai/provider';
import { propose, type PlanProposal, type PlanResult } from '../ai/planner';
import { siteExamples } from '../ai/siteParse';
import { closest, parseAppCommand, suggest, type AppCommand, type Suggestion } from '../ai/commands';
import { runAppCommand, runPlace, type Ran } from '../ai/runCommand';
import { useEnvStore } from '../env/envStore';
import { bottleneck } from '../analysis/station';
import { parseCommand } from '../ai/parse';
import { heard as hear, useJarvis } from '../jarvis/contract';
import { startJarvis } from '../jarvis/index';
import { classify } from '../jarvis/core/classify';
import { isQuestion } from '../jarvis/core/text';
import Helmet from '../jarvis/ui/Helmet';
import { Steps } from '../jarvis/ui/Captions';
import CloseButton from './CloseButton';
import { useHandoff, clearHandoff, useAskCard } from './handoff';
import s from './Assistant.module.css';

/**
 * Examples that show the range: placing with judgement, questions, simulation, views and tidying.
 * Without the model only the questions the pilot answers on the spot are offered.
 */
function hallExamples(p: Project, smart: boolean): string[] {
  const bn = bottleneck(p);
  const it = bn ? p.items.find(i => i.id === bn.itemId) : undefined;
  // With nothing selected "this room" has no meaning: name a room that can actually be tidied.
  const tidy = p.zones
    .filter(z => z.kind !== 'corridor' && z.polygon.length >= 3)
    .map(z => `Tidy ${z.name}`)
    .find(q => propose(parseCommand(q, p, { view: 'orbit' }), p, { selection: [] }).proposals.some(pr => pr.feasible && pr.ops.length));
  return [
    'Fit a small jig near storage',
    'Add 3 racks along a wall',
    !smart ? 'Where is the bottleneck?' : it ? `Why is ${it.label || it.name} slow?` : 'What slows this hall?',
    'Play a day at 2x demand',
    tidy ?? 'Plan view',
  ];
}

/** The pilot answers a few questions without the model (score, bottleneck, weather, problems). */
function answersOffline(q: string): boolean {
  const st = useStore.getState();
  const d = classify(q, st.project, { view: st.view, theme: st.theme });
  return d.route === 'reflex' && d.acts.every(a => a.kind === 'ask');
}

const OFF_LINE = 'Offline. Basic commands only.';

/**
 * Requests the single-item planner cannot do justice to go straight to the pilot: questions, several items
 * ("3 racks", "two benches"), layouts (row, grid, along a wall) and chained steps.
 */
const PILOT_FIRST = /\?\s*$|^(why|what|where|how|which|who|when|should|could|can|is|are|does|do)\b|\b([2-9]|\d{2,}|two|three|four|five|six|seven|eight|nine|ten|several|some|few|pair|couple)\s+(?!(m|cm|mm|metres?|meters?|deg|degrees?|x|times|percent)\b)[a-z]|\b(row|rows|grid|along|line up|each|every|then)\b/i;
export const wantsPilot = (q: string) => PILOT_FIRST.test(q.trim());

/** A request sent to the pilot from Ask: its text and the undo depth before it ran. */
type Asked = { text: string; mark: number; at: number };

const ICONS: Record<string, LucideIcon> = {
  plan: MapIcon, orbit: Box, walk: Footprints, site: MapPin, world: Globe, lens: Eye, sim: Play, sun: Sun, wind: Wind,
  presets: LayoutTemplate, flow: Waypoints, tidy: AlignHorizontalSpaceAround, export: Download, version: Save, theme: Moon,
  xray: ScanEye, present: Presentation, import: FileImage, add: Plus, undo: Undo2, building: Factory, room: Square, item: Package,
};

const CMD_ICON: Record<AppCommand['kind'], string> = {
  goto: 'site', view: 'orbit', lens: 'lens', sim: 'sim', env: 'sun', presets: 'presets', flows: 'flow', route: 'flow', export: 'export',
  version: 'version', theme: 'theme', xray: 'xray', undo: 'undo', redo: 'undo', present: 'present', importDrawing: 'import', newBuilding: 'add',
};

function iconOf(cmd: AppCommand): string {
  if (cmd.kind === 'goto') return cmd.place.kind === 'item' ? 'item' : cmd.place.kind === 'room' ? 'room' : cmd.place.kind === 'building' ? 'building' : cmd.place.kind;
  if (cmd.kind === 'view') return cmd.view === 'plan' ? 'plan' : cmd.view === 'walk' ? 'walk' : 'orbit';
  if (cmd.kind === 'env') return cmd.overlay === 'wind' || cmd.overlay === 'climate' ? 'wind' : 'sun';
  return CMD_ICON[cmd.kind];
}

type Tone = 'pass' | 'warn' | 'fail';
type Fact = { tone: Tone; text: string; Icon: typeof Check };

/** Site proposals already carry categorical checks; info lines stay out of the chips. */
function siteFacts(pr: PlanProposal): Fact[] {
  return pr.checks.filter(c => c.status !== 'info').slice(0, 4).map(c => ({
    tone: c.status as Tone,
    text: c.text,
    Icon: /^Shorter/.test(c.text) ? ArrowDown : /^Longer/.test(c.text) ? ArrowUp : c.status === 'pass' ? Check : c.status === 'warn' ? TriangleAlert : X,
  }));
}

/** Reduce a proposal's measured checks to a few categorical chips. */
function facts(pr: PlanProposal): Fact[] {
  if (pr.scale === 'site') return siteFacts(pr);
  const out: Fact[] = [];
  for (const c of pr.checks) {
    if (/^Corridor stays/.test(c.text)) out.push({ tone: 'pass', text: 'Corridor clear', Icon: Check });
    else if (/^Access zone clear/.test(c.text)) out.push({ tone: 'pass', text: 'Access OK', Icon: Check });
    else if (/^Access zone overlaps/.test(c.text)) out.push({ tone: 'warn', text: 'Access tight', Icon: TriangleAlert });
    else if (/^Blocks a material route/.test(c.text)) out.push({ tone: 'fail', text: 'Blocked', Icon: X });
    else if (/^Flow travel/.test(c.text)) out.push(c.status === 'pass'
      ? { tone: 'pass', text: 'Shorter flow', Icon: ArrowDown }
      : { tone: 'warn', text: 'Longer flow', Icon: ArrowUp });
    else if (c.status === 'fail') out.push({ tone: 'fail', text: 'Blocked', Icon: X });
  }
  if (!pr.feasible && !out.some(f => f.tone === 'fail')) out.push({ tone: 'fail', text: 'Blocked', Icon: X });
  return out.filter((f, k, all) => all.findIndex(g => g.text === f.text) === k).slice(0, 4);
}

const shortReason = (res: PlanResult, r: string) => (res.site ? r : /locked/i.test(r) ? 'Item is locked' : r.length > 60 ? "Doesn't fit here" : r);

/** A site proposal shown by applying its ops live; `base` is restored when the preview ends. */
type SitePreview = { id: string; base: Project; shown: Project; selection: Id[] };

/** `cur` was edited on top of a site preview: put back what the preview changed and the edit left alone. */
function withoutPreview(cur: Project, { base, shown }: SitePreview): Project {
  const shownById = new Map(shown.buildings.map(b => [b.id, b]));
  const baseById = new Map(base.buildings.map(b => [b.id, b]));
  const buildings = cur.buildings.flatMap(b => {
    if (shownById.get(b.id) !== b) return [b];
    const was = baseById.get(b.id);
    return was ? [was] : [];
  });
  return { ...cur, site: cur.site === shown.site ? base.site : cur.site, buildings };
}

type Done = { text: string; icon: string; fail?: boolean; at: number };

export default function Assistant() {
  const open = useStore(st => st.modal === 'assistant');
  return open ? <Palette /> : null;
}

function Palette() {
  const project = useStore(st => st.project);
  const view = useStore(st => st.view);
  const theme = useStore(st => st.theme);
  const set = useStore(st => st.set);
  const smart = useJarvis(j => j.smart);
  const atSite = view === 'site' || view === 'world';
  const [text, setText] = useState(() => {
    const t = useHandoff.getState().assistantText ?? '';
    if (t) clearHandoff('assistantText');
    return t;
  });
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ query: string; res: PlanResult; base: Project } | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [sel, setSel] = useState(-1);
  const [done, setDone] = useState<Done | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const ownsGhost = useRef(false);
  const sitePrev = useRef<SitePreview | null>(null);
  const planBase = useRef<Project | null>(null);
  const doneTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [asked, setAsked] = useState<Asked | null>(null);

  const stale = !!result && result.base !== project && sitePrev.current?.shown !== project;
  const proposals = (result?.res.proposals ?? []).slice(0, 3);
  const typing = !!text.trim() && (!result || text !== result.query);
  const suggestions = useMemo<Suggestion[]>(
    () => (typing ? suggest(text, project, { view, theme }) : []),
    [typing, text, project, view, theme],
  );
  useEffect(() => { setSel(-1); }, [text]);

  /** Put the project back as it was before a site preview, unless something else has changed it since. */
  const revertSite = () => {
    const sp = sitePrev.current;
    if (!sp) return;
    sitePrev.current = null;
    if (useStore.getState().project === sp.shown) useStore.setState({ project: sp.base, gestureBase: null, selection: sp.selection });
  };

  const previewSite = (pr: PlanProposal) => {
    const cur = sitePrev.current;
    if (cur?.id === pr.id && useStore.getState().project === cur.shown) return;
    revertSite();
    const st = useStore.getState();
    if (st.project !== planBase.current) return; // the layout changed: never preview ops planned for another state
    const base = st.project, selection = st.selection;
    st.preview(pr.ops);
    useStore.setState({ gestureBase: null });
    sitePrev.current = { id: pr.id, base, shown: useStore.getState().project, selection };
    if (pr.buildingId) useStore.getState().select([`b:${pr.buildingId}`]);
  };

  const preview = (pr: PlanProposal | null) => {
    const st = useStore.getState();
    if (pr?.scale === 'site') {
      if (ownsGhost.current) st.set({ ghost: null });
      ownsGhost.current = false;
      previewSite(pr);
      return;
    }
    revertSite();
    if (!pr) {
      if (ownsGhost.current) st.set({ ghost: null });
      ownsGhost.current = false;
      return;
    }
    st.set({ ghost: pr.ghostItems.length ? { items: pr.ghostItems, label: pr.title } : null });
    ownsGhost.current = pr.ghostItems.length > 0;
    if (pr.focusIds.length) st.select(pr.focusIds);
  };

  // Something else edits while a site proposal is on show (a drag on the stage, the pilot, undo): the proposal must
  // not ride along into the layout or the history. Its cards then read as stale.
  useEffect(() => useStore.subscribe((s, prev) => {
    const sp = sitePrev.current;
    if (!sp || s.project === sp.shown || (s.project === prev.project && s.gestureBase === prev.gestureBase)) return;
    sitePrev.current = null;
    const patch: Partial<Pick<typeof s, 'project' | 'past' | 'future' | 'gestureBase'>> = {};
    if (s.past[s.past.length - 1] === sp.shown) patch.past = [...s.past.slice(0, -1), sp.base];
    if (s.future[0] === sp.shown) patch.future = [sp.base, ...s.future.slice(1)];
    if (s.gestureBase === sp.shown) patch.gestureBase = sp.base;
    if (patch.past || patch.gestureBase) patch.project = withoutPreview(s.project, sp);
    if (Object.keys(patch).length) useStore.setState(patch);
  }), []);

  // Clear our preview when the palette closes.
  useEffect(() => () => {
    revertSite();
    if (ownsGhost.current) useStore.getState().set({ ghost: null });
    clearTimeout(doneTimer.current);
  }, []);

  useEffect(() => { input.current?.focus(); }, []);

  useEffect(() => {
    const onEsc = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); useStore.getState().set({ modal: 'none' }); } };
    window.addEventListener('keydown', onEsc, true);
    return () => window.removeEventListener('keydown', onEsc, true);
  }, []);

  const close = () => set({ modal: 'none' });

  const toast = (msg: string) => {
    useStore.getState().set({ toast: msg });
    setTimeout(() => { if (useStore.getState().toast === msg) useStore.getState().set({ toast: null }); }, 2600);
  };

  /** An instant command ran: confirm it in a chip (or a toast when the palette makes way), ready for the next one. */
  const finish = (ran: Ran, icon: string) => {
    setText('');
    setResult(null);
    setAsked(null);
    setActive(null);
    // The screen that opens confirms these on its own.
    if (ran.close && !ran.fail) { close(); return; }
    clearTimeout(doneTimer.current);
    setDone({ text: ran.chip, icon, fail: ran.fail, at: Date.now() });
    doneTimer.current = setTimeout(() => setDone(null), 2400);
    input.current?.focus();
  };

  const showResult = (query: string, res: PlanResult, base: Project) => {
    planBase.current = base;
    setAsked(null);
    setResult({ query, res, base });
    setDone(null);
    const first = res.proposals.find(p => p.feasible && p.ops.length) ?? res.proposals[0];
    setActive(first?.id ?? null);
    if (first) preview(first);
  };

  /**
   * Hand the request to the pilot (reflex, then the model). False when he cannot take it: not started, or
   * no model and not a question he answers on his own.
   */
  const askPilot = (query: string): boolean => {
    const j = useJarvis.getState();
    if (!j.enabled || (!j.smart && !answersOffline(query))) return false;
    startJarvis();
    j.set({ reply: '' });
    // Typed requests are answered on screen only; spoken ones keep his voice.
    hear(query, true, { silent: true });
    if (useJarvis.getState().heard !== query.trim()) return false;
    preview(null);
    setResult(null);
    setDone(null);
    setText('');
    setAsked({ text: query.trim(), mark: useStore.getState().past.length, at: Date.now() });
    return true;
  };

  const run = async (q: string, place?: Place) => {
    const query = q.trim();
    if ((!query && !place) || busy) return;
    setSel(-1);
    preview(null);
    if (place) { finish(runPlace(place), place.kind === 'item' ? 'item' : place.kind === 'room' ? 'room' : 'building'); return; }

    const st = useStore.getState();
    const cmd = parseAppCommand(query, st.project, { view: st.view, theme: st.theme });
    if (cmd) { finish(runAppCommand(cmd), iconOf(cmd)); return; }

    setBusy(true);
    try {
      const base = st.project;
      if (wantsPilot(query) && askPilot(query)) return;
      const intent = await getProvider().interpret(query, base, { view: st.view });
      // Anything the planner does not recognise goes straight to the pilot.
      if (intent.kind === 'unknown' && askPilot(query)) return;
      await new Promise(r => setTimeout(r, 16)); // let the spinner paint before a site search
      if (useStore.getState().project !== base) return;
      let res = propose(intent, base, { climate: useEnvStore.getState().climate, selection: useStore.getState().selection });
      // Recognised but no plan fits: the pilot can reason across several steps.
      if (!res.proposals.some(p => p.feasible && p.ops.length) && askPilot(query)) return;
      if (!res.proposals.some(p => p.feasible && p.ops.length) && isQuestion(query) && !useJarvis.getState().smart) {
        // A question only the model could answer: say so rather than read it as a layout edit.
        const near = closest(query, base, { view: st.view, theme: st.theme }).map(x => x.phrase);
        res = { ...res, proposals: [], infeasible: { reason: 'Pilot offline.', suggestions: near } };
      } else if (intent.kind === 'unknown' && res.infeasible) {
        // Nothing understood: offer the nearest commands and places first.
        const near = closest(query, base, { view: st.view, theme: st.theme }).map(x => x.phrase);
        const merged = [...near, ...res.infeasible.suggestions].filter((v, k, all) => all.indexOf(v) === k).slice(0, 3);
        res = { ...res, infeasible: { reason: near.length ? 'Did you mean' : res.infeasible.reason, suggestions: merged } };
      }
      showResult(query, res, base);
    } finally {
      setBusy(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const pickd = sel >= 0 ? suggestions[sel] : undefined;
    if (pickd) pick(pickd);
    else void run(text);
  };

  const refill = (q: string) => { setText(q); input.current?.focus(); void run(q); };

  const pick = (sg: Suggestion) => {
    if (sg.place) { void run('', sg.place); return; }
    refill(sg.phrase);
  };

  const apply = (pr: PlanProposal) => {
    if (!pr.feasible || !pr.ops.length || stale) return;
    revertSite();
    const st = useStore.getState();
    if (pr.scale === 'site' && st.project !== planBase.current) return;
    st.apply(pr.ops, pr.title);
    if (pr.scale === 'site') st.select(pr.buildingId ? [`b:${pr.buildingId}`] : []);
    else {
      const added = pr.ops.flatMap(o => (o.t === 'addItems' ? o.items.map(i => i.id) : []));
      st.select(added.length ? added : pr.focusIds.filter(id => useStore.getState().project.items.some(i => i.id === id)));
    }
    ownsGhost.current = false;
    st.set({ ghost: null });
    if (pr.openPanel === 'flow') st.set({ panel: 'flow', showFlow: true });
    toast(`${pr.title} · Ctrl+Z to undo`);
    close();
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (suggestions.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = suggestions.length;
        setSel(i => (e.key === 'ArrowDown' ? (i + 1) % n : i <= 0 ? n - 1 : i - 1));
        return;
      }
      if (e.key === 'Tab' && !e.shiftKey) {
        e.preventDefault();
        const sg = suggestions[Math.max(0, sel)];
        setText(sg.place ? `Go to ${sg.label}` : sg.phrase);
        return;
      }
      return;
    }
    if (!proposals.length || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
    e.preventDefault();
    const i = Math.max(0, proposals.findIndex(p => p.id === active));
    const next = proposals[(i + (e.key === 'ArrowDown' ? 1 : proposals.length - 1)) % proposals.length];
    setActive(next.id);
    preview(next);
  };

  const activeProposal = proposals.find(p => p.id === active) ?? null;
  const examples = useMemo(() => (atSite && project.buildings?.length
    ? [...siteExamples(project).slice(0, 2), smart ? 'Busiest building?' : 'Weather?', 'Sun at 8 in December', 'Play a day']
    : hallExamples(project, smart)), [atSite, project, smart]);
  const DoneIcon = done ? (done.fail ? TriangleAlert : ICONS[done.icon] ?? Check) : Check;
  const listId = 'ask-suggestions';

  return (
    <div className={s.wrap} role="dialog" aria-label="Ask">
      {done && (
        <p key={done.at} className={`${s.done} ${done.fail ? s.doneFail : ''}`} role="status">
          <DoneIcon size={14} aria-hidden />{done.text}
        </p>
      )}
      {asked && !result && (
        <PilotCard
          asked={asked}
          onPick={refill}
          onUndone={() => setAsked(a => (a ? { ...a, mark: useStore.getState().past.length } : a))}
          onClose={() => { setAsked(null); input.current?.focus(); }}
        />
      )}
      {result && (
        <div className={s.results}>
          {result.res.infeasible && (
            <div className={s.infeasible} role="status">
              <p className={s.reason}><X size={14} aria-hidden /> {shortReason(result.res, result.res.infeasible.reason)}</p>
              {result.res.infeasible.suggestions.length > 0 && (
                <div className={s.chips}>
                  {result.res.infeasible.suggestions.slice(0, 3).map(q => (
                    <button key={q} type="button" className={s.chip} onClick={() => refill(q)}>{q}</button>
                  ))}
                </div>
              )}
            </div>
          )}
          {proposals.length > 0 && (
            <div className={s.cards} onMouseLeave={() => preview(activeProposal)}>
              {proposals.map(pr => (
                <article
                  key={pr.id}
                  tabIndex={0}
                  aria-label={pr.title}
                  className={`${s.card} ${pr.id === active ? s.active : ''} ${pr.feasible ? '' : s.blocked}`}
                  onMouseEnter={() => preview(pr)}
                  onFocus={() => preview(pr)}
                  onClick={() => { setActive(pr.id); preview(pr); }}
                  onKeyDown={e => { if (e.key === 'Enter' && e.target === e.currentTarget) apply(pr); }}
                >
                  <header className={s.cardHead}>
                    <span className={s.title}>{pr.title}</span>
                  </header>
                  <ul className={s.checks}>
                    {facts(pr).map(f => (
                      <li key={f.text} className={`${s.fact} ${s[f.tone]}`}>
                        <f.Icon size={11} strokeWidth={3} aria-hidden />{f.text}
                      </li>
                    ))}
                  </ul>
                  {pr.ops.length > 0 && (
                    <button
                      type="button"
                      className={s.apply}
                      disabled={!pr.feasible || stale}
                      title={stale ? 'Layout changed' : pr.feasible ? undefined : 'Fails a hard constraint'}
                      onClick={e => { e.stopPropagation(); apply(pr); }}
                    >
                      Apply
                    </button>
                  )}
                </article>
              ))}
            </div>
          )}
          {stale && <p className={s.note}>Layout changed · Enter to replan</p>}
        </div>
      )}

      <form className={s.bar} onSubmit={submit}>
        {busy ? <LoaderCircle size={18} className={s.spin} aria-hidden /> : <span className={s.spark}><Helmet size={18} /></span>}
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
        <CloseButton onClick={close} />
      </form>

      <div className={s.below}>
        {suggestions.length > 0 ? (
          <ul className={s.list} id={listId} role="listbox" aria-label="Suggestions">
            {suggestions.map((sg, k) => {
              const Icon = ICONS[sg.icon] ?? Sparkles;
              return (
                <li
                  key={sg.key}
                  id={`${listId}-${k}`}
                  role="option"
                  aria-selected={k === sel}
                  className={`${s.row} ${k === sel ? s.rowOn : ''}`}
                  onMouseEnter={() => setSel(k)}
                  onMouseDown={e => e.preventDefault()}
                  onClick={() => pick(sg)}
                >
                  <span className={s.rowIcon}><Icon size={14} aria-hidden /></span>
                  <span className={s.rowLabel}>{sg.label}</span>
                  {sg.hint && <span className={s.rowHint}>{sg.hint}</span>}
                </li>
              );
            })}
          </ul>
        ) : !result && !asked && !text.trim() && (
          <div className={s.chips}>
            {examples.map(q => (
              <button key={q} type="button" className={s.chip} onClick={() => refill(q)}>{q}</button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** The pilot's live work on a typed request: the question, his reasoning steps and his reply, with undo for his edits. */
function PilotCard({ asked, onPick, onUndone, onClose }: { asked: Asked; onPick: (q: string) => void; onUndone: () => void; onClose: () => void }) {
  const said = useJarvis(j => j.heard);
  const steps = useJarvis(j => j.steps);
  const reply = useJarvis(j => j.reply);
  const error = useJarvis(j => j.error);
  // The cam's caption bubble stands down while this card shows the same work.
  useEffect(() => {
    useAskCard.setState({ on: true });
    return () => useAskCard.setState({ on: false });
  }, []);
  const phase = useJarvis(j => j.phase);
  const route = useJarvis(j => j.route);
  const smart = useJarvis(j => j.smart);
  const depth = useStore(st => st.past.length);
  const project = useStore(st => st.project);
  const view = useStore(st => st.view);
  const theme = useStore(st => st.theme);
  const busy = phase === 'thinking' || phase === 'acting';
  // Once he is done, a single finished step only repeats the reply; failures and multi-step work stay.
  const shown = busy || steps.length > 1 ? steps : steps.filter(st => st.status !== 'done');
  const edits = depth - asked.mark;
  // A request he could not take ends in nearby commands, never a dead end.
  const lost = !busy && route === 'none';
  // A failed brain call shows in red and can be retried.
  const broke = !busy && !!error && route !== 'brain';
  // The server turned the model off (not set up, or out of budget): a retry would fail the same way.
  const off = broke && !smart;
  const text = off ? OFF_LINE : (lost ? reply.replace(/\s*Try:.*$/, '') : reply) || (broke ? error : '');
  const failed = broke;
  const near = useMemo(
    () => (lost ? closest(said || asked.text, project, { view, theme }, 3).map(x => x.phrase) : []),
    [lost, said, asked.text, project, view, theme],
  );
  const undo = () => {
    for (let k = useStore.getState().past.length; k > asked.mark; k--) useStore.getState().undo();
    onUndone();
  };
  return (
    <section className={s.pilot} aria-label="Pilot" aria-busy={busy}>
      <header className={s.pilotHead}>
        <span className={s.pilotMark} data-busy={busy || undefined}><Helmet size={15} /></span>
        <span className={s.pilotName}>Pilot</span>
        <span className={s.pilotAsk} title={said || asked.text}>{said || asked.text}</span>
        <CloseButton onClick={onClose} />
      </header>
      {shown.length > 0 && <div className={s.pilotSteps}><Steps steps={shown} /></div>}
      {text && <p className={s.reply} data-error={failed || undefined} aria-live="polite">{text}</p>}
      {(near.length > 0 || broke || (!busy && edits > 0)) && (
        <div className={s.pilotFoot}>
          {broke && !off && <button type="button" className={s.chip} onClick={() => onPick(asked.text)}>Retry</button>}
          {near.map(q => <button key={q} type="button" className={s.chip} onClick={() => onPick(q)}>{q}</button>)}
          {!busy && edits > 0 && (
            <button type="button" className={s.undo} onClick={undo}><Undo2 size={13} aria-hidden />Undo</button>
          )}
        </div>
      )}
    </section>
  );
}
