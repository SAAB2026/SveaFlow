import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { Search, ChevronRight, Upload, FileImage, Loader2, X } from 'lucide-react';
import { useStore } from '../core/store';
import type { AssetDef, Category } from '../core/types';
import { CATALOG, CAD_ASSETS } from '../catalog/catalog';
import { sizeClass, SIZE_HINT } from '../analysis/status';
import { siteGroups, isSiteAsset, moverOf, type SiteGroupId } from '../catalog/siteCatalog';
import { importCadFile, type CadStage } from '../import/cad';
import { needsRehydrate, rehydrateImportedAssets } from '../import/assetStore';
import AssetThumb from '../render/AssetThumb';
import ProjectMenu from './ProjectMenu';
import Outliner, { SiteTile } from './Outliner';
import s from './Catalog.module.css';

type GroupId = 'cad' | 'machines' | 'jigs' | 'products' | 'benches' | 'storage' | 'robots' | 'logistics' | SiteGroupId;
const GROUPS: { id: Exclude<GroupId, SiteGroupId>; name: string }[] = [
  { id: 'cad', name: 'CAD' }, { id: 'machines', name: 'Machines' }, { id: 'jigs', name: 'Jigs' }, { id: 'products', name: 'Aircraft' },
  { id: 'benches', name: 'Benches' }, { id: 'storage', name: 'Storage' }, { id: 'robots', name: 'Robots' },
  { id: 'logistics', name: 'Logistics' },
];
const GROUP_OF: Record<Category, Exclude<GroupId, 'cad' | SiteGroupId>> = {
  machine: 'machines', utility: 'machines', jig: 'jigs', bench: 'benches', storage: 'storage', cabinet: 'storage',
  generic: 'storage', robot: 'robots', safety: 'robots', transport: 'logistics', product: 'products',
};
const SIDEBAR_W = '280px';
const STAGE_TEXT: Record<CadStage, string> = { read: 'Opening', mesh: 'Reading geometry', pack: 'Preparing' };
const hinted = { hall: false, site: false };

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
const sourceTag = (a: AssetDef) =>
  a.provenance.source === 'cad' || a.model.kind === 'glb' ? 'CAD' : a.provenance.source === 'catalog' ? '' : a.provenance.source === 'drawing' ? 'Drawing' : 'Custom';

interface Peek { asset: AssetDef; top: number }

const Thumb = ({ asset, size }: { asset: AssetDef; size: number }) =>
  isSiteAsset(asset) ? <SiteTile asset={asset} size={size} /> : <AssetThumb asset={asset} size={size} />;

export default function Catalog() {
  const library = useStore(st => st.project.library);
  // The world view zooms out past the site, so it offers the site library too.
  const onSite = useStore(st => st.view === 'site' || st.view === 'world');
  const placing = useStore(st => st.placing);
  const tab = useStore(st => st.sidebarTab);
  const set = useStore(st => st.set);
  const apply = useStore(st => st.apply);

  const [q, setQ] = useState('');
  const [closed, setClosed] = useState<Set<GroupId>>(() => new Set());
  const [stage, setStage] = useState<CadStage | null>(null);
  const busy = stage !== null;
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

  // Imported models are stored by asset id; a loaded project gets live URLs for them again.
  useEffect(() => {
    let running = false;
    const check = async () => {
      const p = useStore.getState().project;
      if (running || !needsRehydrate(p.library)) return;
      running = true;
      try {
        const next = await rehydrateImportedAssets(p);
        if (next !== p) {
          const urls = new Map(next.library.map(a => [a.id, a.model]));
          // Not an edit, so it bypasses history; only the model URLs change.
          useStore.setState(st => ({ project: { ...st.project, library: st.project.library.map(a => (urls.has(a.id) ? { ...a, model: urls.get(a.id)! } : a)) } }));
        }
      } finally {
        running = false;
      }
    };
    void check();
    return useStore.subscribe((st, prev) => { if (st.project.library !== prev.project.library) void check(); });
  }, []);

  // Keep the picked-up row in view (e.g. right after a CAD import).
  useEffect(() => {
    if (!placing || tab !== 'library') return;
    scroller.current?.querySelector<HTMLElement>(`[data-asset="${CSS.escape(placing.id)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [placing, tab]);

  const groups = useMemo(() => {
    const t = q.trim().toLowerCase();
    const match = (a: AssetDef, g: string) => !t || a.name.toLowerCase().includes(t) || a.category.includes(t) || g.toLowerCase().includes(t);
    if (onSite) return siteGroups().map(g => ({ ...g, items: g.items.filter(a => match(a, g.name)) })).filter(g => g.items.length > 0);
    const seen = new Set<string>();
    const cad = [...CAD_ASSETS, ...library].filter(a => !seen.has(a.id) && !!seen.add(a.id));
    return GROUPS.map(g => {
      const pool = g.id === 'cad' ? cad : CATALOG.filter(a => !seen.has(a.id) && GROUP_OF[a.category] === g.id);
      return { ...g, items: pool.filter(a => match(a, g.name)) };
    }).filter(g => g.items.length > 0);
  }, [library, q, onSite]);
  const searching = q.trim().length > 0;

  const toast = (msg: string) => {
    set({ toast: msg });
    window.setTimeout(() => { if (useStore.getState().toast === msg) set({ toast: null }); }, 2200);
  };

  const hint = (site: boolean) => {
    const k = site ? 'site' : 'hall';
    if (hinted[k]) return;
    hinted[k] = true;
    toast('Click to place');
  };

  /** Site things are placed in the site view, so a pick from the world view flies there. */
  const toSite = () => (useStore.getState().view === 'world' ? { view: 'site' as const } : {});

  const pick = (a: AssetDef) => {
    if (moverOf(a.id)) { set({ panel: 'flow', placing: null }); return; }
    if (useStore.getState().placing?.id === a.id) { set({ placing: null }); return; }
    set({ placing: a, tool: 'select', ...toSite() });
    hint(isSiteAsset(a));
  };

  const onDragStart = (e: DragEvent<HTMLButtonElement>, a: AssetDef) => {
    hidePeek();
    if (moverOf(a.id)) { e.preventDefault(); return; }
    e.dataTransfer.setData('application/x-sveaflow-asset', a.id);
    e.dataTransfer.setData('text/plain', a.id);
    e.dataTransfer.effectAllowed = 'copy';
    const tile = e.currentTarget.querySelector<HTMLElement>('[data-tile]');
    if (tile) e.dataTransfer.setDragImage(tile, tile.offsetWidth / 2, tile.offsetHeight / 2);
    set({ placing: a, tool: 'select', ...toSite() });
  };

  const showPeek = (a: AssetDef, el: HTMLElement) => {
    window.clearTimeout(peekTimer.current);
    const r = el.getBoundingClientRect();
    const top = Math.max(8, Math.min(window.innerHeight - 220, r.top + r.height / 2 - 100));
    peekTimer.current = window.setTimeout(() => setPeek({ asset: a, top }), peek ? 0 : 280);
  };
  const hidePeek = () => { window.clearTimeout(peekTimer.current); setPeek(null); };

  const toggle = (id: GroupId) => setClosed(c => { const n = new Set(c); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const onFile = async (f?: File) => {
    if (!f) return;
    setStage('read'); setErr('');
    try {
      const asset = await importCadFile(f, setStage);
      apply({ t: 'addAsset', asset }, `Import ${asset.name}`);
      setQ('');
      setClosed(c => { const n = new Set(c); n.delete('cad'); return n; });
      const v = useStore.getState().view;
      if (v === 'site' || v === 'world') { toast(`${asset.name} added to the library`); return; }
      set({ placing: asset, tool: 'select', sidebarTab: 'library' });
      hint(false);
    } catch (e) {
      setErr(e instanceof Error && e.message ? e.message : 'That file could not be opened. Try exporting it again as STEP or GLB.');
    } finally {
      setStage(null);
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
        <ProjectMenu />
      </header>

      <div className={s.tabs} data-tab={tab} role="tablist" aria-label="Sidebar view">
        <button role="tab" aria-selected={tab === 'library'} className={`${s.tab} ${tab === 'library' ? s.tabOn : ''}`} onClick={() => set({ sidebarTab: 'library' })}>Library</button>
        <button role="tab" aria-selected={tab === 'hall'} className={`${s.tab} ${tab === 'hall' ? s.tabOn : ''}`} onClick={() => { hidePeek(); set({ sidebarTab: 'hall' }); }}>
          {onSite ? 'On site' : 'In building'}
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
              aria-label="Search library"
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
                  </button>
                  {open && g.items.map(a => {
                    const mover = !!moverOf(a.id);
                    const size = sizeClass(a.size);
                    return (
                      <button
                        key={a.id}
                        data-asset={a.id}
                        className={`${s.row} ${placing?.id === a.id ? s.rowOn : ''}`}
                        onClick={() => pick(a)}
                        draggable={!mover}
                        onDragStart={e => onDragStart(e, a)}
                        onDragEnd={e => { if (e.dataTransfer.dropEffect === 'none' && useStore.getState().placing?.id === a.id) set({ placing: null }); }}
                        onMouseEnter={e => showPeek(a, e.currentTarget)}
                        onMouseLeave={hidePeek}
                        aria-pressed={mover ? undefined : placing?.id === a.id}
                      >
                        <span className={s.tile} data-tile><Thumb asset={a} size={36} /></span>
                        <span className={s.name}>{a.name}</span>
                        {a.category !== ('site' as typeof a.category) && !mover && <span className={s.size} title={SIZE_HINT[size]}>{size}</span>}
                      </button>
                    );
                  })}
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
        <button className={s.footRow} disabled={busy} onClick={() => file.current?.click()} data-cad-status={stage ?? undefined} aria-busy={busy || undefined}>
          {busy ? <Loader2 size={15} className={s.spin} /> : <Upload size={15} />}
          <span aria-live="polite">{stage ? `${STAGE_TEXT[stage]}…` : 'Import CAD'}</span>
        </button>
        <button className={s.footRow} onClick={() => set({ modal: 'import' })}>
          <FileImage size={15} />
          <span>Import drawing</span>
        </button>
        <input ref={file} type="file" accept=".step,.stp,.igs,.iges,.glb,.gltf,.stl,.obj" hidden onChange={e => onFile(e.target.files?.[0])} />
      </footer>

      {peek && tab === 'library' && (
        <div className={s.peek} style={{ top: peek.top }} aria-hidden="true">
          <div className={s.peekStage}><Thumb asset={peek.asset} size={120} /></div>
          <div className={s.peekName}>{peek.asset.name}</div>
          {moverOf(peek.asset.id) && <div className={s.peekNote}>Plan routes</div>}
          <div className={s.peekMeta}>
            <span>{sizeText(peek.asset, peek.asset.size.h)}</span>
            {sourceTag(peek.asset) && <span className={s.peekTag}>{sourceTag(peek.asset)}</span>}
          </div>
        </div>
      )}
    </aside>
  );
}
