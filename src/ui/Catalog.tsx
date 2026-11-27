import { useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent } from 'react';
import { Search, ChevronRight, Upload, FileImage, Loader2, X } from 'lucide-react';
import { useStore } from '../core/store';
import type { AssetDef, Category } from '../core/types';
import { CATALOG, CAD_ASSETS } from '../catalog/catalog';
import { importCadFile } from '../import/cad';
import AssetThumb from '../render/AssetThumb';
import { LogoGlyph } from './catalogIcons';
import Outliner from './Outliner';
import s from './Catalog.module.css';

type GroupId = 'cad' | 'machines' | 'jigs' | 'benches' | 'storage' | 'robots' | 'logistics';
const GROUPS: { id: GroupId; name: string }[] = [
  { id: 'cad', name: 'CAD' }, { id: 'machines', name: 'Machines' }, { id: 'jigs', name: 'Jigs' },
  { id: 'benches', name: 'Benches' }, { id: 'storage', name: 'Storage' }, { id: 'robots', name: 'Robots' },
  { id: 'logistics', name: 'Logistics' },
];
const GROUP_OF: Record<Category, Exclude<GroupId, 'cad'>> = {
  machine: 'machines', utility: 'machines', jig: 'jigs', bench: 'benches', storage: 'storage', cabinet: 'storage',
  generic: 'storage', robot: 'robots', safety: 'robots', transport: 'logistics',
};
const TINT: Record<Exclude<GroupId, 'cad'>, string> = {
  machines: '#2563eb', jigs: '#7c3aed', benches: '#d97706', storage: '#64748b', robots: '#0891b2', logistics: '#ca8a04',
};
const SIDEBAR_W = '280px';
let hinted = false;

const trim = (n: number) => String(Math.round(n * 100) / 100);
/** Footprint as "w × d m"; very small parts read better in centimetres. */
function sizeText(a: { size: { w: number; d: number } }, withH?: number) {
  const { w, d } = a.size;
  if (Math.max(w, d, withH ?? 0) < 0.5) {
    const cm = (n: number) => Math.round(n * 100);
    return `${cm(w)} × ${cm(d)}${withH != null ? ` × ${cm(withH)}` : ''} cm`;
  }
  return `${trim(w)} × ${trim(d)}${withH != null ? ` × ${trim(withH)}` : ''} m`;
}
const tintOf = (a: AssetDef) => TINT[GROUP_OF[a.category] ?? 'storage'];
const sourceTag = (a: AssetDef) =>
  a.provenance.source === 'cad' || a.model.kind === 'glb' ? 'CAD' : a.provenance.source === 'catalog' ? 'Catalog' : a.provenance.source === 'drawing' ? 'Drawing' : 'Custom';

interface Peek { asset: AssetDef; top: number }

export default function Catalog() {
  const name = useStore(st => st.project.name);
  const library = useStore(st => st.project.library);
  const count = useStore(st => st.project.items.length);
  const placing = useStore(st => st.placing);
  const tab = useStore(st => st.sidebarTab);
  const set = useStore(st => st.set);
  const apply = useStore(st => st.apply);

  const [q, setQ] = useState('');
  const [closed, setClosed] = useState<Set<GroupId>>(() => new Set());
  const [renaming, setRenaming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [peek, setPeek] = useState<Peek | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const hovered = useRef(false);
  const peekTimer = useRef<number>(0);

  useEffect(() => {
    const root = document.documentElement.style;
    root.setProperty('--sidebar-w', SIDEBAR_W);
    root.setProperty('--catalog-w', SIDEBAR_W);
  }, []);

  // Ctrl+F searches the library while the pointer is over the sidebar.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!hovered.current || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'f') return;
      e.preventDefault();
      useStore.getState().set({ sidebarTab: 'library' });
      requestAnimationFrame(() => search.current?.focus());
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => () => window.clearTimeout(peekTimer.current), []);

  // Keep the picked-up row in view (e.g. right after a CAD import).
  useEffect(() => {
    if (!placing || tab !== 'library') return;
    scroller.current?.querySelector<HTMLElement>(`[data-asset="${CSS.escape(placing.id)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [placing, tab]);

  const groups = useMemo(() => {
    const seen = new Set<string>();
    const cad = [...CAD_ASSETS, ...library].filter(a => !seen.has(a.id) && !!seen.add(a.id));
    const t = q.trim().toLowerCase();
    const match = (a: AssetDef, g: string) => !t || a.name.toLowerCase().includes(t) || a.category.includes(t) || g.toLowerCase().includes(t);
    return GROUPS.map(g => {
      const pool = g.id === 'cad' ? cad : CATALOG.filter(a => !seen.has(a.id) && GROUP_OF[a.category] === g.id);
      return { ...g, items: pool.filter(a => match(a, g.name)) };
    }).filter(g => g.items.length > 0);
  }, [library, q]);
  const searching = q.trim().length > 0;

  const toast = (msg: string) => {
    set({ toast: msg });
    window.setTimeout(() => { if (useStore.getState().toast === msg) set({ toast: null }); }, 2200);
  };

  const pick = (a: AssetDef) => {
    if (useStore.getState().placing?.id === a.id) { set({ placing: null }); return; }
    set({ placing: a, tool: 'select' });
    if (!hinted) { hinted = true; toast('Click in the hall to place'); }
  };

  const onDragStart = (e: DragEvent<HTMLButtonElement>, a: AssetDef) => {
    hidePeek();
    e.dataTransfer.setData('application/x-sveaflow-asset', a.id);
    e.dataTransfer.setData('text/plain', a.id);
    e.dataTransfer.effectAllowed = 'copy';
    const tile = e.currentTarget.querySelector<HTMLElement>('[data-tile]');
    if (tile) e.dataTransfer.setDragImage(tile, tile.offsetWidth / 2, tile.offsetHeight / 2);
    set({ placing: a, tool: 'select' });
  };

  const showPeek = (a: AssetDef, el: HTMLElement) => {
    window.clearTimeout(peekTimer.current);
    const r = el.getBoundingClientRect();
    const top = Math.max(8, Math.min(window.innerHeight - 220, r.top + r.height / 2 - 100));
    peekTimer.current = window.setTimeout(() => setPeek({ asset: a, top }), peek ? 0 : 280);
  };
  const hidePeek = () => { window.clearTimeout(peekTimer.current); setPeek(null); };

  const toggle = (id: GroupId) => setClosed(c => { const n = new Set(c); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const commitName = (v: string) => {
    setRenaming(false);
    const next = v.trim();
    if (next && next !== name) apply({ t: 'rename', name: next }, 'Rename project');
  };

  const onFile = async (f?: File) => {
    if (!f) return;
    setBusy(true); setErr('');
    try {
      const asset = await importCadFile(f);
      apply({ t: 'addAsset', asset }, `Import ${asset.name}`);
      set({ placing: asset, tool: 'select', sidebarTab: 'library' });
      setQ('');
      setClosed(c => { const n = new Set(c); n.delete('cad'); return n; });
      if (!hinted) { hinted = true; toast('Click in the hall to place'); }
    } catch (e) {
      setErr(e instanceof Error && e.message ? e.message : 'That file could not be opened. Try exporting it again as STEP or GLB.');
    } finally {
      setBusy(false);
      if (file.current) file.current.value = '';
    }
  };

  return (
    <aside
      className={s.panel}
      aria-label="Sidebar"
      onMouseEnter={() => { hovered.current = true; }}
      onMouseLeave={() => { hovered.current = false; hidePeek(); }}
    >
      <header className={s.brand}>
        <span className={s.mark}><LogoGlyph size={18} /></span>
        <div className={s.brandText}>
          <span className={s.product}>SveaFlow</span>
          {renaming ? (
            <input
              className={s.rename}
              defaultValue={name}
              autoFocus
              aria-label="Project name"
              onFocus={e => e.currentTarget.select()}
              onBlur={e => commitName(e.currentTarget.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') commitName(e.currentTarget.value);
                else if (e.key === 'Escape') { e.stopPropagation(); setRenaming(false); }
              }}
            />
          ) : (
            <span className={s.project} title="Double-click to rename" onDoubleClick={() => setRenaming(true)}>{name}</span>
          )}
        </div>
      </header>

      <div className={s.tabs} data-tab={tab} role="tablist" aria-label="Sidebar view">
        <button role="tab" aria-selected={tab === 'library'} className={`${s.tab} ${tab === 'library' ? s.tabOn : ''}`} onClick={() => set({ sidebarTab: 'library' })}>Library</button>
        <button role="tab" aria-selected={tab === 'hall'} className={`${s.tab} ${tab === 'hall' ? s.tabOn : ''}`} onClick={() => { hidePeek(); set({ sidebarTab: 'hall' }); }}>
          In hall <span className={s.tabCount}>{count}</span>
        </button>
      </div>

      {tab === 'library' ? (
        <>
          <label className={s.search}>
            <Search size={14} />
            <input
              ref={search}
              value={q}
              onChange={e => setQ(e.target.value)}
              onKeyDown={e => { if (e.key === 'Escape' && q) { e.stopPropagation(); setQ(''); } }}
              placeholder="Search"
              aria-label="Search equipment"
            />
            {q && <button className={s.clear} onClick={() => { setQ(''); search.current?.focus(); }} aria-label="Clear search"><X size={13} /></button>}
          </label>

          <div className={s.scroll} ref={scroller} onScroll={hidePeek}>
            {groups.map(g => {
              const open = searching || !closed.has(g.id);
              return (
                <section key={g.id} className={s.group}>
                  <button className={`${s.groupHead} ${open ? s.open : ''}`} onClick={() => toggle(g.id)} aria-expanded={open}>
                    <ChevronRight size={14} className={s.chev} />
                    <span>{g.name}</span>
                    <span className={s.count}>{g.items.length}</span>
                  </button>
                  {open && g.items.map(a => (
                    <button
                      key={a.id}
                      data-asset={a.id}
                      className={`${s.row} ${placing?.id === a.id ? s.rowOn : ''}`}
                      style={{ '--tint': tintOf(a) } as CSSProperties}
                      onClick={() => pick(a)}
                      draggable
                      onDragStart={e => onDragStart(e, a)}
                      onMouseEnter={e => showPeek(a, e.currentTarget)}
                      onMouseLeave={hidePeek}
                      aria-pressed={placing?.id === a.id}
                    >
                      <span className={s.tile} data-tile><AssetThumb asset={a} size={40} /></span>
                      <span className={s.text}>
                        <span className={s.name}>{a.name}</span>
                        <span className={s.meta}>
                          <span className={s.dims}>{sizeText(a)}</span>
                          {g.id === 'cad' && <span className={s.cadTag}>CAD</span>}
                        </span>
                      </span>
                    </button>
                  ))}
                </section>
              );
            })}
          </div>
        </>
      ) : (
        <Outliner />
      )}

      <footer className={s.foot}>
        {err && (
          <button className={s.error} role="alert" onClick={() => setErr('')} title="Dismiss">{err}</button>
        )}
        <button className={s.footRow} disabled={busy} onClick={() => file.current?.click()}>
          {busy ? <Loader2 size={15} className={s.spin} /> : <Upload size={15} />}
          <span>Import CAD</span>
        </button>
        <button className={s.footRow} onClick={() => set({ modal: 'import' })}>
          <FileImage size={15} />
          <span>Import drawing</span>
        </button>
        <input ref={file} type="file" accept=".step,.stp,.glb,.gltf,.stl,.obj" hidden onChange={e => onFile(e.target.files?.[0])} />
      </footer>

      {peek && tab === 'library' && (
        <div className={s.peek} style={{ top: peek.top, '--tint': tintOf(peek.asset) } as CSSProperties} aria-hidden="true">
          <div className={s.peekStage}><AssetThumb asset={peek.asset} size={120} /></div>
          <div className={s.peekName}>{peek.asset.name}</div>
          <div className={s.peekMeta}>
            <span>{sizeText(peek.asset, peek.asset.size.h)}</span>
            <span className={s.peekTag}>{sourceTag(peek.asset)}</span>
          </div>
        </div>
      )}
    </aside>
  );
}
