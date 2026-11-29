import { create } from 'zustand';
import { useStore, uid, type Op } from './store';
import type { AssetDef, Building, Id, Item, Project, Vec2 } from './types';
import { bounds, footprint } from './geometry';
import { resolvedBuildings } from './site';
import {
  STACK_TOL, buildingCentre, firstIssue, isResting, labelPrefix, nextLabel, placementIssues, prefixOf, ridersOf, snapBuilding, stackMove,
} from './snap';
import { CAD_ASSETS, CATALOG, getAsset } from '../catalog/catalog';
import { isSiteAsset } from '../catalog/siteCatalog';
import { buildingKey, dropFx, enterBuildingView, finishSpringBack, ringFx, toast } from '../render/fx/state';
import * as sfx from '../ui/sfx';

// Object actions shared by the keyboard shortcuts, the object card and the radial menu.
// Builders are pure: they read a project and return the ops for one history step.

export type ActionKind = 'rotate' | 'duplicate' | 'remove' | 'lock' | 'swap' | 'lineUp' | 'group';

export interface Action {
  kind: ActionKind;
  label: string;
  /** Applied together as one undo step. */
  ops: Op[];
  /** The touched items as they will be afterwards (ghost preview and drop effect). */
  items: Item[];
  /** Selection afterwards, when the action sets it. */
  select?: Id[];
}

const r4 = (v: number) => +v.toFixed(4);
const turn = (deg: number) => r4((((deg % 360) + 360) % 360));
const GAP = 0.5;

const pick = (p: Project, ids: Id[]) => { const s = new Set(ids); return p.items.filter(i => s.has(i.id)); };
const unlocked = (p: Project, ids: Id[]) => pick(p, ids).filter(i => !i.locked);
const patched = (items: Item[], patches: { id: Id; patch: Partial<Item> }[]) => {
  const m = new Map(patches.map(x => [x.id, x.patch]));
  return items.map(i => (m.has(i.id) ? { ...i, ...m.get(i.id) } : i));
};

/** Ids plus every item sharing a group with one of them. */
export function withGroups(items: Item[], ids: Id[]): Id[] {
  const set = new Set(ids);
  const groups = new Set(items.filter(i => set.has(i.id) && i.groupId).map(i => i.groupId));
  return items.filter(i => set.has(i.id) || (i.groupId && groups.has(i.groupId))).map(i => i.id);
}

/** Centre of the items' combined footprint. */
export function centreOf(items: Pick<Item, 'position' | 'rotation' | 'size'>[]): Vec2 {
  const b = bounds(items.flatMap(i => footprint(i)));
  return { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 };
}

/** Turn items about their common centre by `deg` (CCW from above). */
export function rotatePatches(items: Item[], deg: number): { id: Id; patch: Partial<Item> }[] {
  if (!items.length) return [];
  const c = centreOf(items);
  const t = (deg * Math.PI) / 180, cos = Math.cos(t), sin = Math.sin(t);
  return items.map(i => {
    const dx = i.position.x - c.x, dy = i.position.y - c.y;
    return { id: i.id, patch: { rotation: turn(i.rotation + deg), position: { x: r4(c.x + dx * cos + dy * sin), y: r4(c.y - dx * sin + dy * cos) } } };
  });
}

type Patch = { id: Id; patch: Partial<Item> };

/**
 * The patches plus whatever rests on the patched items, carried along: the same turn and shift about the carrier,
 * and the same change of top height, so a vise on a bench stays on it when the bench turns, moves or grows.
 */
export function carryRiders(p: Project, patches: Patch[]): Patch[] {
  const byId = new Map(p.items.map(i => [i.id, i]));
  const done = new Set(patches.map(x => x.id));
  const out = [...patches];
  for (const { id, patch } of patches) {
    const c = byId.get(id);
    if (!c) continue;
    const pos = patch.position ?? c.position;
    const dRot = (patch.rotation ?? c.rotation) - c.rotation;
    const dTop = (patch.elevation ?? c.elevation) + (patch.size?.h ?? c.size.h) - (c.elevation + c.size.h);
    if (!dRot && !dTop && pos.x === c.position.x && pos.y === c.position.y) continue;
    const t = (dRot * Math.PI) / 180, cos = Math.cos(t), sin = Math.sin(t);
    for (const rid of ridersOf(p, [id])) {
      const r = byId.get(rid);
      if (!r || done.has(rid)) continue;
      done.add(rid);
      const dx = r.position.x - c.position.x, dy = r.position.y - c.position.y;
      out.push({ id: rid, patch: {
        position: { x: r4(pos.x + dx * cos + dy * sin), y: r4(pos.y - dx * sin + dy * cos) },
        rotation: turn(r.rotation + dRot), elevation: r4(Math.max(0, r.elevation + dTop)),
      } });
    }
  }
  return out;
}

/** Items touched by the patches, as they will be afterwards. */
const touched = (p: Project, patches: Patch[]) => patched(pick(p, patches.map(x => x.id)), patches);

export function rotateAction(p: Project, ids: Id[], deg = 90): Action | null {
  const items = unlocked(p, ids);
  if (!items.length) return null;
  const patches = carryRiders(p, rotatePatches(items, deg));
  return { kind: 'rotate', label: 'Rotate', ops: [{ t: 'updateItems', patches }], items: touched(p, patches) };
}

/** Label prefix for a copy: the asset's category, else the original's letters. */
const prefixFor = (p: Project, i: Item) => {
  const a = getAsset(i.assetId, p.library);
  return a && !isSiteAsset(a) ? labelPrefix(a.category) : prefixOf(i.label);
};

const SEARCH_STEPS = 30; // grid steps searched each way for a free spot (15 m)

/** First side of the originals where the copies fit, else the nearest free spot on a 0.5 m grid. */
function freeOffset(p: Project, src: Item[]): Vec2 {
  const b = bounds(src.flatMap(i => footprint(i)));
  const w = b.x1 - b.x0 + GAP, d = b.y1 - b.y0 + GAP;
  const fits = (o: Vec2) => !firstIssue(placementIssues(p, src.map(i => ({ ...i, position: { x: i.position.x + o.x, y: i.position.y + o.y } }))));
  for (const o of [{ x: w, y: 0 }, { x: 0, y: d }, { x: -w, y: 0 }, { x: 0, y: -d }]) if (fits(o)) return o;
  const near: Vec2[] = [];
  for (let i = -SEARCH_STEPS; i <= SEARCH_STEPS; i++)
    for (let j = -SEARCH_STEPS; j <= SEARCH_STEPS; j++) if (i || j) near.push({ x: i * GAP, y: j * GAP });
  near.sort((a, c) => Math.hypot(a.x, a.y) - Math.hypot(c.x, c.y));
  return near.find(fits) ?? { x: GAP, y: GAP };
}

/** Copies with fresh ids and labels beside the originals; copied groups become new groups. */
export function duplicateAction(p: Project, ids: Id[], offset?: Vec2): Action | null {
  const src = pick(p, [...ids, ...ridersOf(p, ids)]);
  if (!src.length) return null;
  const o = offset ?? freeOffset(p, src);
  // Whatever rides on a copied bench stays on the copy; a copy of something resting elsewhere lands on what is under it.
  const lift = stackMove(p, src.map(i => i.id), o).elevation;
  const copies = copiesOf(p, src.map(i => ({ ...i, elevation: lift.get(i.id) ?? i.elevation })), o);
  return { kind: 'duplicate', label: 'Duplicate', ops: [{ t: 'addItems', items: copies }], items: copies, select: copies.map(c => c.id) };
}

/** Items (from anywhere, e.g. the clipboard) as new items moved by `o`: fresh ids, next free labels, new groups. */
function copiesOf(p: Project, src: Item[], o: Vec2): Item[] {
  const taken: Pick<Item, 'label'>[] = [...p.items];
  const shared = new Map<Id, number>();
  src.forEach(i => { if (i.groupId) shared.set(i.groupId, (shared.get(i.groupId) ?? 0) + 1); });
  const groups = new Map<Id, Id>();
  return src.map(i => {
    let groupId: Id | undefined;
    if (i.groupId && (shared.get(i.groupId) ?? 0) > 1) {
      if (!groups.has(i.groupId)) groups.set(i.groupId, uid('g'));
      groupId = groups.get(i.groupId);
    }
    const copy: Item = {
      ...i, id: uid('it'), label: nextLabel(taken, prefixFor(p, i)), locked: false, groupId,
      position: { x: r4(i.position.x + o.x), y: r4(i.position.y + o.y) },
      size: { ...i.size }, props: { ...i.props }, provenance: { ...i.provenance },
    };
    taken.push(copy);
    return copy;
  });
}

/** Turn items about their common centre by `deg`, returning the turned copies. */
export const turned = (items: Item[], deg: number): Item[] => (deg ? patched(items, rotatePatches(items, deg)) : items);

/** Drop held copies where they now stand, as new items with fresh labels. */
export function pasteAction(p: Project, placed: Item[]): Action | null {
  if (!placed.length) return null;
  const copies = copiesOf(p, placed, { x: 0, y: 0 });
  return { kind: 'duplicate', label: 'Paste', ops: [{ t: 'addItems', items: copies }], items: copies, select: copies.map(c => c.id) };
}

/** Remove unlocked items and drop them from every flow that visits them, in one step. */
export function removeAction(p: Project, ids: Id[]): Action | null {
  const base = unlocked(p, ids);
  // Whatever rests on a removed bench goes with it rather than hanging in the air.
  const items = [...base, ...pick(p, ridersOf(p, base.map(i => i.id)))];
  if (!items.length) return null;
  const gone = new Set(items.map(i => i.id));
  const ops: Op[] = [{ t: 'removeItems', ids: [...gone] }];
  const flows = p.flows.map(f => ({ ...f, steps: f.steps.filter(st => !gone.has(st.itemId)) }));
  if (flows.some((f, k) => f.steps.length !== p.flows[k].steps.length)) ops.push({ t: 'setFlows', flows });
  return { kind: 'remove', label: 'Delete', ops, items };
}

/** Lock all, or unlock all when every one is already locked. */
export function lockAction(p: Project, ids: Id[]): Action | null {
  const items = pick(p, ids);
  if (!items.length) return null;
  const locked = !items.every(i => i.locked);
  const patches = items.map(i => ({ id: i.id, patch: { locked } }));
  return { kind: 'lock', label: locked ? 'Lock' : 'Unlock', ops: [{ t: 'updateItems', patches }], items: patched(items, patches) };
}

/** Other models of the same category, for swapping an item's model in place. */
export function swapChoices(p: Project, ids: Id[], max = 8): AssetDef[] {
  const items = pick(p, ids);
  if (!items.length || items.some(i => i.assetId !== items[0].assetId)) return [];
  const cur = getAsset(items[0].assetId, p.library);
  if (!cur || isSiteAsset(cur)) return [];
  const seen = new Set<Id>([cur.id]);
  const out: AssetDef[] = [];
  for (const a of [...p.library, ...CATALOG, ...CAD_ASSETS]) {
    if (out.length >= max) break;
    if (seen.has(a.id) || a.category !== cur.category || isSiteAsset(a)) continue;
    seen.add(a.id);
    out.push(a);
  }
  return out;
}

/** Replace the model, keeping each item's id, label, position and rotation. */
export function swapAction(p: Project, ids: Id | Id[], assetId: Id): Action | null {
  const items = unlocked(p, Array.isArray(ids) ? ids : [ids]).filter(i => i.assetId !== assetId);
  const a = getAsset(assetId, p.library);
  if (!items.length || !a) return null;
  const patches = carryRiders(p, items.map(i => ({ id: i.id, patch: {
    assetId: a.id, name: a.name, size: { ...a.size }, color: a.color, provenance: { ...a.provenance },
  } })));
  return { kind: 'swap', label: 'Swap', ops: [{ t: 'updateItems', patches }], items: touched(p, patches) };
}

/** Centres on one line along the axis they spread most, with equal gaps between footprints. */
export function lineUpAction(p: Project, ids: Id[], minGap = 0.3): Action | null {
  const all = unlocked(p, ids);
  // Something riding on another selected item travels on it instead of taking its own place in the line.
  const riding = new Set(all.flatMap(i => ridersOf(p, [i.id])));
  const items = all.filter(i => !riding.has(i.id));
  if (items.length < 2) return null;
  const xs = items.map(i => i.position.x), ys = items.map(i => i.position.y);
  const alongX = Math.max(...xs) - Math.min(...xs) >= Math.max(...ys) - Math.min(...ys);
  const ax = (v: Vec2) => (alongX ? v.x : v.y);
  const boxes = items.map(i => ({ i, b: bounds(footprint(i)) }))
    .map(({ i, b }) => ({ i, lo: alongX ? b.x0 : b.y0, hi: alongX ? b.x1 : b.y1 }))
    .sort((a, b) => ax(a.i.position) - ax(b.i.position));
  const cross = r4((alongX ? ys : xs).reduce((s, v) => s + v, 0) / items.length);
  const start = Math.min(...boxes.map(x => x.lo)), end = Math.max(...boxes.map(x => x.hi));
  const total = boxes.reduce((s, x) => s + (x.hi - x.lo), 0);
  const gap = Math.max(minGap, (end - start - total) / (boxes.length - 1));
  let at = start;
  const patches: { id: Id; patch: Partial<Item> }[] = [];
  for (const { i, lo, hi } of boxes) {
    const c = r4(at + (hi - lo) / 2);
    at += hi - lo + gap;
    const position = alongX ? { x: c, y: cross } : { x: cross, y: c };
    if (Math.abs(position.x - i.position.x) > 1e-4 || Math.abs(position.y - i.position.y) > 1e-4) patches.push({ id: i.id, patch: { position } });
  }
  if (!patches.length) return null;
  const moved = carryRiders(p, patches);
  return { kind: 'lineUp', label: 'Line up', ops: [{ t: 'updateItems', patches: moved }], items: touched(p, moved) };
}

/** Group several items, or ungroup when `ungroup` is set. */
export function groupAction(p: Project, ids: Id[], ungroup = false): Action | null {
  const items = pick(p, ids);
  if (ungroup ? !items.some(i => i.groupId) : items.length < 2) return null;
  const g = ungroup ? undefined : uid('g');
  const patches = items.map(i => ({ id: i.id, patch: { groupId: g } }));
  return { kind: 'group', label: ungroup ? 'Ungroup' : 'Group', ops: [{ t: 'updateItems', patches }], items: patched(items, patches) };
}

// ---- store-bound: apply as one step with the drop effect and sound ----

/** Apply an action as one undo step, then select, spring and sound. Returns whether anything happened. */
export function commit(a: Action | null): boolean {
  if (!a) return false;
  finishSpringBack();
  useStore.getState().apply(a.ops, a.label);
  const s = useStore.getState();
  const live = new Set(s.project.items.map(i => i.id));
  if (a.select) s.select(a.select);
  else if (s.selection.some(id => !live.has(id) && !buildingKey(id))) s.select(s.selection.filter(id => live.has(id) || !!buildingKey(id)));
  if (s.hover && !live.has(s.hover) && !buildingKey(s.hover)) s.set({ hover: null });
  if (a.kind === 'remove') { toast('Removed · Ctrl+Z'); sfx.undo(); }
  else if (a.kind === 'lock' || a.kind === 'group') sfx.snap();
  else {
    const ids = new Set(a.items.map(i => i.id));
    dropFx(s.project.items.filter(i => ids.has(i.id)));
    sfx.drop();
  }
  return true;
}

/** The project once any spring-back has settled, so an action never builds on a mid-glide preview. */
const now = () => { finishSpringBack(); return useStore.getState().project; };
export const rotate = (ids: Id[], deg = 90) => commit(rotateAction(now(), ids, deg));
export const duplicate = (ids: Id[]) => commit(duplicateAction(now(), ids));
export const remove = (ids: Id[]) => commit(removeAction(now(), ids));
export const toggleLock = (ids: Id[]) => commit(lockAction(now(), ids));
export const swap = (ids: Id | Id[], assetId: Id) => commit(swapAction(now(), ids, assetId));
export const lineUp = (ids: Id[]) => commit(lineUpAction(now(), ids));
export const group = (ids: Id[], ungroup = false) => commit(groupAction(now(), ids, ungroup));

// ---- buildings (site view) ----

/** Ops turning a building a quarter about its centre, or null when it would not fit there. */
export function rotateBuildingOps(p: Project, id: Id, deg = 90): Op[] | null {
  const b = resolvedBuildings(p).find(x => x.id === id);
  if (!b) return null;
  const r = snapBuilding(p, id, buildingCentre(b), b.rotation + (deg >= 0 ? 90 : -90));
  return r && !r.blocked ? [{ t: 'updateBuilding', id, patch: { origin: r.origin, rotation: r.rotation } }] : null;
}

export function rotateBuilding(id: Id, deg = 90): boolean {
  const s = useStore.getState();
  const ops = rotateBuildingOps(s.project, id, deg);
  if (!ops) { sfx.invalid(); return false; }
  s.apply(ops, 'Rotate building');
  const b = resolvedBuildings(useStore.getState().project).find(x => x.id === id);
  if (b) ringFx(buildingCentre(b), Math.hypot(b.doc.hall.width, b.doc.hall.depth) / 2 + 1.5);
  sfx.drop();
  return true;
}

/** Remove a building after a confirmation; a site always keeps one. */
export function removeBuilding(id: Id): boolean {
  const s = useStore.getState();
  const b = s.project.buildings.find(x => x.id === id);
  if (!b) return false;
  if (s.project.buildings.length <= 1) { toast('A site needs one building'); sfx.invalid(); return false; }
  if (typeof window !== 'undefined' && !window.confirm(`Remove ${b.name}?`)) return false;
  s.apply({ t: 'removeBuilding', id }, 'Remove building');
  s.select([]);
  toast('Removed · Ctrl+Z');
  sfx.undo();
  return true;
}

export const enterBuilding = (id: Id) => { enterBuildingView(id); sfx.pick(); };

// ---- clipboard and the copy in hand ----

/** Items copied with positions relative to their common centre, or a whole building. */
export type Clip = { kind: 'items'; items: Item[] } | { kind: 'building'; building: Building };

/**
 * `clip` is what Ctrl+C or Ctrl+X took; `held` is a copy following the pointer (a paste or a duplicated building),
 * dropped with a click by the interaction layer of the matching view.
 */
export const useClip = create<{ clip: Clip | null; held: Clip | null }>(() => ({ clip: null, held: null }));

export const dropHeld = () => { if (useClip.getState().held) useClip.setState({ held: null }); };

/** The selection with its groups and whatever rests on it, centred on the origin. A copy resting on something left behind lands on the floor. */
export function clipItems(p: Project, ids: Id[]): Clip | null {
  const sel = withGroups(p.items, ids);
  const src = pick(p, [...sel, ...ridersOf(p, sel)]);
  if (!src.length) return null;
  const c = centreOf(src);
  const own: Project = { ...p, items: src };
  const items = src.map(i => {
    const onCopy = i.elevation >= STACK_TOL && isResting(own, i);
    const elevation = !onCopy && isResting(p, i) ? 0 : i.elevation;
    return {
      ...i, locked: false, elevation, position: { x: r4(i.position.x - c.x), y: r4(i.position.y - c.y) },
      size: { ...i.size }, props: { ...i.props }, provenance: { ...i.provenance },
    };
  });
  return { kind: 'items', items };
}

/** What was picked, plus what came along resting on it: "Assembly table 2 (+1 on it)". */
function clipName(p: Project, ids: Id[], copied: number): string {
  const picked = withGroups(p.items, ids);
  const one = picked.length === 1 ? p.items.find(i => i.id === picked[0]) : undefined;
  const name = one ? one.name : `${picked.length} items`;
  const extra = copied - picked.length;
  return extra > 0 ? `${name} (+${extra} on ${one ? 'it' : 'them'})` : name;
}

export function copyItems(ids: Id[]): boolean {
  const p = now();
  const c = clipItems(p, ids);
  if (!c || c.kind !== 'items') return false;
  useClip.setState({ clip: c });
  toast(`Copied ${clipName(p, ids, c.items.length)}`);
  sfx.snap();
  return true;
}

/** Copy, then remove the originals in one undo step. */
export function cutItems(ids: Id[]): boolean {
  const p = now();
  const c = clipItems(p, ids);
  if (!c || c.kind !== 'items') return false;
  useClip.setState({ clip: c });
  const sel = withGroups(p.items, ids);
  const a = removeAction(p, [...sel, ...ridersOf(p, sel)]);
  commit(a && { ...a, label: 'Cut' });
  return true;
}

export function copyBuilding(id: Id): boolean {
  const b = resolvedBuildings(now()).find(x => x.id === id);
  if (!b) return false;
  useClip.setState({ clip: { kind: 'building', building: b } });
  toast(`Copied ${b.name}`);
  sfx.snap();
  return true;
}

export function cutBuilding(id: Id): boolean {
  return copyBuilding(id) && removeBuilding(id);
}

/** A name not yet used on the site: "Workshop" -> "Workshop 2", "Workshop 2" -> "Workshop 3". */
function nextName(p: Project, name: string): string {
  const base = name.replace(/\s+\d+$/, '') || name;
  const taken = new Set(p.buildings.map(b => b.name));
  let n = 2;
  while (taken.has(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}

/** A building copy with fresh ids for it, its items, rooms and flows, and the next free name. */
export function cloneBuilding(p: Project, b: Building): Building {
  const ids = new Map<Id, Id>();
  const groups = new Map<Id, Id>();
  const items = b.doc.items.map(i => {
    const id = uid('it');
    ids.set(i.id, id);
    let groupId = i.groupId;
    if (groupId) { if (!groups.has(groupId)) groups.set(groupId, uid('g')); groupId = groups.get(groupId); }
    return { ...i, id, groupId, position: { ...i.position }, size: { ...i.size }, props: { ...i.props }, provenance: { ...i.provenance } };
  });
  const flows = b.doc.flows.map(f => ({
    ...f, id: uid('f'), steps: f.steps.filter(st => ids.has(st.itemId)).map(st => ({ ...st, itemId: ids.get(st.itemId)! })),
  }));
  const zones = b.doc.zones.map(z => ({ ...z, id: uid('z'), polygon: z.polygon.map(v => ({ ...v })) }));
  return { ...b, id: uid('b'), name: nextName(p, b.name), origin: { ...b.origin }, doc: { ...b.doc, items, flows, zones } };
}

const insideView = (v: string) => v === 'plan' || v === 'orbit';

/** Put the clipboard in hand at the pointer: items inside a building, a building on the site. */
export function paste(): boolean {
  const c = useClip.getState().clip;
  const s = useStore.getState();
  if (!c || s.view === 'walk') return false;
  finishSpringBack();
  if (c.kind === 'items') {
    if (!insideView(s.view)) { toast('Open a building to paste'); return true; }
    s.set({ placing: null, tool: 'select' });
    useClip.setState({ held: { kind: 'items', items: c.items } });
  } else {
    if (s.view !== 'site') { toast('Paste buildings on the site'); return true; }
    s.set({ placing: null, tool: 'select' });
    useClip.setState({ held: { kind: 'building', building: cloneBuilding(s.project, c.building) } });
  }
  return true;
}

/** A copy of a building in hand, to drop on a free spot. */
export function duplicateBuilding(id: Id): boolean {
  const s = useStore.getState();
  const b = resolvedBuildings(now()).find(x => x.id === id);
  if (!b) return false;
  s.set({ placing: null, tool: 'select' });
  useClip.setState({ held: { kind: 'building', building: cloneBuilding(s.project, b) } });
  return true;
}
