import { useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { Building, Factory, Layers, Minus, PaintBucket, Plane, Plus, SquareParking, Warehouse, Wrench, Zap, type LucideIcon } from 'lucide-react';
import { useStore, uid, type Op } from '../core/store';
import { replaceProject } from './UndoToast';
import { asSiteProject, buildingFootprint, resolvedBuildings } from '../core/site';
import { footprint } from '../core/geometry';
import { getAsset } from '../catalog/catalog';
import { PARKING_DECKS, TEMPLATES, buildingFromTemplate } from '../data/templates';
import { MAX_LEVELS, levelCount, levelHeight } from '../core/levels';
import type { Building as BuildingT, BuildingDoc, BuildingKind, Project, Site, SiteElement, Vec2 } from '../core/types';
import s from './TemplateGallery.module.css';
import CloseButton from './CloseButton';
import { useFocusTrap } from './useFocusTrap';

// Template gallery: start a new site from a building template, or add a building to the current site.

export type GalleryMode = 'building' | 'site';
interface GalleryState {
  open: boolean;
  mode: GalleryMode;
  set: (patch: Partial<Pick<GalleryState, 'open' | 'mode'>>) => void;
}
export const galleryStore = create<GalleryState>()(set => ({ open: false, mode: 'building', set: patch => set(patch) }));
export const openGallery = (mode: GalleryMode) => galleryStore.getState().set({ open: true, mode });

export const KIND_ICON: Record<BuildingKind, LucideIcon> = {
  workshop: Wrench, assembly: Factory, warehouse: Warehouse, office: Building, paint: PaintBucket, utility: Zap, hangar: Plane, composite: Layers,
  parking: SquareParking,
};

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function toast(msg: string) {
  useStore.getState().set({ toast: msg });
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { if (useStore.getState().toast === msg) useStore.getState().set({ toast: null }); }, 2200);
}

/** Size class of a building by floor area. */
export function hallClass(w: number, d: number): 'S' | 'M' | 'L' | 'XL' {
  const a = w * d;
  return a < 400 ? 'S' : a < 1200 ? 'M' : a < 3000 ? 'L' : 'XL';
}

// ---- Placement on the site ----

interface Box { x0: number; y0: number; x1: number; y1: number }
const boxOf = (pts: Vec2[]): Box => ({
  x0: Math.min(...pts.map(p => p.x)), y0: Math.min(...pts.map(p => p.y)),
  x1: Math.max(...pts.map(p => p.x)), y1: Math.max(...pts.map(p => p.y)),
});

function obstacles(p: Project): Box[] {
  const out = resolvedBuildings(p).map(b => boxOf(buildingFootprint(b)));
  for (const e of p.site.elements) {
    if (e.path && e.path.length > 1) {
      const hw = (e.width ?? 4) / 2;
      for (let i = 0; i < e.path.length - 1; i++) {
        const b = boxOf([e.path[i], e.path[i + 1]]);
        out.push({ x0: b.x0 - hw, y0: b.y0 - hw, x1: b.x1 + hw, y1: b.y1 + hw });
      }
    } else if (e.polygon && e.polygon.length > 2) out.push(boxOf(e.polygon));
  }
  return out;
}

const GAP = 4, EDGE = 6, STEP = 2;

/** First free spot on a 2 m grid (rows top to bottom, left to right), growing the site if it is full. */
export function findSpot(p: Project, w: number, d: number): { origin: Vec2; site: Site } {
  const obs = obstacles(p);
  const free = (x: number, y: number) => obs.every(o => x + w + GAP <= o.x0 || x - GAP >= o.x1 || y + d + GAP <= o.y0 || y - GAP >= o.y1);
  const scan = (W: number, D: number): Vec2 | null => {
    for (let y = EDGE; y + d <= D - EDGE; y += STEP)
      for (let x = EDGE; x + w <= W - EDGE; x += STEP) if (free(x, y)) return { x, y };
    return null;
  };
  const { width: W, depth: D } = p.site;
  const here = scan(W, D);
  if (here) return { origin: here, site: p.site };
  const options = [{ W: Math.ceil(W + w + GAP + EDGE), D }, { W, D: Math.ceil(D + d + GAP + EDGE) }]
    .map(o => ({ ...o, at: scan(o.W, o.D) }))
    .filter((o): o is { W: number; D: number; at: Vec2 } => !!o.at)
    .sort((a, b) => a.W * a.D - b.W * b.D);
  if (options[0]) return { origin: options[0].at, site: { ...p.site, width: options[0].W, depth: options[0].D } };
  // Past everything on the right.
  const right = Math.max(W, ...obs.map(o => o.x1));
  const x = Math.ceil((right + GAP) / STEP) * STEP;
  return { origin: { x, y: EDGE }, site: { ...p.site, width: x + w + EDGE, depth: Math.max(D, EDGE * 2 + d) } };
}

const uniqueName = (names: string[], base: string) => {
  if (!names.includes(base)) return base;
  let n = 2;
  while (names.includes(`${base} ${n}`)) n++;
  return `${base} ${n}`;
};

const templateOrBlank = (id: string) => (TEMPLATES.some(t => t.id === id) ? id : TEMPLATES[0]?.id ?? id);

/** Add a building from a template next to the existing ones and step inside it. `levels` restacks a multi-deck one. */
export function addBuildingFromTemplate(templateId: string, levels?: number) {
  const st = useStore.getState();
  const ops: Op[] = [];
  let p = st.project;
  if (!p.buildings?.length || !p.site) {
    // A lone hall becomes the site's first building so it is kept.
    const { site: _s, buildings: _b, activeBuildingId: _a, ...bare } = p;
    const wrapped = asSiteProject(bare);
    ops.push({ t: 'setSite', site: wrapped.site }, { t: 'addBuilding', building: wrapped.buildings[0] }, { t: 'enterBuilding', id: wrapped.activeBuildingId });
    p = wrapped;
  }
  const tpl = buildingFromTemplate(templateOrBlank(templateId), { x: 0, y: 0 }, { levels });
  const { origin, site } = findSpot(p, tpl.doc.hall.width, tpl.doc.hall.depth);
  const b: BuildingT = { ...tpl, id: uid('b'), name: uniqueName(p.buildings.map(x => x.name), tpl.name), origin, rotation: 0 };
  if (site !== p.site) ops.push({ t: 'setSite', site });
  ops.push({ t: 'addBuilding', building: b }, { t: 'enterBuilding', id: b.id });
  st.apply(ops, `Add ${b.name}`);
  st.select([]);
  st.set({ view: 'orbit', started: true, intro: Date.now(), focus: { kind: 'hall', t: Date.now() } });
}

/** A fresh site: one building from a template inside a ring road with a gate. */
export function createSiteProject(templateId = 'blank', levels?: number): Project {
  const tpl = buildingFromTemplate(templateOrBlank(templateId), { x: 12, y: 12 }, { levels });
  const b: BuildingT = { ...tpl, id: 'b_main', origin: { x: 12, y: 12 }, rotation: 0 };
  const w = b.doc.hall.width, d = b.doc.hall.depth;
  const W = Math.max(120, Math.ceil(w + 60)), D = Math.max(80, Math.ceil(d + 36));
  const x1 = 12 + w + 6, y1 = 12 + d + 6, my = Math.round(12 + d / 2);
  const elements: SiteElement[] = [
    { id: 'e_ring', kind: 'road', name: 'Ring road', width: 6, path: [{ x: 6, y: 6 }, { x: x1, y: 6 }, { x: x1, y: y1 }, { x: 6, y: y1 }, { x: 6, y: 6 }] },
    { id: 'e_access', kind: 'road', name: 'Access road', width: 6, path: [{ x: x1, y: my }, { x: W, y: my }] },
    { id: 'e_gate', kind: 'gate', name: 'Main gate', position: { x: W - 3, y: my }, rotation: 90 },
  ];
  const { hall, zones, items, flows, underlay } = b.doc;
  return {
    schema: 'sveaflow/1', id: `site-${Date.now().toString(36)}`, name: 'New site',
    hall, zones, items, flows, ...(underlay ? { underlay } : {}),
    library: [], comments: [], proposals: [],
    site: { width: W, depth: D, elements, flows: [] },
    buildings: [b], activeBuildingId: b.id,
  };
}

export function startNewSite(templateId = 'blank', levels?: number) {
  replaceProject(createSiteProject(templateId, levels), { started: true, view: 'orbit', intro: Date.now(), focus: null, modal: 'none', panel: 'none', placing: null });
}

// ---- Isometric preview ----

const C30 = Math.cos(Math.PI / 6), S30 = 0.5;
const iso = (x: number, y: number, z: number): [number, number] => [(x - y) * C30, (x + y) * S30 - z];
const pts = (list: [number, number][]) => list.map(([a, b]) => `${a.toFixed(2)},${b.toFixed(2)}`).join(' ');

function shade(hex: string, k: number): string {
  const m = /^#?([\da-f]{3}|[\da-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const h = m[1].length === 3 ? m[1].split('').map(c => c + c).join('') : m[1];
  const n = parseInt(h, 16);
  const ch = (v: number) => Math.round(k >= 1 ? v + (255 - v) * (k - 1) : v * k).toString(16).padStart(2, '0');
  return `#${ch((n >> 16) & 255)}${ch((n >> 8) & 255)}${ch(n & 255)}`;
}

function IsoPreview({ doc, accent }: { doc: BuildingDoc; accent: string }) {
  const { hall } = doc;
  const W = hall.width, D = hall.depth, H = Math.min(hall.height, Math.max(W, D) * 0.28), T = Math.max(W, D) * 0.025;
  const corners = [iso(0, 0, H), iso(W, 0, H), iso(0, D, H), iso(W, D, -T), iso(0, D, -T), iso(W, 0, -T)];
  const xs = corners.map(c => c[0]), ys = corners.map(c => c[1]);
  const pad = Math.max(W, D) * 0.06;
  const vb = [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) - Math.min(...xs) + pad * 2, Math.max(...ys) - Math.min(...ys) + pad * 2];

  const boxes = doc.items
    .map(it => {
      const fp = footprint(it);
      const color = it.color ?? getAsset(it.assetId, [])?.color ?? '#94a3b8';
      const z0 = it.elevation ?? 0, z1 = z0 + Math.min(it.size.h, H * 0.9);
      const c = fp.reduce((a, p) => ({ x: a.x + p.x / fp.length, y: a.y + p.y / fp.length }), { x: 0, y: 0 });
      const sides = fp.map((a, i) => {
        const b = fp[(i + 1) % fp.length];
        const out = { x: (a.x + b.x) / 2 - c.x, y: (a.y + b.y) / 2 - c.y };
        if (out.x + out.y <= 1e-6) return null;
        return { poly: pts([iso(a.x, a.y, z0), iso(b.x, b.y, z0), iso(b.x, b.y, z1), iso(a.x, a.y, z1)]), fill: shade(color, out.x > out.y ? 0.82 : 0.66) };
      }).filter((f): f is { poly: string; fill: string } => !!f);
      return { id: it.id, depth: c.x + c.y, top: pts(fp.map(p => iso(p.x, p.y, z1))), fill: color, stroke: shade(color, 0.55), sides };
    })
    .sort((a, b) => a.depth - b.depth);

  return (
    <svg className={s.iso} viewBox={vb.join(' ')} preserveAspectRatio="xMidYMid meet" aria-hidden="true">
      {/* Floor slab */}
      <polygon points={pts([iso(W, 0, 0), iso(W, D, 0), iso(W, D, -T), iso(W, 0, -T)])} className={s.slabE} />
      <polygon points={pts([iso(0, D, 0), iso(W, D, 0), iso(W, D, -T), iso(0, D, -T)])} className={s.slabS} />
      <polygon points={pts([iso(0, 0, 0), iso(W, 0, 0), iso(W, D, 0), iso(0, D, 0)])} className={s.floor} />
      {/* Back walls */}
      <polygon points={pts([iso(0, 0, 0), iso(W, 0, 0), iso(W, 0, H), iso(0, 0, H)])} fill={accent} fillOpacity={0.1} stroke={accent} strokeOpacity={0.35} vectorEffect="non-scaling-stroke" strokeWidth={0.8} />
      <polygon points={pts([iso(0, 0, 0), iso(0, D, 0), iso(0, D, H), iso(0, 0, H)])} fill={accent} fillOpacity={0.16} stroke={accent} strokeOpacity={0.35} vectorEffect="non-scaling-stroke" strokeWidth={0.8} />
      {doc.zones.map(z => (
        <polygon key={z.id} points={pts(z.polygon.map(p => iso(p.x, p.y, 0.02)))} fill={z.color} fillOpacity={0.45} stroke={shade(z.color, 0.7)} strokeOpacity={0.5} vectorEffect="non-scaling-stroke" strokeWidth={0.6} />
      ))}
      {boxes.map(b => (
        <g key={b.id} stroke={b.stroke} strokeWidth={0.5} vectorEffect="non-scaling-stroke" strokeLinejoin="round">
          {b.sides.map((f, i) => <polygon key={i} points={f.poly} fill={f.fill} vectorEffect="non-scaling-stroke" />)}
          <polygon points={b.top} fill={b.fill} vectorEffect="non-scaling-stroke" />
        </g>
      ))}
      {/* Decks above the ground floor */}
      {Array.from({ length: levelCount(hall) - 1 }, (_, i) => {
        const z = (i + 1) * levelHeight(hall) * (H / hall.height);
        return <polygon key={i} points={pts([iso(0, 0, z), iso(W, 0, z), iso(W, D, z), iso(0, D, z)])} className={s.deck} vectorEffect="non-scaling-stroke" />;
      })}
      {/* Front frame */}
      <polyline points={pts([iso(W, 0, H), iso(W, D, H), iso(0, D, H)])} fill="none" stroke={accent} strokeOpacity={0.45} strokeWidth={0.8} vectorEffect="non-scaling-stroke" />
      <polyline points={pts([iso(W, D, 0), iso(W, D, H)])} fill="none" stroke={accent} strokeOpacity={0.3} strokeWidth={0.8} strokeDasharray="2 2" vectorEffect="non-scaling-stroke" />
      <polyline points={pts([iso(W, 0, 0), iso(W, D, 0), iso(0, D, 0)])} fill="none" className={s.edge} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

// ---- Modal ----

export default function TemplateGallery() {
  const open = galleryStore(g => g.open);
  const mode = galleryStore(g => g.mode);
  const dialog = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLElement | null>(null);

  const [decks, setDecks] = useState(PARKING_DECKS);
  const cards = useMemo(() => {
    if (!open) return [];
    const list = [...TEMPLATES].sort((a, b) => (a.id === 'blank' ? -1 : b.id === 'blank' ? 1 : 0));
    return list.map(t => {
      let doc: BuildingDoc | null = null, color = '#0b5fff';
      try { const b = buildingFromTemplate(t.id, { x: 0, y: 0 }, { levels: decks }); doc = b.doc; color = b.color || color; } catch { /* preview unavailable */ }
      return { t, doc, color };
    });
  }, [open, decks]);

  const close = () => galleryStore.getState().set({ open: false });
  useFocusTrap(dialog, open);

  useEffect(() => {
    if (!open) return;
    back.current = document.activeElement as HTMLElement | null;
    requestAnimationFrame(() => dialog.current?.querySelector<HTMLButtonElement>('button[data-card]')?.focus());
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => { window.removeEventListener('keydown', onKey, true); back.current?.focus?.(); };
  }, [open]);

  if (!open) return null;

  const choose = (id: string) => {
    close();
    if (mode === 'site') startNewSite(id, decks);
    else addBuildingFromTemplate(id, decks);
  };

  const onGridKey = (e: React.KeyboardEvent) => {
    if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(e.key)) return;
    const all = [...(dialog.current?.querySelectorAll<HTMLButtonElement>('button[data-card]') ?? [])];
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    e.preventDefault();
    const cols = Math.max(1, Math.round((dialog.current?.querySelector('[data-grid]')?.clientWidth ?? 600) / (all[0].offsetWidth || 200)));
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowDown' ? cols : -cols;
    all[Math.min(all.length - 1, Math.max(0, i + step))]?.focus();
  };

  const title = mode === 'site' ? 'New site' : 'New building';
  const sub = mode === 'site' ? 'Pick the first building' : '';

  return (
    <div className={s.backdrop} onMouseDown={e => { if (e.target === e.currentTarget) close(); }}>
      <div ref={dialog} className={s.dialog} role="dialog" aria-modal="true" aria-labelledby="tg-title">
        <header className={s.head}>
          <div>
            <h2 id="tg-title" className={s.title}>{title}</h2>
            {sub && <p className={s.sub}>{sub}</p>}
          </div>
          <CloseButton onClick={close} />
        </header>
        <div className={s.grid} data-grid onKeyDown={onGridKey}>
          {cards.map(({ t, doc, color }, i) => {
            const Icon = KIND_ICON[t.kind] ?? Building;
            const cls = hallClass(t.size.w, t.size.d);
            const delay = `${Math.min(i, 8) * 30}ms`;
            const card = (
              <button key={t.id} data-card className={s.card} style={{ animationDelay: delay }} onClick={() => choose(t.id)}
                aria-label={`${t.name}, ${t.size.w} by ${t.size.d} metres${doc && levelCount(doc.hall) > 1 ? `, ${decks} decks` : ''}. ${t.description}`}>
                <span className={s.preview} style={{ '--tint': color } as React.CSSProperties}>
                  {doc ? <IsoPreview doc={doc} accent={color} /> : <Icon size={40} strokeWidth={1.2} aria-hidden />}
                </span>
                <span className={s.meta}>
                  <span className={s.nameRow}>
                    <span className={s.name}>{t.name}</span>
                    <span className={s.cls} title="Size class">{cls}</span>
                  </span>
                  <span className={s.dims}>{t.size.w} × {t.size.d} m</span>
                  <span className={s.desc}>{t.description}</span>
                  {t.tags.length > 0 && (
                    <span className={s.tags}>{t.tags.slice(0, 3).map(tag => <span key={tag} className={s.tag}>{tag}</span>)}</span>
                  )}
                </span>
              </button>
            );
            // A multi-deck building picks its number of decks on the card.
            if (!doc || levelCount(doc.hall) < 2) return card;
            return (
              <div key={t.id} className={s.cell}>
                {card}
                <span className={s.decks} role="group" aria-label={`Decks for ${t.name}`} style={{ animationDelay: delay }}>
                  <button type="button" className={s.step} aria-label="Fewer decks" aria-disabled={decks <= 2} onClick={() => setDecks(d => Math.max(2, d - 1))}>
                    <Minus size={13} aria-hidden />
                  </button>
                  <span className={s.deckCount} aria-live="polite">{decks} decks</span>
                  <button type="button" className={s.step} aria-label="More decks" aria-disabled={decks >= MAX_LEVELS} onClick={() => setDecks(d => Math.min(MAX_LEVELS, d + 1))}>
                    <Plus size={13} aria-hidden />
                  </button>
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
