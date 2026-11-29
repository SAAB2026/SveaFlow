import { useEffect, useMemo, useRef } from 'react';
import { create } from 'zustand';
import { ArrowRight } from 'lucide-react';
import { replaceProject } from './UndoToast';
import { buildingFootprint, resolvedBuildings } from '../core/site';
import { rect } from '../core/geometry';
import { clipConvex } from '../analysis/checks';
import { PRESETS, getPreset } from '../data/presets';
import { siteShowcase } from '../render/scene/pose';
import type { Project, SiteElement, Vec2 } from '../core/types';
import s from './PresetGallery.module.css';
import CloseButton from './CloseButton';
import { useFocusTrap } from './useFocusTrap';

// Preset gallery: ready-made sites shown as crisp isometric minis of their real data.

interface PresetState { open: boolean; set: (patch: Partial<Pick<PresetState, 'open'>>) => void }
export const presetStore = create<PresetState>()(set => ({ open: false, set: patch => set(patch) }));
export const openPresets = () => presetStore.getState().set({ open: true });

/** Replace the project with a preset and fly in over its site. */
export function loadPreset(id: string) {
  const preset = getPreset(id);
  if (!preset) return;
  replaceProject(preset.build(), { started: true, view: 'site', focus: null, modal: 'none', panel: 'none', placing: null });
  // Present the site even when the same preset is opened again.
  siteShowcase.request();
}

// ---- Isometric site mini ----

const C30 = Math.cos(Math.PI / 6);
const iso = (x: number, y: number, z = 0): [number, number] => [(x - y) * C30, (x + y) * 0.5 - z];
const pts = (list: Vec2[], z = 0) => list.map(p => iso(p.x, p.y, z)).map(([a, b]) => `${a.toFixed(1)},${b.toFixed(1)}`).join(' ');

function band(a: Vec2, b: Vec2, w: number): Vec2[] {
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len, h = w / 2;
  const ax = a.x - ux * h, ay = a.y - uy * h, bx = b.x + ux * h, by = b.y + uy * h;
  return [{ x: ax - uy * h, y: ay + ux * h }, { x: bx - uy * h, y: by + ux * h }, { x: bx + uy * h, y: by - ux * h }, { x: ax + uy * h, y: ay - ux * h }];
}

const LINE_WIDTH: Partial<Record<SiteElement['kind'], number>> = { road: 6, walkway: 2, taxiway: 23, runway: 45 };
const AREA_ORDER: SiteElement['kind'][] = ['lawn', 'yard', 'parking', 'apron'];
const LINE_ORDER: SiteElement['kind'][] = ['runway', 'taxiway', 'road', 'walkway'];

interface Shape { key: string; poly: string; cls: string }

function siteShapes(p: Project) {
  const W = p.site.width, D = p.site.depth;
  const clip = rect(0, 0, W, D);
  const shapes: Shape[] = [];
  const els = p.site.elements;
  for (const kind of AREA_ORDER) {
    for (const e of els) if (e.kind === kind && e.polygon && e.polygon.length > 2) {
      const c = clipConvex(e.polygon, clip);
      if (c.length > 2) shapes.push({ key: e.id, poly: pts(c), cls: s[`k_${kind}`] });
    }
  }
  for (const kind of LINE_ORDER) {
    for (const e of els) if (e.kind === kind && e.path && e.path.length > 1) {
      const w = e.width ?? LINE_WIDTH[kind] ?? 6;
      for (let i = 1; i < e.path.length; i++) {
        const c = clipConvex(band(e.path[i - 1], e.path[i], w), clip);
        if (c.length > 2) shapes.push({ key: `${e.id}_${i}`, poly: pts(c), cls: s[`k_${kind}`] });
      }
    }
  }
  for (const e of els) {
    if ((e.kind === 'compass' || e.kind === 'pen') && e.position) {
      const h = (e.size?.w ?? 30) / 2;
      shapes.push({ key: e.id, poly: pts(rect(e.position.x - h, e.position.y - h, e.position.x + h, e.position.y + h)), cls: s[`k_${e.kind}`] });
    }
  }
  const trees = els.filter(e => e.kind === 'tree' && e.position).map(e => ({ key: e.id, at: iso(e.position!.x, e.position!.y) }));
  return { shapes, trees };
}

function shade(hex: string, k: number): string {
  const m = /^#?([\da-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  const ch = (v: number) => Math.round(k >= 1 ? v + (255 - v) * (k - 1) : v * k).toString(16).padStart(2, '0');
  return `#${ch((n >> 16) & 255)}${ch((n >> 8) & 255)}${ch(n & 255)}`;
}

export function SitePreview({ project }: { project: Project }) {
  const view = useMemo(() => {
    const W = project.site.width, D = project.site.depth, M = Math.max(W, D);
    const zs = Math.min(3, Math.max(1.2, M / 220));
    const T = M * 0.018;
    const { shapes, trees } = siteShapes(project);
    const boxes = resolvedBuildings(project).map(b => {
      const fp = buildingFootprint(b);
      const h = b.doc.hall.height * zs;
      const c = fp.reduce((a, q) => ({ x: a.x + q.x / 4, y: a.y + q.y / 4 }), { x: 0, y: 0 });
      const sides = fp.map((a, i) => {
        const q = fp[(i + 1) % 4];
        const out = { x: (a.x + q.x) / 2 - c.x, y: (a.y + q.y) / 2 - c.y };
        if (out.x + out.y <= 1e-6) return null;
        return { poly: pts([a, q]) + ' ' + pts([q, a], h), fill: shade(b.color, out.x > out.y ? 0.78 : 0.62) };
      }).filter((f): f is { poly: string; fill: string } => !!f);
      return { id: b.id, depth: c.x + c.y, top: pts(fp, h), color: b.color, sides };
    }).sort((a, b) => a.depth - b.depth);
    const maxH = Math.max(0, ...resolvedBuildings(project).map(b => b.doc.hall.height * zs));
    const corners = [iso(0, 0, maxH), iso(W, 0, maxH), iso(0, D, maxH), iso(W, D, -T), iso(0, D, -T), iso(W, 0, -T)];
    const xs = corners.map(q => q[0]), ys = corners.map(q => q[1]);
    const pad = M * 0.03;
    const vb = [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) - Math.min(...xs) + 2 * pad, Math.max(...ys) - Math.min(...ys) + 2 * pad];
    return { W, D, T, M, shapes, trees, boxes, vb };
  }, [project]);
  const { W, D, T, M, shapes, trees, boxes, vb } = view;
  const site = rect(0, 0, W, D);
  return (
    <svg className={s.iso} viewBox={vb.map(v => v.toFixed(1)).join(' ')} preserveAspectRatio="xMidYMid meet" aria-hidden="true">
      <polygon points={`${pts([{ x: W, y: 0 }, { x: W, y: D }])} ${pts([{ x: W, y: D }, { x: W, y: 0 }], -T)}`} className={s.slabE} />
      <polygon points={`${pts([{ x: 0, y: D }, { x: W, y: D }])} ${pts([{ x: W, y: D }, { x: 0, y: D }], -T)}`} className={s.slabS} />
      <polygon points={pts(site)} className={s.ground} vectorEffect="non-scaling-stroke" />
      {shapes.map(sh => <polygon key={sh.key} points={sh.poly} className={sh.cls} />)}
      {trees.map(t => <ellipse key={t.key} cx={t.at[0]} cy={t.at[1] - M * 0.004} rx={M * 0.006} ry={M * 0.0045} className={s.tree} />)}
      {boxes.map(b => (
        <g key={b.id} stroke={shade(b.color, 0.5)} strokeOpacity={0.55} strokeWidth={0.6} strokeLinejoin="round">
          {b.sides.map((f, i) => <polygon key={i} points={f.poly} fill={f.fill} vectorEffect="non-scaling-stroke" />)}
          <polygon points={b.top} fill={shade(b.color, 1.86)} vectorEffect="non-scaling-stroke" />
        </g>
      ))}
    </svg>
  );
}

// ---- Modal ----

export default function PresetGallery() {
  const open = presetStore(g => g.open);
  const dialog = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLElement | null>(null);

  const cards = useMemo(() => (open ? PRESETS.map(p => ({ p, project: p.build() })) : []), [open]);

  const close = () => presetStore.getState().set({ open: false });
  useFocusTrap(dialog, open);

  useEffect(() => {
    if (!open) return;
    back.current = document.activeElement as HTMLElement | null;
    requestAnimationFrame(() => dialog.current?.querySelector<HTMLButtonElement>('button[data-card]')?.focus());
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      // Opened from the project menu, whose item is gone by now: go back to the menu button.
      const from = back.current;
      const to = from && from !== document.body && from.isConnected ? from : document.querySelector<HTMLElement>('[data-preset-anchor]');
      to?.focus?.();
    };
  }, [open]);

  if (!open) return null;

  const choose = (id: string) => { close(); loadPreset(id); };
  const showNext = (id: string) => {
    const el = dialog.current?.querySelector<HTMLButtonElement>(`button[data-card="${id}"]`);
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    el?.focus();
  };

  return (
    <div className={s.backdrop} onMouseDown={e => { if (e.target === e.currentTarget) close(); }}>
      <div ref={dialog} className={s.dialog} role="dialog" aria-modal="true" aria-labelledby="pg-title">
        <header className={s.head}>
          <h2 id="pg-title" className={s.title}>Select Presets</h2>
          <CloseButton onClick={close} />
        </header>
        <div className={s.grid}>
          {cards.map(({ p, project }, i) => {
            const next = p.next ? getPreset(p.next) : undefined;
            return (
              <article key={p.id} className={s.card} style={{ animationDelay: `${Math.min(i, 6) * 35}ms` }}>
                <button data-card={p.id} className={s.main} onClick={() => choose(p.id)} aria-label={`${p.name}. ${p.tagline}`}>
                  <span className={s.preview}><SitePreview project={project} /></span>
                  <span className={s.meta}>
                    <span className={s.name}>{p.name}</span>
                    <span className={s.tagline}>{p.tagline}</span>
                  </span>
                </button>
              </article>
            );
          })}
        </div>
      </div>
    </div>
  );
}
