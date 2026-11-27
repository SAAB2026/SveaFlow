import { useEffect, useMemo, useRef, useState } from 'react';
import { Search, PanelLeftClose, PanelLeftOpen, Upload, Loader2 } from 'lucide-react';
import { useStore } from '../core/store';
import type { AssetDef, Category } from '../core/types';
import { CATALOG, CAD_ASSETS } from '../catalog/catalog';
import { importCadFile } from '../import/cad';
import { CatalogIcon } from './catalogIcons';
import s from './Catalog.module.css';

type Chip = 'all' | 'machines' | 'jigs' | 'benches' | 'storage' | 'robots' | 'logistics' | 'cad';
const CHIPS: { id: Chip; label: string }[] = [
  { id: 'all', label: 'All' }, { id: 'machines', label: 'Machines' }, { id: 'jigs', label: 'Jigs' },
  { id: 'benches', label: 'Benches' }, { id: 'storage', label: 'Storage' }, { id: 'robots', label: 'Robots' },
  { id: 'logistics', label: 'Logistics' }, { id: 'cad', label: 'CAD' },
];
const CAT_CHIP: Record<Category, Chip> = {
  machine: 'machines', utility: 'machines', jig: 'jigs', bench: 'benches', storage: 'storage', cabinet: 'storage',
  generic: 'storage', robot: 'robots', safety: 'robots', transport: 'logistics',
};

const fmt = (n: number) => String(Math.round(n * 100) / 100);
const isCad = (a: AssetDef) => a.model.kind === 'glb' || a.provenance.source === 'cad';
const shapeOf = (a: AssetDef) => (a.model.kind === 'procedural' ? a.model.shape : 'cad');

export default function Catalog() {
  const library = useStore(st => st.project.library);
  const placing = useStore(st => st.placing);
  const set = useStore(st => st.set);
  const apply = useStore(st => st.apply);
  const [open, setOpen] = useState(() => typeof window === 'undefined' || window.innerWidth > 1366);
  useEffect(() => { document.documentElement.style.setProperty('--catalog-w', open ? '260px' : '44px'); }, [open]);
  const [q, setQ] = useState('');
  const [chip, setChip] = useState<Chip>('all');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const file = useRef<HTMLInputElement>(null);

  const toast = (msg: string) => {
    set({ toast: msg });
    setTimeout(() => { if (useStore.getState().toast === msg) set({ toast: null }); }, 2200);
  };

  const all = useMemo(() => {
    const seen = new Set<string>();
    const cad = [...library, ...CAD_ASSETS].filter(a => !seen.has(a.id) && !!seen.add(a.id));
    return { std: CATALOG.filter(a => !seen.has(a.id)), cad };
  }, [library]);

  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    const pool = [...all.std, ...all.cad];
    return pool.filter(a => {
      const c = isCad(a) || all.cad.includes(a) ? 'cad' : CAT_CHIP[a.category];
      if (chip === 'cad' ? !all.cad.includes(a) : chip !== 'all' && c !== chip) return false;
      return !t || a.name.toLowerCase().includes(t) || a.category.includes(t) || c.includes(t);
    });
  }, [all, q, chip]);

  const pick = (a: AssetDef) => { set({ placing: a, tool: 'select' }); toast('Click in the hall to place'); };

  const onFile = async (f?: File) => {
    if (!f) return;
    setBusy(true); setErr('');
    try {
      const asset = await importCadFile(f);
      apply({ t: 'addAsset', asset });
      set({ placing: asset });
      toast('Click in the hall to place');
    } catch (e) {
      setErr(e instanceof Error && e.message ? e.message : 'Could not import this file.');
    } finally {
      setBusy(false);
      if (file.current) file.current.value = '';
    }
  };

  if (!open) {
    return (
      <aside className={`${s.panel} ${s.rail}`} aria-label="Catalog">
        <button className={s.iconBtn} onClick={() => setOpen(true)} title="Open catalog" aria-label="Open catalog"><PanelLeftOpen size={18} /></button>
      </aside>
    );
  }

  return (
    <aside className={s.panel} aria-label="Catalog">
      <div className={s.head}>
        <span className={s.title} />
        <button className={s.iconBtn} onClick={() => setOpen(false)} title="Collapse" aria-label="Collapse catalog"><PanelLeftClose size={18} /></button>
      </div>
      <label className={s.search}>
        <Search size={15} />
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search equipment" aria-label="Search equipment" />
      </label>
      <div className={s.chips} role="tablist">
        {CHIPS.map(c => (
          <button key={c.id} role="tab" aria-selected={chip === c.id} className={`${s.chip} ${chip === c.id ? s.chipOn : ''}`} onClick={() => setChip(c.id)}>{c.label}</button>
        ))}
      </div>
      <div className={s.grid}>
        {list.map(a => (
          <button
            key={a.id}
            className={`${s.card} ${placing?.id === a.id ? s.cardOn : ''}`}
            onClick={() => pick(a)}
            draggable
            onDragStart={e => { e.dataTransfer.setData('text/plain', a.id); e.dataTransfer.effectAllowed = 'copy'; set({ placing: a }); }}
          >
            {all.cad.includes(a) && <span className={s.badge}>CAD</span>}
            <span className={s.ico}><CatalogIcon shape={shapeOf(a)} /></span>
            <span className={s.name}>{a.name}</span>
            <span className={s.size}>{fmt(a.size.w)} × {fmt(a.size.d)} m</span>
          </button>
        ))}
        {list.length === 0 && <div className={s.empty}>{chip === 'cad' ? 'No CAD models yet' : 'No matches'}</div>}
      </div>
      {err && <div className={s.error} role="alert">{err}</div>}
      <button className={s.import} disabled={busy} onClick={() => file.current?.click()}>
        {busy ? <><Loader2 size={15} className={s.spin} /> Importing…</> : <><Upload size={15} /> Import CAD</>}
      </button>
      <input ref={file} type="file" accept=".step,.stp,.glb,.gltf,.stl,.obj" hidden onChange={e => onFile(e.target.files?.[0])} />
    </aside>
  );
}
