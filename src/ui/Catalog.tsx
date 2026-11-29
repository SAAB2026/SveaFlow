import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { Search, ChevronLeft, ChevronRight, Upload, FileImage, Loader2, X, Sparkles, SearchX } from 'lucide-react';
import { useStore } from '../core/store';
import type { AssetDef, Category } from '../core/types';
import { CATALOG, CAD_ASSETS, SEARCH_KEYWORDS, getAsset } from '../catalog/catalog';
import { useHotbar } from './Hotbar';
import { sizeClass, SIZE_HINT } from '../analysis/status';
import { siteGroups, isSiteAsset, moverOf, siteKeywords, type SiteGroupId } from '../catalog/siteCatalog';
import type { CadStage } from '../import/cad';
import { needsRehydrate, rehydrateImportedAssets } from '../import/assetStore';
import AssetThumb from '../render/AssetThumb';
import ProjectMenu from './ProjectMenu';
import Outliner, { SiteTile } from './Outliner';
import { handoff } from './handoff';
import { outdoorKeywords, parkedGroup } from '../outdoor/assets';
import s from './Catalog.module.css';

type GroupId = 'suggested' | 'recent' | 'cad' | 'machines' | 'jigs' | 'products' | 'benches' | 'storage' | 'robots' | 'logistics' | SiteGroupId | 'parked';
const GROUPS: { id: Exclude<GroupId, SiteGroupId | 'suggested' | 'recent'>; name: string }[] = [
  { id: 'cad', name: 'CAD' }, { id: 'machines', name: 'Machines' }, { id: 'jigs', name: 'Jigs' }, { id: 'products', name: 'Aircraft' },
  { id: 'benches', name: 'Benches' }, { id: 'storage', name: 'Storage' }, { id: 'robots', name: 'Robots' },
  { id: 'logistics', name: 'Logistics' },
];
const GROUP_OF: Record<Category, Exclude<GroupId, 'cad' | 'suggested' | 'recent' | SiteGroupId>> = {
  machine: 'machines', utility: 'machines', jig: 'jigs', bench: 'benches', storage: 'storage', cabinet: 'storage',
  generic: 'storage', robot: 'robots', safety: 'robots', transport: 'logistics', product: 'products',
};
const SIDEBAR_W = '280px';
const STAGE_TEXT: Record<CadStage, string> = { read: 'Opening', mesh: 'Reading geometry', pack: 'Preparing' };
const hinted = { hall: false, site: false, mover: false };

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

/** Lowercase and strip diacritics, so "fras" finds "fräs". */
const fold = (x: string) => x.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
/** True when a is within one edit (insert, delete, substitute, swap) of b. */
function near(a: string, b: string) {
  if (a === b) return true;
  const d = a.length - b.length;
  if (Math.abs(d) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (d === 0) return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  return d > 0 ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}
/** Every query word must appear in the text or be a near typo of one of its words. */
function matches(hay: string, query: string) {
  const words = hay.split(/[^a-z0-9]+/).filter(Boolean);
  return query.split(/\s+/).filter(Boolean).every(w =>
    hay.includes(w) || (w.length >= 4 && words.some(h => near(w, h) || (h.length > w.length && near(w, h.slice(0, w.length))))));
}

/** How closely a name answers the query: 3 every word is a whole word of it, 2 starts one, 1 inside it, 0 elsewhere. */
function nameRank(name: string, query: string) {
  const words = name.split(/[^a-z0-9]+/).filter(Boolean);
  const q = query.split(/\s+/).filter(Boolean);
  if (q.every(w => words.includes(w))) return 3;
  if (q.every(w => words.some(h => h.startsWith(w)))) return 2;
  return q.every(w => name.includes(w)) ? 1 : 0;
}

const SUGGEST: Record<string, string[]> = {
  jig: ['tool-cart', 'parts-rack', 'work-platform', 'person'],
  machine: ['cabinet', 'person', 'bin', 'trolley'],
  utility: ['person', 'cabinet', 'bin', 'trolley'],
  bench: ['cabinet', 'trolley', 'bin', 'person'],
  storage: ['pallet', 'forklift', 'person', 'trolley'],
  cabinet: ['bench', 'person', 'bin', 'trolley'],
  transport: ['pallet', 'rack', 'person', 'bin'],
  robot: ['person', 'bin', 'cabinet', 'pallet'],
  product: ['jig-wing', 'work-platform', 'tool-cart', 'person'],
  safety: ['bench', 'cabinet', 'bin', 'trolley'],
  generic: ['bench', 'cabinet', 'person', 'bin'],
};
const SITE_SUGGEST = ['site-parking', 'site-dock', 'site-tree', 'site-container'];
const SPARK = 'Suggested for the selection';

interface Peek { asset: AssetDef; top: number }

const Thumb = ({ asset, size }: { asset: AssetDef; size: number }) =>
  isSiteAsset(asset) ? <SiteTile asset={asset} size={size} /> : <AssetThumb asset={asset} size={size} />;

export default function Catalog({ rail = true, onRail }: { rail?: boolean; onRail?: () => void } = {}) {
  const library = useStore(st => st.project.library);
  // The world view zooms out past the site, so it offers the site library too.
  const onSite = useStore(st => st.view === 'site' || st.view === 'world');
  const placing = useStore(st => st.placing);
  const tab = useStore(st => st.sidebarTab);
  const selKey = useStore(st => st.project.items.filter(i => st.selection.includes(i.id)).map(i => i.assetId).join('|'));
  const siteSel = useStore(st => st.selection.length > 0 && st.project.buildings.some(b => st.selection.includes(b.id)));
  const recentIds = useHotbar(h => (onSite ? h.lists.site : h.lists.building));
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
  // Previews wait for a real pointer move over the list, so a pointer that was resting where the list appears (after
  // the start screen's button, or while results change) opens none.
  const armed = useRef(false);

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
  // A row that filtering or switching lists removes cannot fire mouseleave, so drop its preview here.
  useEffect(() => { window.clearTimeout(peekTimer.current); setPeek(null); armed.current = false; }, [q, onSite]);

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

  const searching = q.trim().length > 0;
  const groups = useMemo(() => {
    const t = fold(q.trim());
    const match = (a: AssetDef, g: string) =>
      !t || matches(fold(`${a.name} ${a.category} ${g} ${isSiteAsset(a) ? siteKeywords(a) : SEARCH_KEYWORDS[a.id] ?? outdoorKeywords(a)}`), t);
    // While searching, the closest names lead: within each group, and the group holding the best one goes first.
    const byRank = <G extends { items: AssetDef[] }>(list: G[]): G[] => {
      if (!t) return list;
      const r = (a: AssetDef) => nameRank(fold(a.name), t);
      return list
        .map(g => ({ ...g, items: [...g.items].sort((a, b) => r(b) - r(a)) }))
        .sort((a, b) => r(b.items[0]) - r(a.items[0]));
    };
    if (onSite) return byRank([...siteGroups(), parkedGroup()].map(g => ({ ...g, items: g.items.filter(a => match(a, g.name)) })).filter(g => g.items.length > 0));
    const seen = new Set<string>();
    const cad = [...CAD_ASSETS, ...library].filter(a => !seen.has(a.id) && !!seen.add(a.id));
    return byRank(GROUPS.map(g => {
      const pool = g.id === 'cad' ? cad : CATALOG.filter(a => !seen.has(a.id) && GROUP_OF[a.category] === g.id);
      return { ...g, items: pool.filter(a => match(a, g.name)) };
    }).filter(g => g.items.length > 0));
  }, [library, q, onSite]);

  // Suggested (needs a selection) and Recent sit above the groups; both hide while searching.
  const top = useMemo(() => {
    if (searching) return [];
    const lookup = (ids: string[]) => ids.map(id => getAsset(id, library) ?? siteGroups().flatMap(g => g.items).find(a => a.id === id)).filter((a): a is AssetDef => !!a);
    const out: { id: 'suggested' | 'recent'; name: string; items: AssetDef[] }[] = [];
    const sug: string[] = [];
    if (onSite) { if (siteSel) sug.push(...SITE_SUGGEST); }
    else if (selKey) {
      const own = new Set(selKey.split('|'));
      for (const id of own) {
        const c = getAsset(id, library)?.category;
        for (const x of (c && SUGGEST[c]) || []) if (!own.has(x) && !sug.includes(x)) sug.push(x);
      }
    }
    const items = lookup(sug).slice(0, 4);
    if (items.length) out.push({ id: 'suggested', name: 'Suggested', items });
    const used = new Set(items.map(a => a.id));
    const rec = lookup(recentIds).filter(a => !used.has(a.id)).slice(0, 4);
    if (rec.length) out.push({ id: 'recent', name: 'Recent', items: rec });
    return out;
  }, [searching, onSite, siteSel, selKey, library, recentIds]);
  // Rows never move under the pointer: while it is over the list, Suggested and Recent keep their rows until it leaves.
  const [overList, setOverList] = useState(false);
  const steadyTop = useRef(top);
  if (!overList || searching) steadyTop.current = top;
  const allGroups = [...steadyTop.current, ...groups];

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
    if (moverOf(a.id)) {
      set({ panel: 'flow', placing: null });
      if (!hinted.mover) { hinted.mover = true; toast('Vehicles and people move along routes'); }
      return;
    }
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
    if (!armed.current) return;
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
      const { importCadFile } = await import('../import/cad');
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

      {onRail && (
        <button className="rail-tab" data-chrome aria-label={rail ? 'Hide library' : 'Show library'} title={rail ? 'Hide library' : 'Show library'}
          aria-expanded={rail} onClick={onRail}>
          {rail ? <ChevronLeft size={15} aria-hidden /> : <ChevronRight size={15} aria-hidden />}
        </button>
      )}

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

          <div className={s.scroll} ref={scroller} onScroll={hidePeek} onPointerEnter={() => setOverList(true)} onPointerLeave={() => { setOverList(false); armed.current = false; }}>
            {allGroups.map(g => {
              const open = searching || !closed.has(g.id);
              return (
                <section key={g.id} className={s.group}>
                  <button className={`${s.groupHead} ${open ? s.open : ''}`} onClick={() => toggle(g.id)} aria-expanded={open}>
                    <ChevronRight size={14} className={s.chev} />
                    <span>{g.name}</span>
                    {g.id === 'suggested' && <Sparkles size={12} className={s.spark} aria-label={SPARK} />}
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
                        onPointerMove={e => { if (!armed.current) { armed.current = true; showPeek(a, e.currentTarget); } }}
                        onMouseLeave={hidePeek}
                        aria-pressed={mover ? undefined : placing?.id === a.id}
                      >
                        <span className={s.tile} data-tile><Thumb asset={a} size={36} /></span>
                        <span className={s.name}>{a.name}</span>
                        {!onSite && <span className={s.size} title={SIZE_HINT[size]}>{size}</span>}
                        {mover && <span className={s.size}>Route</span>}
                      </button>
                    );
                  })}
                </section>
              );
            })}
            {searching && groups.length === 0 && (
              <div className={s.empty}>
                <SearchX size={18} aria-hidden="true" />
                <p>Nothing matches “{q.trim()}”.</p>
                <button className={s.askBtn} onClick={() => { handoff({ assistantText: q.trim() }); set({ modal: 'assistant' }); }}>Ask instead</button>
              </div>
            )}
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
        <div className={onSite ? `${s.peek} ${s.peekSite}` : s.peek} style={{ top: peek.top }} aria-hidden="true">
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
