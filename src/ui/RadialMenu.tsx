import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import { create } from 'zustand';
import * as THREE from 'three';
import { AlignHorizontalSpaceAround, Combine, Copy, Ungroup, Lock, LogIn, Replace, RotateCcw, Trash2, Unlock } from 'lucide-react';
import { useStore } from '../core/store';
import type { Id } from '../core/types';
import { resolvedBuildings } from '../core/site';
import { buildingCentre } from '../core/snap';
import * as A from '../core/actions';
import AssetThumb from '../render/AssetThumb';
import { buildingKey, cancelGesture } from '../render/fx/state';
import { sceneRef } from '../render/sceneRef';
import * as sfx from './sfx';
import s from './RadialMenu.module.css';

// Radial object menu: quick right-click on a thing, touch long-press, or the ContextMenu key on the selection.

export type RadialTarget = { kind: 'items'; ids: Id[] } | { kind: 'building'; id: Id };
interface Open { x: number; y: number; target: RadialTarget; held: boolean }

export const useRadial = create<{ open: Open | null }>(() => ({ open: null }));

/** Open at a screen point. `held`: the pointer that opened it is still down (touch long-press), so its release picks. */
export function openRadial(x: number, y: number, target: RadialTarget, held = false) {
  useRadial.setState({ open: { x, y, target, held } });
  sfx.pick();
}
export const closeRadial = () => useRadial.setState({ open: null });

const R_OUT = 86;
const R_IN = 34;
const SIZE = R_OUT * 2 + 8;
const PAD_DEG = 2;
const QUICK_MS = 300;
const STILL_PX = 3;

/** Screen position of a floor point (plan or site coords) in the live 3D view. */
function screenOf(x: number, y: number, h = 0): { x: number; y: number } | null {
  const cam = sceneRef.camera;
  const canvas = document.querySelector('.stage canvas');
  if (!cam || !canvas) return null;
  const v = new THREE.Vector3(x, h, y).project(cam);
  const r = canvas.getBoundingClientRect();
  return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
}

/** ContextMenu key: open on the current selection (building in site view, equipment inside). */
export function openRadialOnSelection(): boolean {
  const st = useStore.getState();
  if (st.view === 'walk' || st.view === 'world') return false;
  if (st.view === 'site') {
    const id = st.selection.map(buildingKey).find((x): x is Id => !!x);
    const b = id ? resolvedBuildings(st.project).find(x => x.id === id) : null;
    if (!b) return false;
    const c = buildingCentre(b);
    const p = screenOf(c.x, c.y, b.doc.hall.height / 2);
    if (!p) return false;
    openRadial(p.x, p.y, { kind: 'building', id: b.id });
    return true;
  }
  const items = st.project.items.filter(i => st.selection.includes(i.id));
  if (!items.length) return false;
  const c = A.centreOf(items);
  const p = screenOf(c.x, c.y, Math.max(...items.map(i => i.elevation + i.size.h)) / 2);
  if (!p) return false;
  openRadial(p.x, p.y, { kind: 'items', ids: items.map(i => i.id) });
  return true;
}

type Icon = ComponentType<{ size?: number; strokeWidth?: number; 'aria-hidden'?: boolean }>;
interface Wedge {
  id: string;
  label: string;
  Icon: Icon;
  disabled?: boolean;
  danger?: boolean;
  /** Result shown as a ghost while hovered. */
  preview?: () => A.Action | null;
  run: () => void;
}

const pt = (c: number, r: number, deg: number) => {
  const a = (deg * Math.PI) / 180;
  return `${(c + r * Math.cos(a)).toFixed(2)} ${(c + r * Math.sin(a)).toFixed(2)}`;
};
function sector(c: number, a0: number, a1: number) {
  const large = a1 - a0 > 180 ? 1 : 0;
  return `M ${pt(c, R_OUT, a0)} A ${R_OUT} ${R_OUT} 0 ${large} 1 ${pt(c, R_OUT, a1)} L ${pt(c, R_IN, a1)} A ${R_IN} ${R_IN} 0 ${large} 0 ${pt(c, R_IN, a0)} Z`;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Quick right-click on a building in site view (the site layer keeps the hovered building in store.hover). */
function useSiteRightClick() {
  useEffect(() => {
    let down: { id: Id; x: number; y: number; t: number } | null = null;
    const onDown = (e: PointerEvent) => {
      down = null;
      if (e.button !== 2 || !(e.target instanceof HTMLCanvasElement) || useRadial.getState().open) return;
      const st = useStore.getState();
      if (st.view !== 'site' || st.tool !== 'select' || st.placing) return;
      const id = buildingKey(st.hover);
      if (id) down = { id, x: e.clientX, y: e.clientY, t: performance.now() };
    };
    const far = (e: PointerEvent, d: { x: number; y: number }) => Math.hypot(e.clientX - d.x, e.clientY - d.y) >= STILL_PX;
    const onMove = (e: PointerEvent) => { if (down && far(e, down)) down = null; };
    const onUp = (e: PointerEvent) => {
      const d = down;
      if (e.button !== 2 || !d) return;
      down = null;
      if (far(e, d) || performance.now() - d.t >= QUICK_MS || useStore.getState().view !== 'site') return;
      useStore.getState().select([`b:${d.id}`]);
      openRadial(d.x, d.y, { kind: 'building', id: d.id });
    };
    // Bubble phase: a right press the carry layer consumed (delete or cancel) never arrives here.
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, []);
}

export default function RadialMenu() {
  useSiteRightClick();
  const open = useRadial(st => st.open);
  const view = useStore(st => st.view);
  useEffect(() => { if (useRadial.getState().open) closeRadial(); }, [view]);
  if (!open) return null;
  return <Menu open={open} />;
}

function Menu({ open }: { open: Open }) {
  const box = useRef<HTMLDivElement>(null);
  const live = useRef(false);            // a delete preview is hiding the items
  const armed = useRef(open.held);
  const [hot, setHot] = useState<number | null>(null);
  const [swapOpen, setSwapOpen] = useState(false);
  const [swapHot, setSwapHot] = useState<Id | null>(null);

  const cx = clamp(open.x, R_OUT + 12, window.innerWidth - R_OUT - 12);
  const cy = clamp(open.y, R_OUT + 12, window.innerHeight - R_OUT - 12);
  const t = open.target;
  // Snapshot at open: previews change the live project underneath (a delete preview hides the items).
  const [snap] = useState(() => {
    const p = useStore.getState().project;
    const items = t.kind === 'items' ? p.items.filter(i => t.ids.includes(i.id)) : [];
    const ids = items.map(i => i.id);
    return { items, ids, choices: ids.length ? A.swapChoices(p, ids) : [], buildings: p.buildings.length };
  });
  const { items, ids, choices } = snap;

  const clearPreview = () => {
    if (live.current) { cancelGesture(); live.current = false; }
    if (useStore.getState().ghost) useStore.getState().set({ ghost: null });
  };
  const close = () => { clearPreview(); closeRadial(); };
  const done = (fn: () => void) => () => { clearPreview(); closeRadial(); fn(); };

  const wedges = useMemo<Wedge[]>(() => {
    if (t.kind === 'building') {
      const single = snap.buildings <= 1;
      return [
        { id: 'enter', label: 'Enter', Icon: LogIn, run: done(() => A.enterBuilding(t.id)) },
        { id: 'rotate', label: 'Rotate', Icon: RotateCcw, run: done(() => A.rotateBuilding(t.id)) },
        { id: 'duplicate', label: 'Duplicate', Icon: Copy, run: done(() => A.duplicateBuilding(t.id)) },
        { id: 'delete', label: 'Delete', Icon: Trash2, danger: true, disabled: single, run: done(() => A.removeBuilding(t.id)) },
      ];
    }
    const P = () => useStore.getState().project;
    const free = items.filter(i => !i.locked);
    const allLocked = items.length > 0 && items.every(i => i.locked);
    const list: Wedge[] = [
      { id: 'rotate', label: 'Rotate', Icon: RotateCcw, disabled: !free.length, preview: () => A.rotateAction(P(), ids, 90), run: done(() => A.rotate(ids, 90)) },
      { id: 'duplicate', label: 'Duplicate', Icon: Copy, preview: () => A.duplicateAction(P(), ids), run: done(() => A.duplicate(ids)) },
      { id: 'swap', label: 'Swap', Icon: Replace, disabled: !choices.length || !free.length, run: () => setSwapOpen(true) },
      { id: 'lock', label: allLocked ? 'Unlock' : 'Lock', Icon: allLocked ? Unlock : Lock, run: done(() => A.toggleLock(ids)) },
      { id: 'delete', label: 'Delete', Icon: Trash2, danger: true, disabled: !free.length, preview: () => A.removeAction(P(), ids), run: done(() => A.remove(ids)) },
    ];
    if (free.length > 1) list.splice(2, 0, { id: 'lineup', label: 'Line up', Icon: AlignHorizontalSpaceAround, preview: () => A.lineUpAction(P(), ids), run: done(() => A.lineUp(ids)) });
    if (items.length > 1) {
      const grouped = items.every(i => i.groupId && i.groupId === items[0].groupId);
      list.splice(list.length - 1, 0, grouped
        ? { id: 'group', label: 'Ungroup', Icon: Ungroup, run: done(() => A.group(ids, true)) }
        : { id: 'group', label: 'Group', Icon: Combine, run: done(() => A.group(ids)) });
    }
    return list;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const n = wedges.length;
  const step = 360 / n;
  const hotWedge = hot === null ? null : wedges[hot];

  // Hovered wedge: show its result as a ghost; deleting hides the items under a ghost of them.
  useEffect(() => {
    clearPreview();
    if (hotWedge?.id !== 'swap') { setSwapOpen(false); setSwapHot(null); }
    if (hotWedge?.id === 'swap' && !hotWedge.disabled) setSwapOpen(true);
    const a = hotWedge && !hotWedge.disabled ? hotWedge.preview?.() : null;
    if (!a) return;
    if (a.kind === 'remove') { useStore.getState().preview(a.ops); live.current = true; }
    useStore.getState().set({ ghost: { items: a.items, label: a.label } });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hot]);

  useEffect(() => {
    if (!swapHot) { if (hotWedge?.id === 'swap') useStore.getState().set({ ghost: null }); return; }
    const a = A.swapAction(useStore.getState().project, ids, swapHot);
    useStore.getState().set({ ghost: a ? { items: a.items, label: a.label } : null });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [swapHot]);

  useEffect(() => () => clearPreview(), []);
  useEffect(() => { box.current?.focus({ preventScroll: true }); }, []);

  // Pointer: the wedge under the pointer's direction is hot; release or click picks it.
  const latest = useRef({ hot, wedges, swapOpen, close, cx, cy });
  latest.current = { hot, wedges, swapOpen, close, cx, cy };
  useEffect(() => {
    const limit = () => (latest.current.swapOpen ? R_OUT + 6 : R_OUT + 48);
    const polar = (e: PointerEvent) => {
      const dx = e.clientX - latest.current.cx, dy = e.clientY - latest.current.cy;
      return { d: Math.hypot(dx, dy), a: (Math.atan2(dy, dx) * 180) / Math.PI };
    };
    const indexAt = (e: PointerEvent): number | null | undefined => {
      const { d, a } = polar(e);
      if (d < R_IN * 0.6) return null;
      if (d > limit()) return latest.current.swapOpen ? undefined : null;
      return Math.floor((((a + 90 + step / 2) % 360) + 360) % 360 / step) % n;
    };
    const inStrip = (e: Event) => !!(e.target as HTMLElement | null)?.closest?.(`.${s.strip}`);
    const onMove = (e: PointerEvent) => {
      if (inStrip(e)) return;
      const k = indexAt(e);
      if (k === undefined) return;
      if (k !== latest.current.hot) {
        setHot(k);
        if (k !== null && !latest.current.wedges[k].disabled) sfx.snap();
      }
    };
    const onDown = (e: PointerEvent) => {
      if (inStrip(e)) { armed.current = false; return; }
      if (e.button === 2) { e.preventDefault(); latest.current.close(); return; }
      armed.current = true;
      onMove(e);
    };
    const onUp = (e: PointerEvent) => {
      if (!armed.current || inStrip(e)) return;
      armed.current = false;
      const k = indexAt(e);
      if (k === undefined) return;
      if (k === null) { if (polar(e).d > R_IN * 0.6) latest.current.close(); return; }
      const w = latest.current.wedges[k];
      if (w.disabled) { sfx.invalid(); return; }
      w.run();
    };
    const onMenu = (e: MouseEvent) => e.preventDefault();
    const cap = { capture: true } as const;
    window.addEventListener('pointermove', onMove, cap);
    window.addEventListener('pointerdown', onDown, cap);
    window.addEventListener('pointerup', onUp, cap);
    window.addEventListener('contextmenu', onMenu, cap);
    return () => {
      window.removeEventListener('pointermove', onMove, cap);
      window.removeEventListener('pointerdown', onDown, cap);
      window.removeEventListener('pointerup', onUp, cap);
      window.removeEventListener('contextmenu', onMenu, cap);
    };
  }, [n, step]);

  // Keyboard: arrows move round the ring, Enter picks, Esc closes. Nothing reaches the global shortcuts meanwhile.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      e.stopPropagation();
      const strip = document.activeElement?.closest?.(`.${s.strip}`);
      const L = latest.current;
      if (e.key === 'Escape') { e.preventDefault(); if (strip) { setSwapOpen(false); box.current?.focus(); } else L.close(); return; }
      if (strip) {
        const btns = [...strip.querySelectorAll('button')];
        const k = btns.indexOf(document.activeElement as HTMLButtonElement);
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          e.preventDefault();
          btns[(k + (e.key === 'ArrowRight' ? 1 : btns.length - 1)) % btns.length]?.focus();
        }
        return;
      }
      if (/^Arrow/.test(e.key) || e.key === 'Tab') {
        e.preventDefault();
        const dir = e.key === 'ArrowLeft' || e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey) ? -1 : 1;
        setHot(h => (h === null ? (dir > 0 ? 0 : n - 1) : (h + dir + n) % n));
        sfx.snap();
        return;
      }
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        const w = L.hot === null ? null : L.wedges[L.hot];
        if (!w || w.disabled) return;
        w.run();
        if (w.id === 'swap') requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(`.${s.strip} button`)?.focus());
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [n]);

  const stripBelow = cy + R_OUT + 12 + 64 < window.innerHeight;
  const stripW = Math.max(1, choices.length) * 56 + 8;
  const left = clamp(cx - stripW / 2, 8, window.innerWidth - stripW - 8);
  const label = swapHot ? choices.find(c => c.id === swapHot)?.name : hotWedge?.label;

  return (
    <div className={s.layer} onContextMenu={e => e.preventDefault()}>
      <div
        ref={box}
        className={s.ring}
        style={{ left: cx - SIZE / 2, top: cy - SIZE / 2, width: SIZE, height: SIZE }}
        role="menu"
        tabIndex={-1}
        aria-label={t.kind === 'building' ? 'Building' : items.length === 1 ? items[0].name : 'Selection'}
        aria-activedescendant={hotWedge ? `radial-${hotWedge.id}` : undefined}
      >
        <svg width={SIZE} height={SIZE} aria-hidden>
          {wedges.map((w, k) => {
            const a0 = -90 - step / 2 + k * step + PAD_DEG, a1 = a0 + step - PAD_DEG * 2;
            const cls = [s.wedge, hot === k ? s.hot : '', w.danger ? s.danger : '', w.disabled ? s.off : ''].join(' ');
            return <path key={w.id} className={cls} d={sector(SIZE / 2, a0, a1)} />;
          })}
          <circle className={s.hub} cx={SIZE / 2} cy={SIZE / 2} r={R_IN - 4} />
        </svg>
        {wedges.map((w, k) => {
          const a = ((-90 + k * step) * Math.PI) / 180, r = (R_OUT + R_IN) / 2;
          const on = hot === k;
          return (
            <span
              key={w.id}
              id={`radial-${w.id}`}
              role="menuitem"
              aria-label={w.label}
              aria-disabled={w.disabled || undefined}
              className={[s.icon, on ? s.iconOn : '', w.disabled ? s.off : ''].join(' ')}
              style={{ left: SIZE / 2 + r * Math.cos(a) - 12, top: SIZE / 2 + r * Math.sin(a) - 12 }}
            >
              <w.Icon size={20} strokeWidth={on ? 2.3 : 1.9} aria-hidden />
            </span>
          );
        })}
        {label && <span className={s.label} aria-hidden>{label}</span>}
      </div>
      {swapOpen && choices.length > 0 && (
        <div
          className={s.strip}
          role="group"
          aria-label="Swap model"
          style={{ left, top: stripBelow ? cy + R_OUT + 12 : cy - R_OUT - 12 - 64, width: stripW }}
          onPointerLeave={() => setSwapHot(null)}
        >
          {choices.map(c => (
            <button
              key={c.id}
              className={`${s.thumb} ${swapHot === c.id ? s.thumbOn : ''}`}
              aria-label={c.name}
              onPointerEnter={() => setSwapHot(c.id)}
              onFocus={() => setSwapHot(c.id)}
              onClick={done(() => A.swap(ids, c.id))}
            >
              <AssetThumb asset={c} size={44} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

