import { useEffect, useMemo, useRef, useState } from 'react';
import { Play } from 'lucide-react';
import { LogoGlyph } from './catalogIcons';
import { useStore } from '../core/store';
import { asSiteProject } from '../core/site';
import { sampleSite } from '../data/sampleSite';
import { PRESETS } from '../data/presets';
import { startTour } from '../render/Tour';
import { SitePreview, loadPreset } from './PresetGallery';
import type { Project } from '../core/types';
import s from './StartScreen.module.css';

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

export default function StartScreen() {
  const started = useStore(st => st.started);
  const [gone, setGone] = useState(false);
  const [blank, setBlank] = useState(false);
  const [w, setW] = useState('30');
  const [d, setD] = useState('20');
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => { if (!started) setGone(false); }, [started]);

  const demo = useMemo(() => { try { return sampleSite(); } catch { return null; } }, []);
  const quick = useMemo(() => PRESETS.flatMap(p => {
    try { return [{ id: p.id, name: p.name, tagline: p.tagline, project: p.build() }]; } catch { return []; }
  }), []);

  const begin = (extra: Partial<{ modal: 'import'; view: 'orbit' | 'site' }> = {}) => {
    const st = useStore.getState();
    const view = extra.view ?? 'orbit';
    // The plan-to-hall lift belongs to building views; the site opens directly.
    st.set({ started: true, view, ...(view === 'site' ? {} : { intro: Date.now() }), ...extra });
  };
  const openSample = () => { useStore.getState().load(sampleSite()); begin({ view: 'site' }); };
  const watchTour = () => { openSample(); window.setTimeout(startTour, 700); };
  const fromDrawing = () => useStore.getState().set({ started: true, modal: 'import' });
  const createBlank = (e?: React.FormEvent) => {
    e?.preventDefault();
    useStore.getState().load(blankProject(clampDim(parseFloat(w)), clampDim(parseFloat(d))));
    begin();
  };

  // Keyboard focus starts here and stays inside the page while it is open.
  useEffect(() => { if (!started) root.current?.focus({ preventScroll: true }); }, [started]);
  const trapTab = (e: React.KeyboardEvent) => {
    if (e.key !== 'Tab' || !root.current) return;
    const list = [...root.current.querySelectorAll<HTMLElement>('button:not([tabindex="-1"]), input')];
    if (!list.length) return;
    const first = list[0], last = list[list.length - 1], at = document.activeElement;
    if (e.shiftKey && (at === first || at === root.current)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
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
      ref={root} tabIndex={-1} onKeyDown={trapTab}
      role="dialog" aria-modal="true" aria-labelledby="ss-title"
      onTransitionEnd={e => { if (started && e.target === e.currentTarget) setGone(true); }}
    >
      <header className={s.brand}>
        <span className={s.logo}><LogoGlyph size={18} /></span>
        <span className={s.word}>SveaFlow</span>
      </header>

      <main className={s.hero}>
        <div className={s.copy}>
          <h1 id="ss-title" className={s.title}>Plan your factory in&nbsp;3D.</h1>
          <p className={s.sub}>Lay out the site and machines, then simulate the day.</p>

          <div className={s.actions}>
            <button className={s.primary} onClick={openSample} aria-keyshortcuts="Enter">
              Start building
            </button>
            <button className={s.secondary} onClick={watchTour}>
              <span className={s.play}><Play size={12} fill="currentColor" aria-hidden /></span>
              Watch tour
              <span className={s.dur}>40 s</span>
            </button>
          </div>

          <div className={s.more}>
            <button className={s.link} onClick={() => setBlank(b => !b)} aria-expanded={blank}>Blank hall</button>
            <span aria-hidden="true" className={s.dot} />
            <button className={s.link} onClick={fromDrawing}>Import drawing</button>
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

        {demo && (
          <button className={s.stage} onClick={openSample} tabIndex={-1} aria-hidden="true">
            <span className={s.art}><SitePreview project={demo} /></span>
          </button>
        )}
      </main>

      <footer className={s.examples}>
        <h2 className={s.label}>Examples</h2>
        <div className={s.grid} role="list">
          {quick.map(q => (
            <button key={q.id} role="listitem" className={s.preset} onClick={() => loadPreset(q.id)} title={q.tagline} aria-label={`${q.name}. ${q.tagline}`}>
              <span className={s.mini}><SitePreview project={q.project} /></span>
              <span className={s.presetName}>{q.name}</span>
            </button>
          ))}
        </div>
      </footer>
    </div>
  );
}
