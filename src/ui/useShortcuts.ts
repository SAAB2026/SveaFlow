import { useEffect } from 'react';
import { useStore } from '../core/store';
import type { Id, ViewMode } from '../core/types';
import * as A from '../core/actions';
import { activeDeck, levelCount, levelOf } from '../core/levels';
import { buildingKey, enterBuildingView, finishSpringBack, hand, turnHeld } from '../render/fx/state';
import { isSiteAsset } from '../catalog/siteCatalog';
import { holdRecent } from './Hotbar';
import { openRadialOnSelection } from './RadialMenu';
import * as sfx from './sfx';

const isTyping = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
};

const r4 = (v: number) => +v.toFixed(4);

/** Hovered, then selected building (site view). */
const pointedBuilding = (): Id | null => {
  const s = useStore.getState();
  return buildingKey(s.hover) ?? s.selection.map(buildingKey).find((x): x is Id => !!x) ?? null;
};

/** Selected, then hovered building (site view). */
const selectedBuilding = (): Id | null => {
  const s = useStore.getState();
  return s.selection.map(buildingKey).find((x): x is Id => !!x) ?? buildingKey(s.hover);
};

const onControl = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.('button, a, [role="button"], [role="option"], [role="menuitem"], [role="tab"]');

/** Nothing in particular has focus: the page or the 3D view. */
const onStage = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !el || el === document.body || el === document.documentElement || el.tagName === 'CANVAS';
};

/** The 3D view itself has focus (it takes focus when clicked). */
const inStage = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.('.stage');

const VIEW_CYCLE: ViewMode[] = ['site', 'plan', 'orbit', 'walk'];

export function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target)) return;
      // Alt is a modifier on the stage (Alt-drag copies); alone it must not send focus to the browser menu.
      if (e.key === 'Alt' && onStage(e.target)) { e.preventDefault(); return; }
      // A spring-back still gliding settles first, so the next edit starts from where things rest.
      if (!/^(Shift|Control|Meta|Alt)$/.test(e.key)) finishSpringBack();
      const s = useStore.getState();
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      const sel = s.project.items.filter(i => s.selection.includes(i.id));
      const ids = sel.map(i => i.id);
      const free = sel.filter(i => !i.locked);
      const handled = () => e.preventDefault();

      if (mod && key === 'k') { handled(); s.set({ modal: s.modal === 'assistant' ? 'none' : 'assistant' }); return; }
      if (s.modal !== 'none') {
        if (e.key === 'Escape') s.set({ modal: 'none' });
        return;
      }

      const inside = s.view === 'plan' || s.view === 'orbit' || s.view === 'walk';

      if (mod) {
        // While something is carried, undo puts it back where it was picked up instead.
        if (hand.cancel && (key === 'z' || key === 'y')) { handled(); hand.cancel(); return; }
        if (key === 'z' && !e.shiftKey) { handled(); if (s.past.length) { s.undo(); sfx.undo(); } }
        else if ((key === 'z' && e.shiftKey) || key === 'y') { handled(); if (s.future.length) { s.redo(); sfx.redo(); } }
        else if (key === 'a' && inside) {
          handled();
          // In a multi-deck building only the deck in view: the others are cut away, so nothing unseen gets selected.
          const hall = s.project.hall, deck = activeDeck(s);
          const all = levelCount(hall) > 1 ? s.project.items.filter(i => levelOf(i, hall) === deck) : s.project.items;
          s.select(all.map(i => i.id));
        }
        else if (key === 'd') {
          if (inside) { handled(); A.duplicate(ids); }
          else if (s.view === 'site') { handled(); const bid = selectedBuilding(); if (bid) A.duplicateBuilding(bid); }
        } else if (key === 'c' || key === 'x' || key === 'v') {
          // Not while a drag is live; a pasted copy in hand may be swapped for a fresh paste.
          if (hand.cancel && !A.useClip.getState().held) return;
          if (key === 'v') { if (A.paste()) handled(); return; }
          if (inside && s.view !== 'walk' && ids.length) { handled(); if (key === 'c') A.copyItems(ids); else A.cutItems(ids); }
          else if (s.view === 'site') {
            const bid = selectedBuilding();
            if (bid) { handled(); if (key === 'c') A.copyBuilding(bid); else A.cutBuilding(bid); }
          }
        }
        return;
      }
      if (e.altKey) return;

      // Tab cycles the views while the 3D view has focus; elsewhere it walks the controls.
      if (e.key === 'Tab') {
        if (!inStage(e.target) || hand.cancel) return;
        handled();
        const i = VIEW_CYCLE.indexOf(s.view);
        const next = i < 0 ? VIEW_CYCLE[0] : VIEW_CYCLE[(i + (e.shiftKey ? -1 : 1) + VIEW_CYCLE.length) % VIEW_CYCLE.length];
        // Leaving the building for the site drops the equipment selection and anything held for the hall.
        const outside = next === 'site';
        s.set({ view: next, hover: null, ...(outside && s.placing && !isSiteAsset(s.placing) ? { placing: null } : {}) });
        if (outside && ids.length) s.select([]);
        return;
      }

      if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
        if (onControl(e.target)) return;
        if (openRadialOnSelection()) handled();
        return;
      }

      switch (e.key) {
        case 'Escape':
          if (hand.cancel) { handled(); hand.cancel(); return; }
          if (s.placing || A.useClip.getState().held) sfx.undo();
          A.dropHeld();
          s.set({ placing: null, tool: 'select' });
          s.select([]);
          return;
        case 'Enter': {
          if (s.view !== 'site' || onControl(e.target)) return;
          const id = pointedBuilding();
          if (id) { handled(); enterBuildingView(id); }
          return;
        }
        case 'Delete':
        case 'Backspace': {
          const bid = s.view === 'site' ? s.selection.map(buildingKey).find((x): x is Id => !!x) : null;
          if (bid) { handled(); A.removeBuilding(bid); return; }
          // Measuring, area and note tools take Backspace back to their last point, not to the selection.
          if (!free.length || !inside || (e.key === 'Backspace' && s.tool !== 'select')) return;
          handled();
          A.remove(ids);
          return;
        }
        case 'ArrowUp': case 'ArrowDown': case 'ArrowLeft': case 'ArrowRight': {
          if (!free.length || s.view === 'walk') return;
          handled();
          const step = e.shiftKey ? 0.5 : 0.1;
          const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
          const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
          // A held arrow key is one nudge in the history, however far it went.
          s.apply({ t: 'updateItems', patches: A.carryRiders(s.project, free.map(i => ({ id: i.id, patch: { position: { x: r4(i.position.x + dx), y: r4(i.position.y + dy) } } }))) }, 'Nudge', e.repeat);
          return;
        }
        case '/':
          handled();
          s.set({ modal: 'assistant' });
          return;
      }

      // 1-9: take a recently placed asset in hand.
      if (/^[1-9]$/.test(e.key)) {
        if (holdRecent(+e.key - 1)) handled();
        return;
      }

      switch (key) {
        case 'r': case 'q': case 'e': {
          // Q and R turn counter-clockwise, E clockwise; Shift turns 15°.
          const deg = (key === 'e' ? -1 : 1) * (e.shiftKey ? 15 : 90);
          if (turnHeld(deg)) { handled(); sfx.snap(); return; }
          if (!free.length || (s.view !== 'plan' && s.view !== 'orbit')) return;
          handled();
          A.rotate(ids, deg);
          return;
        }
        case 'b': {
          handled();
          if (s.view === 'site') enterBuildingView(pointedBuilding() ?? s.project.activeBuildingId);
          else { s.set({ view: 'site', placing: null, hover: null }); s.select([]); }
          sfx.pick();
          return;
        }
        // A tap selects; holding V also talks to the pilot (bound in jarvis/voice/keys.ts), so repeats are ignored.
        case 'v': if (!e.repeat) s.set({ tool: 'select' }); return;
        case 'x': s.set({ xray: !s.xray }); return;
        case 'f': { const on = !s.showFlow; s.set({ showFlow: on, animateFlow: on }); return; }
        case 'm': s.set({ tool: s.tool === 'measure' ? 'select' : 'measure', placing: null }); return;
        case 'g':
          if (!sel.length) return;
          handled();
          A.group(ids, e.shiftKey);
          return;
      }
    };
    // A click in the 3D view focuses it, so keys typed next belong to the view.
    const stage = document.querySelector<HTMLElement>('.stage');
    if (stage) stage.tabIndex = -1;
    const onDown = (e: PointerEvent) => {
      if (stage && (e.target as HTMLElement | null)?.tagName === 'CANVAS' && stage.contains(e.target as Node)) stage.focus({ preventScroll: true });
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown, true);
    return () => { window.removeEventListener('keydown', onKey); document.removeEventListener('pointerdown', onDown, true); };
  }, []);
}
