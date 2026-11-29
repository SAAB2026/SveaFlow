import { useEffect, type KeyboardEvent } from 'react';
import { create } from 'zustand';
import { ArrowDown, ArrowUp, Check, TriangleAlert, Undo2, X, type LucideIcon } from 'lucide-react';
import { useStore } from '../core/store';
import type { Id, Project } from '../core/types';
import { getProvider } from '../ai/provider';
import { propose, type PlanProposal, type PlanResult } from '../ai/planner';
import { parseAppCommand } from '../ai/commands';
import { useEnvStore } from '../env/envStore';
import { useJarvis } from '../jarvis/contract';
import s from './Alternatives.module.css';

// Typed layout requests the planner can place on its own come back as up to three alternatives in the
// conversation: each with its checks as chips, a ghost on hover or focus, and Apply. Everything else goes to the pilot.

/**
 * A planned request: its alternatives, the layout they were planned against, the one in view, and the one applied
 * with the layout it made (still standing while that layout is the current one or in the undo history).
 */
interface Offer { query: string; res: PlanResult; base: Project; active: string | null; applied: string | null; after?: Project }
type Planned = Pick<Offer, 'query' | 'res' | 'base'>;

/** Offers by the pilot turn that shows them. */
export const useOffers = create<{ byTurn: Record<string, Offer> }>(() => ({ byTurn: {} }));
const patch = (turn: string, p: Partial<Offer>) => useOffers.setState(st => ({ byTurn: { ...st.byTurn, [turn]: { ...st.byTurn[turn], ...p } } }));

/**
 * Requests one placement cannot do justice to stay with the pilot: questions, several items ("3 racks",
 * "two benches"), layouts (row, grid, along a wall) and chained steps.
 */
const PILOT_FIRST = /\?\s*$|^(why|what|where|how|which|who|when|should|could|can|is|are|does|do)\b|\b([2-9]|\d{2,}|two|three|four|five|six|seven|eight|nine|ten|several|some|few|pair|couple)\s+(?!(m|cm|mm|metres?|meters?|deg|degrees?|x|times|percent)\b)[a-z]|\b(row|rows|grid|along|line up|each|every|then)\b/i;

const options = (r: PlanResult) => r.proposals.slice(0, 3);
const applicable = (pr: PlanProposal) => pr.feasible && pr.ops.length > 0;

/** Plan a typed request locally; null when it is a command, a question, a bulk job or nothing the planner can place. */
export async function plan(query: string): Promise<Planned | null> {
  const st = useStore.getState();
  if (PILOT_FIRST.test(query) || parseAppCommand(query, st.project, { view: st.view, theme: st.theme })) return null;
  const base = st.project;
  const intent = await getProvider().interpret(query, base, { view: st.view });
  if (intent.kind === 'unknown' || useStore.getState().project !== base) return null;
  const res = propose(intent, base, { climate: useEnvStore.getState().climate, selection: useStore.getState().selection });
  return options(res).some(applicable) ? { query, res, base } : null;
}

let seq = 0;

/** Show a planned request as a typed request and the pilot's alternatives; the first one that fits is previewed. */
export function offer(planned: Planned) {
  const j = useJarvis.getState();
  if (j.phase === 'thinking' || j.phase === 'acting') j.cancel();
  // A failed earlier request is no longer the one on show.
  j.set({ error: null });
  const id = `o${++seq}`, at = Date.now();
  const first = options(planned.res).find(applicable);
  patch(`${id}p`, { ...planned, active: first?.id ?? null, applied: null });
  j.turn({ id, role: 'user', text: planned.query, steps: [], at, typed: true });
  j.turn({ id: `${id}p`, role: 'pilot', text: '', steps: [], at });
}

// ---------------------------------------------------------------- preview

/** A site alternative is shown by applying its ops live; `base` comes back when the preview ends. */
type SitePreview = { id: string; base: Project; shown: Project; selection: Id[] };
let sitePrev: SitePreview | null = null;
let ownsGhost = false;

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

// Something else edits while a site alternative is on show (a drag, the pilot, undo): the preview must not ride
// along into the layout or the history. Its alternatives then read as stale.
useStore.subscribe((st, prev) => {
  const sp = sitePrev;
  if (!sp || st.project === sp.shown || (st.project === prev.project && st.gestureBase === prev.gestureBase)) return;
  sitePrev = null;
  const fix: Partial<Pick<typeof st, 'project' | 'past' | 'future' | 'gestureBase'>> = {};
  if (st.past[st.past.length - 1] === sp.shown) fix.past = [...st.past.slice(0, -1), sp.base];
  if (st.future[0] === sp.shown) fix.future = [sp.base, ...st.future.slice(1)];
  if (st.gestureBase === sp.shown) fix.gestureBase = sp.base;
  if (fix.past || fix.gestureBase) fix.project = withoutPreview(st.project, sp);
  if (Object.keys(fix).length) useStore.setState(fix);
});

/** Put the layout back as it was before a site preview, unless something else has changed it since. */
function revertSite() {
  const sp = sitePrev;
  if (!sp) return;
  sitePrev = null;
  if (useStore.getState().project === sp.shown) useStore.setState({ project: sp.base, gestureBase: null, selection: sp.selection });
}

function clearGhost() {
  if (ownsGhost) useStore.getState().set({ ghost: null });
  ownsGhost = false;
}

/** End any preview: the ghost goes and a previewed site change comes back out. */
function endPreview() {
  revertSite();
  clearGhost();
}

/** Show one alternative on the stage. Ops planned for another layout are never shown. */
function preview(pr: PlanProposal, base: Project) {
  if (pr.scale === 'site') {
    clearGhost();
    if (sitePrev?.id === pr.id && useStore.getState().project === sitePrev.shown) return;
    revertSite();
    const st = useStore.getState();
    if (st.project !== base) return;
    const selection = st.selection;
    st.preview(pr.ops);
    useStore.setState({ gestureBase: null });
    sitePrev = { id: pr.id, base, shown: useStore.getState().project, selection };
    if (pr.buildingId) useStore.getState().select([`b:${pr.buildingId}`]);
    return;
  }
  revertSite();
  const st = useStore.getState();
  st.set({ ghost: pr.ghostItems.length ? { items: pr.ghostItems, label: pr.title } : null });
  ownsGhost = pr.ghostItems.length > 0;
  if (pr.focusIds.length) st.select(pr.focusIds);
}

/** The layout differs from the one the alternatives were planned against (a live site preview does not count). */
const isStale = (o: Offer, p: Project) => o.base !== p && sitePrev?.shown !== p;

function apply(turn: string, o: Offer, pr: PlanProposal) {
  if (!applicable(pr) || isStale(o, useStore.getState().project)) return;
  revertSite();
  const st = useStore.getState();
  if (st.project !== o.base) return;
  st.apply(pr.ops, pr.title);
  if (pr.scale === 'site') st.select(pr.buildingId ? [`b:${pr.buildingId}`] : []);
  else {
    const added = pr.ops.flatMap(op => (op.t === 'addItems' ? op.items.map(i => i.id) : []));
    st.select(added.length ? added : pr.focusIds.filter(id => useStore.getState().project.items.some(i => i.id === id)));
  }
  ownsGhost = false;
  st.set({ ghost: null });
  if (pr.openPanel === 'flow') st.set({ panel: 'flow', showFlow: true });
  patch(turn, { applied: pr.id, active: pr.id, after: useStore.getState().project });
  // The conversation's own record of the request, for the pilot's recap of the session.
  const t = useJarvis.getState().turns.find(x => x.id === turn);
  if (t) useJarvis.getState().turn({ ...t, text: `Applied ${pr.title}.` });
}

/** Arrow keys from the typing line walk the alternatives of the latest request. */
export function cycle(turn: string, dir: 1 | -1): boolean {
  const o = useOffers.getState().byTurn[turn];
  if (!o || o.applied || isStale(o, useStore.getState().project)) return false;
  const list = options(o.res);
  const i = Math.max(0, list.findIndex(p => p.id === o.active));
  const next = list[(i + dir + list.length) % list.length];
  patch(turn, { active: next.id });
  preview(next, o.base);
  return true;
}

// ---------------------------------------------------------------- chips

type Tone = 'pass' | 'warn' | 'fail';
type Fact = { tone: Tone; text: string; Icon: LucideIcon };
const RANK: Record<Tone, number> = { fail: 0, warn: 1, pass: 2 };

/** The measured checks as a few categorical chips: worst first. */
function facts(pr: PlanProposal): Fact[] {
  const out: Fact[] = [];
  for (const c of pr.checks) {
    if (c.status === 'info') continue;
    if (pr.scale === 'site') {
      out.push({ tone: c.status, text: c.text, Icon: c.text.startsWith('Shorter') ? ArrowDown : c.text.startsWith('Longer') ? ArrowUp : c.status === 'pass' ? Check : c.status === 'warn' ? TriangleAlert : X });
    } else if (c.text.startsWith('Corridor stays')) out.push({ tone: 'pass', text: 'Corridor clear', Icon: Check });
    else if (c.text.startsWith('Access zone clear')) out.push({ tone: 'pass', text: 'Access OK', Icon: Check });
    else if (c.text.startsWith('Access zone overlaps')) out.push({ tone: 'warn', text: 'Access tight', Icon: TriangleAlert });
    else if (c.text.startsWith('Flow travel')) out.push(c.status === 'pass' ? { tone: 'pass', text: 'Shorter flow', Icon: ArrowDown } : { tone: 'warn', text: 'Longer flow', Icon: ArrowUp });
  }
  return out.filter((f, k, all) => all.findIndex(g => g.text === f.text) === k).sort((a, b) => RANK[a.tone] - RANK[b.tone]);
}

const STATUS: Record<Tone, { text: string; Icon: LucideIcon }> = {
  pass: { text: 'Ready', Icon: Check }, warn: { text: 'Tight', Icon: TriangleAlert }, fail: { text: 'Blocked', Icon: X },
};

/** Ready, Tight or Blocked for the whole alternative, then up to two checks that say why it is not Ready or that set it apart. */
function chips(pr: PlanProposal): Fact[] {
  const list = facts(pr);
  const tone: Tone = !pr.feasible ? 'fail' : list.some(f => f.tone !== 'pass') ? 'warn' : 'pass';
  return [{ tone, ...STATUS[tone] }, ...list.filter(f => f.tone !== 'pass' || f.Icon === ArrowDown).slice(0, 2)];
}

// ---------------------------------------------------------------- cards

/** The alternatives for one request. Only the latest request's are live; an applied one stays as a record. */
export function Alternatives({ turn, latest, onReplan }: { turn: string; latest: boolean; onReplan: (q: string) => void }) {
  const o = useOffers(st => st.byTurn[turn]);
  const project = useStore(st => st.project);
  const past = useStore(st => st.past);
  const live = latest && !!o && !o.applied;
  const stale = !!o && isStale(o, project);

  // The latest request previews its chosen alternative while it is on show; the preview ends with it.
  useEffect(() => {
    if (!live) return;
    const cur = useOffers.getState().byTurn[turn];
    const pr = options(cur.res).find(p => p.id === cur.active);
    if (pr && !isStale(cur, useStore.getState().project)) preview(pr, cur.base);
    return endPreview;
  }, [live, turn]);
  // A preview planned for a layout that has since changed would show something Apply can no longer do.
  useEffect(() => { if (live && stale) endPreview(); }, [live, stale]);

  if (!o) return null;
  const list = o.applied ? options(o.res).filter(p => p.id === o.applied) : options(o.res);
  if (!o.applied && !latest) return <p className={s.closed}>Not applied</p>;
  const standing = !!o.after && (o.after === project || past.includes(o.after));
  const show = (pr: PlanProposal | null) => { if (live && !stale) { if (pr) preview(pr, o.base); else endPreview(); } };
  const activeProposal = list.find(p => p.id === o.active) ?? null;

  return (
    <div className={s.wrap}>
      <ul className={s.cards} aria-label="Alternatives" onMouseLeave={() => show(activeProposal)}>
        {list.map(pr => {
          const on = live && !stale && pr.id === o.active;
          const pick = () => { if (!live) return; patch(turn, { active: pr.id }); show(pr); };
          const onKey = (e: KeyboardEvent<HTMLLIElement>) => { if (e.key === 'Enter' && e.target === e.currentTarget && live) apply(turn, o, pr); };
          return (
            <li
              key={pr.id}
              tabIndex={live ? 0 : -1}
              aria-label={pr.title}
              aria-current={on || undefined}
              className={`${s.card} ${on ? s.active : ''} ${pr.feasible ? '' : s.blocked}`}
              data-live={(live && !stale) || undefined}
              data-stale={(live && stale) || undefined}
              onMouseEnter={() => show(pr)}
              onFocus={() => show(pr)}
              onClick={pick}
              onKeyDown={onKey}
            >
              <div className={s.head}>
                <span className={s.title}>{pr.title}</span>
                {o.applied ? (
                  standing
                    ? <span className={s.applied}><Check size={12} strokeWidth={3} aria-hidden />Applied</span>
                    : <span className={s.undone}><Undo2 size={12} aria-hidden />Undone</span>
                ) : pr.ops.length > 0 && (
                  <button
                    type="button"
                    className={s.apply}
                    disabled={!applicable(pr) || stale}
                    title={stale ? 'Layout changed' : pr.feasible ? undefined : 'Fails a hard constraint'}
                    onClick={e => { e.stopPropagation(); apply(turn, o, pr); }}
                  >
                    Apply
                  </button>
                )}
              </div>
              {!o.applied && (
                <ul className={s.chips}>
                  {chips(pr).map((f, k) => (
                    <li key={f.text} className={`${s.chip} ${s[f.tone]} ${k === 0 ? s.status : ''}`}>
                      <f.Icon size={11} strokeWidth={3} aria-hidden />{f.text}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      {live && stale && (
        <p className={s.note}>
          Layout changed
          <button type="button" className={s.replan} onClick={() => onReplan(o.query)}>Replan</button>
        </p>
      )}
    </div>
  );
}
