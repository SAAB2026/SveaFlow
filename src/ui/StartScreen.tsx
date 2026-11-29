import { useEffect, useRef, useState } from 'react';
import { Play } from 'lucide-react';
import { LogoGlyph } from './catalogIcons';
import { useStore } from '../core/store';
import { asSiteProject } from '../core/site';
import { sampleSite } from '../data/sampleSite';
import { PRESETS } from '../data/presets';
import { startTour } from '../render/Tour';
import { loadPreset } from './PresetGallery';
import { openFromFile } from './ProjectMenu';
import type { Project } from '../core/types';
import s from './StartScreen.module.css';
import { useFocusTrap } from './useFocusTrap';
import { enterView, useSaved } from '../services/autosave';
import { replaceProject } from './UndoToast';

const clampDim = (v: number) => Math.min(200, Math.max(4, Number.isFinite(v) ? v : 4));

function blankProject(w: number, d: number): Project {
  const H = 6;
  const wall = (id: string, ax: number, ay: number, bx: number, by: number) => ({ id, a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness: 0.2, height: H });
  return asSiteProject({
    schema: 'sveaflow/1', id: `blank-${Date.now()}`, name: 'Blank hall',
    hall: {
      width: w, depth: d, height: H, openings: [],
      walls: [wall('w_n', 0, 0, w, 0), wall('w_e', w, 0, w, d), wall('w_s', w, d, 0, d), wall('w_w', 0, d, 0, 0)],
    },
    zones: [], items: [], flows: [], library: [], comments: [], proposals: [],
  });
}

const base = import.meta.env.BASE_URL;

export default function StartScreen() {
  const started = useStore(st => st.started);
  const [gone, setGone] = useState(false);
  const [blank, setBlank] = useState(false);
  const [w, setW] = useState('30');
  const [d, setD] = useState('20');
  const root = useRef<HTMLDivElement>(null);
  // The project worked on last is already open behind this page: continuing it must never load the sample over it.
  const saved = useSaved(st => st.restored);
  const projectId = useStore(st => st.project.id);
  const resume = saved && saved.id === projectId ? saved : null;

  useEffect(() => { if (!started) setGone(false); }, [started]);

  const openSample = () => replaceProject(sampleSite(), enterView('site'));
  const primary = resume ? () => useStore.getState().set(enterView(resume.view)) : openSample;
  const primaryRef = useRef(primary);
  primaryRef.current = primary;
  const watchTour = () => { openSample(); window.setTimeout(startTour, 700); };
  const fromDrawing = () => useStore.getState().set({ started: true, modal: 'import' });
  const createBlank = (e?: React.FormEvent) => {
    e?.preventDefault();
    useStore.getState().load(blankProject(clampDim(parseFloat(w)), clampDim(parseFloat(d))));
    useStore.getState().set(enterView('orbit'));
  };

  // Keyboard focus starts here and stays inside the page while it is open.
  useEffect(() => { if (!started) root.current?.focus({ preventScroll: true }); }, [started]);
  useFocusTrap(root, !started);

  useEffect(() => {
    if (started) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'BUTTON' || t.tagName === 'A')) return;
      e.preventDefault();
      primaryRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [started]);

  if (gone) return null;

  return (
    <div
      className={`${s.root} ${started ? s.out : ''}`}
      ref={root} tabIndex={-1}
      role="dialog" aria-modal="true" aria-labelledby="ss-title"
      onTransitionEnd={e => { if (started && e.target === e.currentTarget) setGone(true); }}
    >
      <header className={s.brand}>
        <span className={s.logo}><LogoGlyph size={16} /></span>
        <span className={s.word}>SveaFlow</span>
      </header>

      <main className={s.hero}>
        <div className={s.copy}>
          <h1 id="ss-title" className={s.title}>Plan and simulate factories in&nbsp;3D.</h1>

          <div className={s.actions}>
            <button className={s.primary} onClick={primary} aria-keyshortcuts="Enter" title={resume ? resume.name : undefined}>
              {resume ? <span className={s.name}>Continue {resume.name}</span> : 'Start building'}
            </button>
            {resume && <button className={s.link} onClick={openSample}>Start building</button>}
          </div>

          <div className={s.more}>
            <button className={s.link} onClick={watchTour}>
              <Play size={11} fill="currentColor" aria-hidden className={s.play} />Watch tour
            </button>
            <span aria-hidden="true" className={s.dot} />
            <button className={s.link} onClick={() => setBlank(b => !b)} aria-expanded={blank}>Blank hall</button>
            <span aria-hidden="true" className={s.dot} />
            <button className={s.link} onClick={fromDrawing}>Import drawing</button>
            <span aria-hidden="true" className={s.dot} />
            <button className={s.link} onClick={() => void openFromFile()}>Open…</button>
          </div>

          {blank && (
            <form className={s.blank} onSubmit={createBlank} aria-label="Blank hall size">
              <label><input type="number" inputMode="decimal" min={4} max={200} step={0.5} value={w} onChange={e => setW(e.target.value)} aria-label="Hall width in metres" autoFocus /></label>
              <span aria-hidden="true">×</span>
              <label><input type="number" inputMode="decimal" min={4} max={200} step={0.5} value={d} onChange={e => setD(e.target.value)} aria-label="Hall depth in metres" /></label>
              <span className={s.unit}>m</span>
              <button type="submit" className={s.create}>Create</button>
            </form>
          )}
        </div>

        {/* The real product: the site "Start building" opens, rendered by the app itself. */}
        <div className={s.stage} onClick={primary} aria-hidden="true">
          <img className={s.shotLight} src={`${base}intro/site-light.webp`} width={1856} height={1280} alt="" decoding="async" draggable={false} />
          <img className={s.shotDark} src={`${base}intro/site-dark.webp`} width={1856} height={1280} alt="" decoding="async" draggable={false} />
        </div>
      </main>

      <footer className={s.examples}>
        <h2 className={s.label}>Examples</h2>
        <ul className={s.list}>
          {PRESETS.map(p => (
            <li key={p.id}>
              <button className={s.preset} onClick={() => loadPreset(p.id)} title={p.tagline}>{p.name}</button>
            </li>
          ))}
        </ul>
      </footer>
    </div>
  );
}
