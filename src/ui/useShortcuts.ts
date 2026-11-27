import { useEffect } from 'react';
import { useStore, uid } from '../core/store';
import type { Id, Item, ViewMode } from '../core/types';
import { nextLabel, prefixOf } from '../core/snap';
import { dropFx, usePlaceFx } from '../render/fx/state';
import * as sfx from './sfx';

const isTyping = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
};

const r4 = (v: number) => +v.toFixed(4);

/** Rotate items about their common centre by `deg` (CCW from above). */
function rotatePatches(items: Item[], deg: number) {
  const cx = items.reduce((a, i) => a + i.position.x, 0) / items.length;
  const cy = items.reduce((a, i) => a + i.position.y, 0) / items.length;
  const t = (deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
  return items.map(i => {
    const dx = i.position.x - cx, dy = i.position.y - cy;
    return {
      id: i.id,
      patch: {
        rotation: r4((((i.rotation + deg) % 360) + 360) % 360),
        position: { x: r4(cx + dx * c + dy * s), y: r4(cy - dx * s + dy * c) },
      },
    };
  });
}

const VIEWS: Record<string, ViewMode> = { '1': 'plan', '2': 'orbit', '3': 'walk' };

export function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target)) return;
      const s = useStore.getState();
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      const sel = s.project.items.filter(i => s.selection.includes(i.id));
      const free = sel.filter(i => !i.locked);
      const handled = () => e.preventDefault();

      if (mod && key === 'k') { handled(); s.set({ modal: s.modal === 'assistant' ? 'none' : 'assistant' }); return; }
      if (s.modal !== 'none') {
        if (e.key === 'Escape') s.set({ modal: 'none' });
        return;
      }

      if (mod) {
        if (key === 'z' && !e.shiftKey) { handled(); if (s.past.length) { s.undo(); sfx.undo(); } }
        else if ((key === 'z' && e.shiftKey) || key === 'y') { handled(); if (s.future.length) { s.redo(); sfx.redo(); } }
        else if (key === 'a') { handled(); s.select(s.project.items.map(i => i.id)); }
        else if (key === 'd') {
          handled();
          if (!sel.length) return;
          const groups = new Map<Id, Id>();
          const all = [...s.project.items];
          const copies: Item[] = sel.map(i => {
            const copy: Item = {
              ...i, id: uid('it'), label: nextLabel(all, prefixOf(i.label)), locked: false,
              position: { x: r4(i.position.x + 0.5), y: r4(i.position.y + 0.5) },
              groupId: i.groupId ? groups.get(i.groupId) ?? (groups.set(i.groupId, uid('g')).get(i.groupId)) : undefined,
              props: { ...i.props }, size: { ...i.size },
            };
            all.push(copy);
            return copy;
          });
          s.apply({ t: 'addItems', items: copies }, 'Duplicate');
          s.select(copies.map(c => c.id));
        }
        return;
      }
      if (e.altKey) return;

      switch (e.key) {
        case 'Escape':
          s.set({ placing: null, tool: 'select' });
          s.select([]);
          return;
        case 'Delete':
        case 'Backspace': {
          if (!free.length) return;
          handled();
          const gone = new Set(free.map(i => i.id));
          const flows = s.project.flows.map(f => ({ ...f, steps: f.steps.filter(st => !gone.has(st.itemId)) }));
          const changed = flows.some((f, k) => f.steps.length !== s.project.flows[k].steps.length);
          s.apply(changed ? [{ t: 'removeItems', ids: [...gone] }, { t: 'setFlows', flows }] : { t: 'removeItems', ids: [...gone] }, 'Delete');
          s.select(s.selection.filter(id => !gone.has(id)));
          return;
        }
        case 'ArrowUp': case 'ArrowDown': case 'ArrowLeft': case 'ArrowRight': {
          if (!free.length || s.view === 'walk') return;
          handled();
          const step = e.shiftKey ? 0.5 : 0.1;
          const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
          const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
          s.apply({ t: 'updateItems', patches: free.map(i => ({ id: i.id, patch: { position: { x: r4(i.position.x + dx), y: r4(i.position.y + dy) } } })) }, 'Nudge');
          return;
        }
        case '/':
          handled();
          s.set({ modal: 'assistant' });
          return;
      }

      if (VIEWS[e.key]) { s.set({ view: VIEWS[e.key] }); return; }

      switch (key) {
        case 'r':
          if (s.placing) { handled(); usePlaceFx.getState().rotate(e.shiftKey ? -90 : 90); return; }
          if (!free.length) return;
          handled();
          s.apply({ t: 'updateItems', patches: rotatePatches(free, e.shiftKey ? 15 : 90) }, 'Rotate');
          dropFx(useStore.getState().project.items.filter(i => free.some(f => f.id === i.id)));
          return;
        case 'v': s.set({ tool: 'select' }); return;
        case 'x': s.set({ xray: !s.xray }); return;
        case 'f': { const on = !s.showFlow; s.set({ showFlow: on, animateFlow: on }); return; }
        case 'm': s.set({ tool: s.tool === 'measure' ? 'select' : 'measure', placing: null }); return;
        case 'g':
          if (!sel.length) return;
          handled();
          if (e.shiftKey) {
            if (!sel.some(i => i.groupId)) return;
            s.apply({ t: 'updateItems', patches: sel.map(i => ({ id: i.id, patch: { groupId: undefined } })) }, 'Ungroup');
          } else if (sel.length > 1) {
            const g = uid('g');
            s.apply({ t: 'updateItems', patches: sel.map(i => ({ id: i.id, patch: { groupId: g } })) }, 'Group');
          }
          return;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
