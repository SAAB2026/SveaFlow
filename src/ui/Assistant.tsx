import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Check, Info, LoaderCircle, Sparkles, TriangleAlert, X } from 'lucide-react';
import { useStore } from '../core/store';
import type { Project } from '../core/types';
import { getProvider } from '../ai/provider';
import { propose, type CheckStatus, type PlanProposal, type PlanResult } from '../ai/planner';
import s from './Assistant.module.css';

const EXAMPLES = [
  'Fit a jig near storage',
  'Move M4 next to M3',
  'Shorten the flow',
];

const ICON: Record<CheckStatus, typeof Check> = { pass: Check, fail: X, warn: TriangleAlert, info: Info };
const ICON_LABEL: Record<CheckStatus, string> = { pass: 'Passes', fail: 'Fails', warn: 'Warning', info: 'Note' };

export default function Assistant() {
  const open = useStore(st => st.modal === 'assistant');
  return open ? <Palette /> : null;
}

function Palette() {
  const project = useStore(st => st.project);
  const set = useStore(st => st.set);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ query: string; res: PlanResult; base: Project } | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const ownsGhost = useRef(false);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const stale = !!result && result.base !== project;
  const proposals = (result?.res.proposals ?? []).slice(0, 3);

  const preview = (pr: PlanProposal | null) => {
    const st = useStore.getState();
    if (!pr) {
      if (ownsGhost.current) st.set({ ghost: null });
      ownsGhost.current = false;
      return;
    }
    st.set({ ghost: pr.ghostItems.length ? { items: pr.ghostItems, label: pr.title } : null });
    ownsGhost.current = pr.ghostItems.length > 0;
    if (pr.focusIds.length) st.select(pr.focusIds);
  };

  // Clear our preview when the palette closes.
  useEffect(() => () => {
    if (ownsGhost.current) useStore.getState().set({ ghost: null });
    clearTimeout(toastTimer.current);
  }, []);

  useEffect(() => { input.current?.focus(); }, []);

  useEffect(() => {
    const onEsc = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); useStore.getState().set({ modal: 'none' }); } };
    window.addEventListener('keydown', onEsc, true);
    return () => window.removeEventListener('keydown', onEsc, true);
  }, []);

  const close = () => set({ modal: 'none' });

  const run = async (q: string) => {
    const query = q.trim();
    if (!query || busy) return;
    setBusy(true);
    preview(null);
    try {
      const base = useStore.getState().project;
      const intent = await getProvider().interpret(query, base);
      const res = propose(intent, base);
      setResult({ query, res, base });
      const first = res.proposals.find(p => p.feasible && p.ops.length) ?? res.proposals[0];
      setActive(first?.id ?? null);
      if (first) preview(first);
    } finally {
      setBusy(false);
    }
  };

  const submit = (e: FormEvent) => { e.preventDefault(); void run(text); };

  const refill = (q: string) => { setText(q); input.current?.focus(); void run(q); };

  const apply = (pr: PlanProposal) => {
    if (!pr.feasible || !pr.ops.length || stale) return;
    const st = useStore.getState();
    st.apply(pr.ops, pr.title);
    const added = pr.ops.flatMap(o => (o.t === 'addItems' ? o.items.map(i => i.id) : []));
    st.select(added.length ? added : pr.focusIds.filter(id => useStore.getState().project.items.some(i => i.id === id)));
    ownsGhost.current = false;
    st.set({ ghost: null, toast: `${pr.title} · Ctrl+Z to undo` });
    const msg = useStore.getState().toast;
    setTimeout(() => { if (useStore.getState().toast === msg) useStore.getState().set({ toast: null }); }, 2600);
    close();
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (!proposals.length || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
    e.preventDefault();
    const i = Math.max(0, proposals.findIndex(p => p.id === active));
    const next = proposals[(i + (e.key === 'ArrowDown' ? 1 : proposals.length - 1)) % proposals.length];
    setActive(next.id);
    preview(next);
  };

  const activeProposal = proposals.find(p => p.id === active) ?? null;

  return (
    <div className={s.wrap} role="dialog" aria-label="Layout assistant">
      {result && (
        <div className={s.results}>
          {result.res.infeasible && (
            <div className={s.infeasible} role="status">
              <p className={s.reason}><X size={14} aria-hidden /> {result.res.infeasible.reason}</p>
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
                    {pr.checks.slice(0, 2).map((c, k) => {
                      const Icon = ICON[c.status];
                      return (
                        <li key={k} className={s[c.status]}>
                          <Icon size={12} strokeWidth={2.5} aria-label={ICON_LABEL[c.status]} />
                          <span>{c.text}</span>
                        </li>
                      );
                    })}
                  </ul>
                  {pr.ops.length > 0 && (
                    <button
                      type="button"
                      className={s.apply}
                      disabled={!pr.feasible || stale}
                      title={stale ? 'The layout changed; run the request again' : pr.feasible ? undefined : 'Fails a hard constraint'}
                      onClick={e => { e.stopPropagation(); apply(pr); }}
                    >
                      Apply
                    </button>
                  )}
                </article>
              ))}
            </div>
          )}
          {stale && <p className={s.note}>Layout changed. Press Enter to replan.</p>}
        </div>
      )}

      <form className={s.bar} onSubmit={submit}>
        {busy ? <LoaderCircle size={18} className={s.spin} aria-hidden /> : <Sparkles size={18} className={s.spark} aria-hidden />}
        <input
          ref={input}
          className={s.input}
          value={text}
          onChange={e => setText(e.target.value)}
          onKeyDown={onKey}
          placeholder="Describe a change…"
          aria-label="Describe a change"
          spellCheck={false}
          autoComplete="off"
        />
        <button type="button" className={s.close} onClick={close} aria-label="Close assistant"><X size={16} /></button>
      </form>

      {!result && (
        <div className={s.chips}>
          {EXAMPLES.map(q => (
            <button key={q} type="button" className={s.chip} onClick={() => refill(q)}>{q}</button>
          ))}
        </div>
      )}
    </div>
  );
}
