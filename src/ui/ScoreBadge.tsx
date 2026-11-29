import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ArrowUp, ArrowDown, Route, Footprints, TriangleAlert, Maximize, DoorOpen, Check, X, type LucideIcon } from 'lucide-react';
import { create } from 'zustand';
import { useStore } from '../core/store';
import { layoutScore, scoreReason, type LayoutScore } from '../analysis/score';
import { bottleneck } from '../analysis/station';
import s from './ScoreBadge.module.css';
import CloseButton from './CloseButton';

/** True while the breakdown is open, so the inspector can step aside. */
export const useScoreOpen = create<{ open: boolean }>(() => ({ open: false }));

const R = 13;
const CIRC = 2 * Math.PI * R;
const POP_MS = 1400;
const COUNT_MS = 300;

const tone = (v: number) => (v >= 80 ? 'var(--sb-good)' : v >= 60 ? 'var(--sb-mid)' : 'var(--sb-bad)');
type Lvl = 'good' | 'mid' | 'bad';
const LVL_COLOR: Record<Lvl, string> = { good: 'var(--sb-good)', mid: 'var(--sb-mid)', bad: 'var(--sb-bad)' };
const ROW: Record<string, { Icon: LucideIcon; name: string; words: [string, string, string] }> = {
  flow: { Icon: Route, name: 'Flow', words: ['Short', 'OK', 'Long'] },
  corridor: { Icon: Footprints, name: 'Corridor', words: ['Clear', 'Narrow', 'Blocked'] },
  conflicts: { Icon: TriangleAlert, name: 'Conflicts', words: ['None', 'Some', 'Many'] },
  space: { Icon: Maximize, name: 'Space', words: ['Roomy', 'OK', 'Tight'] },
  access: { Icon: DoorOpen, name: 'Access', words: ['Good', 'Tight', 'Blocked'] },
};
function level(p: { key: string; points: number; max: number; raw: number; flag?: boolean }): Lvl {
  const f = p.max > 0 ? p.points / p.max : 0;
  switch (p.key) {
    case 'conflicts': return p.raw <= 0 ? 'good' : p.raw <= 2 ? 'mid' : 'bad';
    case 'space': return p.raw >= 0.35 ? 'good' : p.raw >= 0.15 ? 'mid' : 'bad';
    case 'corridor': return !p.flag ? 'good' : f < 0.5 ? 'bad' : 'mid';
    case 'flow': return p.flag ? 'bad' : f >= 0.75 ? 'good' : f >= 0.4 ? 'mid' : 'bad';
    default: return f >= 0.9 ? 'good' : f >= 0.6 ? 'mid' : 'bad';
  }
}
const LVL_ICON: Record<Lvl, LucideIcon> = { good: Check, mid: TriangleAlert, bad: X };
const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

type Pop = { id: number; delta: number };

export default function ScoreBadge() {
  // While an item is being dragged the score holds its pre-drag value and updates on drop.
  const committed = useStore(st => st.gestureBase ?? st.project);
  const select = useStore(st => st.select);
  const score = useMemo(() => layoutScore(committed), [committed]);
  const bn = useMemo(() => {
    const b = bottleneck(committed);
    const item = b && committed.items.find(i => i.id === b.itemId);
    return b && item ? { item, utilisation: b.utilisation } : null;
  }, [committed]);

  // Count the number towards the new score.
  const [shown, setShown] = useState(score.score);
  const shownRef = useRef(score.score);
  const wasEmpty = useRef(score.empty);
  useEffect(() => {
    const from = shownRef.current, to = score.score;
    // The first item placed shows its score at once rather than counting from the empty hall's.
    const fresh = wasEmpty.current;
    wasEmpty.current = score.empty;
    if (from === to) return;
    if (reduced() || fresh || score.empty) { shownRef.current = to; setShown(to); return; }
    const t0 = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / COUNT_MS);
      const v = Math.round(from + (to - from) * (1 - (1 - k) ** 3));
      shownRef.current = v;
      setShown(v);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [score.score, score.empty]);

  // Float a delta with the reason when the score moves within the same project.
  const [pop, setPop] = useState<Pop | null>(null);
  const [said, setSaid] = useState('');
  const prev = useRef<{ id: string; score: LayoutScore } | null>(null);
  const popTimer = useRef(0);
  useEffect(() => {
    const last = prev.current;
    prev.current = { id: committed.id, score };
    if (!last || last.id !== committed.id || last.score.score === score.score || last.score.empty || score.empty) return;
    const delta = score.score - last.score.score;
    const reason = scoreReason(last.score, score);
    setPop({ id: performance.now(), delta });
    setSaid(`Layout score ${score.score}${reason ? `, ${reason}` : ''}`);
    window.clearTimeout(popTimer.current);
    popTimer.current = window.setTimeout(() => setPop(null), POP_MS);
  }, [score, committed.id]);
  useEffect(() => () => window.clearTimeout(popTimer.current), []);

  // Dropdown.
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    useScoreOpen.setState({ open });
    return () => useScoreOpen.setState({ open: false });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); button.current?.focus(); } };
    document.addEventListener('pointerdown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key); };
  }, [open]);

  const colour = tone(score.score);
  // Nothing placed yet: a neutral ring, no number, no marks to read as a verdict.
  const empty = score.empty;

  return (
    <div ref={root} className={`${s.root} ${open ? s.open : ''}`}>
      <button
        ref={button}
        className={s.pill}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={empty ? 'Layout score, nothing placed yet' : `Layout score ${score.score} of 100`}
        onClick={() => setOpen(o => !o)}
      >
        <span className={s.ring} aria-hidden>
          <svg viewBox="0 0 32 32" width="32" height="32">
            <circle className={s.track} cx="16" cy="16" r={R} fill="none" strokeWidth="3" />
            {!empty && (
              <circle
                className={s.arc} cx="16" cy="16" r={R} fill="none" strokeWidth="3"
                stroke={colour} strokeDasharray={CIRC} strokeDashoffset={CIRC * (1 - score.score / 100)}
              />
            )}
          </svg>
          <span className={`${s.num} ${empty ? s.none : ''}`}>{empty ? '–' : shown}</span>
        </span>
        <span className={s.label}>Score</span>
        <ChevronDown className={s.chev} size={14} strokeWidth={2} aria-hidden />
      </button>

      {pop && (
        <span key={pop.id} className={`${s.pop} ${pop.delta > 0 ? s.up : s.down}`} aria-hidden>
          {pop.delta > 0 ? <ArrowUp size={12} aria-hidden /> : <ArrowDown size={12} aria-hidden />}
          <b>{pop.delta > 0 ? '+' : '−'}{Math.abs(pop.delta)}</b>
        </span>
      )}
      <span className="sr-only" role="status">{said}</span>

      {open && (
        <div className={s.card} role="dialog" aria-label="Layout score breakdown">
          <div className={s.cardHead}>
            <b>Layout score</b>
            <CloseButton onClick={() => { setOpen(false); button.current?.focus(); }} />
          </div>
          {empty ? <p className={s.empty}>Place equipment to score the layout</p> : <ul className={s.parts}>
            {score.parts.map(p => {
              const row = ROW[p.key];
              if (!row) return null;
              const lv = level(p);
              const Mark = LVL_ICON[lv];
              const word = row.words[lv === 'good' ? 0 : lv === 'mid' ? 1 : 2];
              return (
                <li key={p.key} className={s.row}>
                  <row.Icon size={15} className={s.rowIcon} aria-hidden />
                  <span className={s.rowName}>{row.name}</span>
                  <span className={s.tl} style={{ ['--c' as string]: LVL_COLOR[lv] }}>
                    <Mark size={11} strokeWidth={3} aria-hidden />{word}
                  </span>
                </li>
              );
            })}
          </ul>}
          {bn && (
            <button className={s.bn} onClick={() => { select([bn.item.id]); setOpen(false); }}>
              <span className={s.bnKey}>Busiest</span>
              <span className={s.bnName}>{bn.item.label}</span>
              <span className={s.dot} style={{ background: bn.utilisation > 1 ? LVL_COLOR.bad : bn.utilisation > 0.85 ? LVL_COLOR.mid : LVL_COLOR.good }} aria-hidden />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export { ScoreBadge };
