import { create } from 'zustand';
import { useStore } from '../core/store';
import type { AssetDef, Id, ViewMode } from '../core/types';
import { getAsset } from '../catalog/catalog';
import { isSiteAsset, siteGroups } from '../catalog/siteCatalog';
import AssetThumb from '../render/AssetThumb';
import s from './Hotbar.module.css';

// Recently placed assets, one list for inside buildings and one for the site. Keys 1-9 take one in hand.

const KEY = 'sveaflow.hotbar';
const MAX = 9;
type Scope = 'building' | 'site';
type Lists = Record<Scope, Id[]>;

const read = (): Lists => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Lists> | null;
    const ok = (x: unknown): Id[] => (Array.isArray(x) ? x.filter((y): y is Id => typeof y === 'string').slice(0, MAX) : []);
    return { building: ok(v?.building), site: ok(v?.site) };
  } catch { return { building: [], site: [] }; }
};

export const useHotbar = create<{ lists: Lists }>(() => ({ lists: read() }));

function remember(asset: AssetDef) {
  const scope: Scope = isSiteAsset(asset) ? 'site' : 'building';
  const cur = useHotbar.getState().lists;
  const next = [asset.id, ...cur[scope].filter(id => id !== asset.id)].slice(0, MAX);
  if (next.join('|') === cur[scope].join('|')) return;
  const lists = { ...cur, [scope]: next };
  useHotbar.setState({ lists });
  try { localStorage.setItem(KEY, JSON.stringify(lists)); } catch { /* storage unavailable */ }
}

// A history step taken while something was in hand is a placement of that thing.
useStore.subscribe((st, prev) => {
  if (!prev.placing || st.past === prev.past || st.past[st.past.length - 1] !== prev.project) return;
  remember(prev.placing);
});

const scopeOf = (v: ViewMode): Scope | null => (v === 'site' ? 'site' : v === 'plan' || v === 'orbit' || v === 'walk' ? 'building' : null);

const siteAsset = (id: Id) => siteGroups().flatMap(g => g.items).find(a => a.id === id);

function assetsFor(scope: Scope, library: AssetDef[]): AssetDef[] {
  const ids = useHotbar.getState().lists[scope];
  return ids.map(id => (scope === 'site' ? siteAsset(id) : getAsset(id, library))).filter((a): a is AssetDef => !!a);
}

// Last pointer position over the 3D view, so a key can put the asset straight under it.
let pointer: { x: number; y: number } | null = null;
if (typeof window !== 'undefined') {
  window.addEventListener('pointermove', e => {
    pointer = e.target instanceof HTMLCanvasElement ? { x: e.clientX, y: e.clientY } : pointer;
  }, { capture: true, passive: true });
}

/** Take the n-th recent asset of the current view in hand (0-based). Returns whether there was one. */
export function holdRecent(n: number): boolean {
  const st = useStore.getState();
  const scope = scopeOf(st.view);
  if (!scope) return false;
  const asset = assetsFor(scope, st.project.library)[n];
  if (!asset) return false;
  st.set({ placing: asset, tool: 'select' });
  // Show the ghost at once where the pointer already is.
  const at = pointer;
  const canvas = document.querySelector('.stage canvas');
  if (at && canvas) {
    requestAnimationFrame(() => {
      canvas.dispatchEvent(new PointerEvent('pointermove', { clientX: at.x, clientY: at.y, bubbles: true, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
    });
  }
  return true;
}

/** Recent assets inside the dock, left of the tools; hidden until something has been placed. */
export default function Hotbar() {
  const view = useStore(st => st.view);
  const library = useStore(st => st.project.library);
  const placing = useStore(st => st.placing);
  useHotbar(st => st.lists);
  const scope = scopeOf(view);
  const assets = scope ? assetsFor(scope, library) : [];
  if (!assets.length) return null;
  return (
    <>
      <div className={s.bar} role="group" aria-label="Recent">
        {assets.map((a, k) => {
          const on = placing?.id === a.id;
          return (
            <button
              key={a.id}
              className={`${s.slot}${on ? ` ${s.on}` : ''}`}
              aria-label={a.name}
              aria-pressed={on}
              aria-keyshortcuts={String(k + 1)}
              onClick={() => (on ? useStore.getState().set({ placing: null }) : holdRecent(k))}
            >
              <AssetThumb asset={a} size={30} />
              <span className={s.badge} aria-hidden>{k + 1}</span>
              <span className="tip" aria-hidden>{a.name}</span>
            </button>
          );
        })}
      </div>
      <span className="sep" aria-hidden />
    </>
  );
}
