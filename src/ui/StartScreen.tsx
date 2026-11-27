import { useEffect, useMemo, useState } from 'react';
import { FileUp, LayoutGrid, Workflow } from 'lucide-react';
import { LogoGlyph } from './catalogIcons';
import { useStore } from '../core/store';
import { asSiteProject } from '../core/site';
import { sampleSite } from '../data/sampleSite';
import { getPreset } from '../data/presets';
import { SitePreview, loadPreset } from './PresetGallery';
import type { Project } from '../core/types';
import s from './StartScreen.module.css';

const QUICK: { id: string; label: string }[] = [
  { id: 'campus', label: 'Campus' }, { id: 'airfield', label: 'Airfield' }, { id: 'workshop', label: 'Workshop' },
];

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

  useEffect(() => { if (!started) setGone(false); }, [started]);

  const quick = useMemo(() => QUICK.flatMap(q => {
    const preset = getPreset(q.id);
    if (!preset) return [];
    try { return [{ ...q, name: preset.name, project: preset.build() }]; } catch { return []; }
  }), []);

  const begin = (extra: Partial<{ modal: 'import'; view: 'orbit' | 'site' }> = {}) => {
    const st = useStore.getState();
    const view = extra.view ?? 'orbit';
    // The plan-to-hall lift belongs to building views; the site opens directly.
    st.set({ started: true, view, ...(view === 'site' ? {} : { intro: Date.now() }), ...extra });
  };
  const openSample = () => { useStore.getState().load(sampleSite()); begin({ view: 'site' }); };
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
        <span className={s.logo}><LogoGlyph size={36} /></span>
        <h1 id="ss-title" className={s.title}>Plan your factory.</h1>
        <p className={s.sub}>Open a drawing, place real equipment and see space and material flow instantly.</p>

        <button className={s.primary} onClick={openSample}>Start building</button>

        <div className={s.presets}>
          {quick.map(q => (
            <button key={q.id} className={s.preset} onClick={() => loadPreset(q.id)} aria-label={q.name} title={q.name}>
              <span className={s.mini}><SitePreview project={q.project} /></span>
              <span className={s.presetName}>{q.label}</span>
            </button>
          ))}
        </div>

        <div className={s.links}>
          <button className={s.link} onClick={fromDrawing}>Import drawing</button>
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
