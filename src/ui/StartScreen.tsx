import { useEffect, useRef, useState } from 'react';
import { FileUp, LayoutGrid, Workflow } from 'lucide-react';
import { useStore } from '../core/store';
import { sampleWorkshop } from '../data/sampleWorkshop';
import type { Project } from '../core/types';
import s from './StartScreen.module.css';

const clampDim = (v: number) => Math.min(200, Math.max(4, Number.isFinite(v) ? v : 4));

function blankProject(w: number, d: number): Project {
  const H = 6;
  const wall = (id: string, ax: number, ay: number, bx: number, by: number) => ({ id, a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness: 0.2, height: H });
  return {
    schema: 'sveaflow/1', id: `blank-${Date.now()}`, name: 'Blank hall',
    hall: {
      width: w, depth: d, height: H, openings: [],
      walls: [wall('w_n', 0, 0, w, 0), wall('w_e', w, 0, w, d), wall('w_s', w, d, 0, d), wall('w_w', 0, d, 0, 0)],
    },
    zones: [], items: [], flows: [], library: [], comments: [], proposals: [],
  };
}

export default function StartScreen() {
  const started = useStore(st => st.started);
  const [gone, setGone] = useState(false);
  const [blank, setBlank] = useState(false);
  const [w, setW] = useState('30');
  const [d, setD] = useState('20');
  const primary = useRef<HTMLButtonElement>(null);

  useEffect(() => { if (!started) { setGone(false); primary.current?.focus(); } }, [started]);

  const begin = (extra: Partial<{ modal: 'import'; view: 'orbit' }> = {}) => {
    const st = useStore.getState();
    st.set({ started: true, intro: Date.now(), view: 'orbit', ...extra });
  };
  const openSample = () => { useStore.getState().load(sampleWorkshop()); begin(); };
  const fromDrawing = () => useStore.getState().set({ started: true, modal: 'import' });
  const createBlank = (e?: React.FormEvent) => {
    e?.preventDefault();
    useStore.getState().load(blankProject(clampDim(parseFloat(w)), clampDim(parseFloat(d))));
    begin();
  };

  useEffect(() => {
    if (started) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'BUTTON' || t.tagName === 'A')) return;
      e.preventDefault();
      openSample();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [started]);

  if (gone) return null;

  return (
    <div
      className={`${s.root} ${started ? s.out : ''}`}
      role="dialog" aria-modal="true" aria-labelledby="ss-title"
      onTransitionEnd={e => { if (started && e.target === e.currentTarget) setGone(true); }}
    >
      <div className={s.card}>
        <svg className={s.logo} width="36" height="36" viewBox="0 0 24 24" aria-hidden="true">
          <rect x="2" y="2" width="20" height="20" rx="6" fill="var(--accent)" />
          <path d="M7 15.5 12 7l5 8.5" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="12" cy="16" r="1.6" fill="#fff" />
        </svg>
        <h1 id="ss-title" className={s.title}>Plan your factory.</h1>
        <p className={s.sub}>Open a drawing, place real equipment and see space and material flow instantly.</p>

        <button ref={primary} className={s.primary} onClick={openSample} aria-label="Open sample workshop" autoFocus>
          Open sample workshop
        </button>

        <div className={s.links}>
          <button className={s.link} onClick={fromDrawing}>Start from a drawing</button>
          <span aria-hidden="true" className={s.dot}>·</span>
          <button className={s.link} onClick={() => setBlank(b => !b)} aria-expanded={blank}>Blank hall</button>
        </div>

        {blank && (
          <form className={s.blank} onSubmit={createBlank} aria-label="Blank hall size">
            <label>Width<input type="number" inputMode="decimal" min={4} max={200} step={0.5} value={w} onChange={e => setW(e.target.value)} aria-label="Hall width in metres" /></label>
            <span aria-hidden="true">×</span>
            <label>Depth<input type="number" inputMode="decimal" min={4} max={200} step={0.5} value={d} onChange={e => setD(e.target.value)} aria-label="Hall depth in metres" /></label>
            <span className={s.unit}>m</span>
            <button type="submit" className={s.create}>Create</button>
          </form>
        )}

        <ol className={s.steps}>
          <li><FileUp size={16} strokeWidth={1.6} aria-hidden="true" />Import a plan</li>
          <li><LayoutGrid size={16} strokeWidth={1.6} aria-hidden="true" />Place equipment</li>
          <li><Workflow size={16} strokeWidth={1.6} aria-hidden="true" />See the flow</li>
        </ol>
      </div>
    </div>
  );
}
