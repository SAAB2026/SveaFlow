import { create } from 'zustand';
import type { Id, Item, Project, Tool, ViewMode, Zone, Flow, Proposal, Comment, AssetDef, Underlay, Hall, Site, Building } from './types';
import { sampleSite } from '../data/sampleSite';
import { enterBuilding, commitActive } from './site';

// Every edit, manual or proposed, goes through these operations so undo, validation and views agree.
export type Op =
  | { t: 'addItems'; items: Item[] }
  | { t: 'removeItems'; ids: Id[] }
  | { t: 'updateItems'; patches: { id: Id; patch: Partial<Item> }[] }
  | { t: 'setZones'; zones: Zone[] }
  | { t: 'setFlows'; flows: Flow[] }
  | { t: 'setHall'; hall: Hall }
  | { t: 'setUnderlay'; underlay?: Underlay }
  | { t: 'addAsset'; asset: AssetDef }
  | { t: 'setComments'; comments: Comment[] }
  | { t: 'setProposals'; proposals: Proposal[] }
  | { t: 'rename'; name: string }
  | { t: 'enterBuilding'; id: Id }
  | { t: 'setSite'; site: Site }
  | { t: 'addBuilding'; building: Building }
  | { t: 'updateBuilding'; id: Id; patch: Partial<Omit<Building, 'id' | 'doc'>> }
  | { t: 'removeBuilding'; id: Id };

export function applyOp(p: Project, op: Op): Project {
  switch (op.t) {
    case 'addItems': return { ...p, items: [...p.items, ...op.items] };
    case 'removeItems': { const s = new Set(op.ids); return { ...p, items: p.items.filter(i => !s.has(i.id)) }; }
    case 'updateItems': {
      const m = new Map(op.patches.map(x => [x.id, x.patch]));
      return { ...p, items: p.items.map(i => (m.has(i.id) ? { ...i, ...m.get(i.id) } : i)) };
    }
    case 'setZones': return { ...p, zones: op.zones };
    case 'setFlows': return { ...p, flows: op.flows };
    case 'setHall': return { ...p, hall: op.hall };
    case 'setUnderlay': return { ...p, underlay: op.underlay };
    case 'addAsset': return { ...p, library: [...p.library.filter(a => a.id !== op.asset.id), op.asset] };
    case 'setComments': return { ...p, comments: op.comments };
    case 'setProposals': return { ...p, proposals: op.proposals };
    case 'rename': return { ...p, name: op.name };
    case 'enterBuilding': return enterBuilding(p, op.id);
    case 'setSite': return { ...p, site: op.site };
    case 'addBuilding': return { ...commitActive(p), buildings: [...commitActive(p).buildings, op.building] };
    case 'updateBuilding': return { ...p, buildings: p.buildings.map(b => (b.id === op.id ? { ...b, ...op.patch } : b)) };
    case 'removeBuilding': {
      if (p.buildings.length <= 1) return p;
      const rest = p.buildings.filter(b => b.id !== op.id);
      const q = { ...p, buildings: rest };
      return op.id === p.activeBuildingId ? enterBuilding({ ...q, activeBuildingId: '' }, rest[0].id) : q;
    }
  }
}

const OP_LABEL: Record<Op['t'], string> = {
  addItems: 'Add', removeItems: 'Delete', updateItems: 'Edit', setZones: 'Rooms', setFlows: 'Flows', setHall: 'Hall',
  setUnderlay: 'Drawing', addAsset: 'Import', setComments: 'Notes', setProposals: 'Versions', rename: 'Rename',
  enterBuilding: 'Switch building', setSite: 'Site', addBuilding: 'Add building', updateBuilding: 'Move building', removeBuilding: 'Remove building',
};

/** A short label for a history entry when the caller gives none. */
export function opLabel(ops: Op | Op[]): string {
  const list = Array.isArray(ops) ? ops : [ops];
  if (!list.length) return 'Edit';
  const first = list[0];
  if (first.t === 'updateItems' && first.patches.every(p => Object.keys(p.patch).every(k => k === 'position'))) return 'Move';
  if (first.t === 'updateItems' && first.patches.every(p => Object.keys(p.patch).every(k => k === 'rotation' || k === 'position'))) return 'Rotate';
  return OP_LABEL[first.t] ?? 'Edit';
}

/** Ops that only move between buildings: navigation, which stays out of undo history. */
const isNavigation = (ops: Op | Op[]) => {
  const list = Array.isArray(ops) ? ops : [ops];
  return list.length > 0 && list.every(o => o.t === 'enterBuilding');
};

/** `p` seen from building `id` (as it was when that history step was taken). */
const within = (p: Project, id: Id) => (id === p.activeBuildingId ? p : enterBuilding(p, id));

export interface Ghost { items: Item[]; label: string }

interface State {
  project: Project;
  past: Project[];
  future: Project[];
  /** Labels of the actions in past/future (same order), for the history timeline. */
  pastLabels: string[];
  futureLabels: string[];
  gestureBase: Project | null;
  selection: Id[];
  hover: Id | null;
  view: ViewMode;
  tool: Tool;
  xray: boolean;
  showFlow: boolean;
  animateFlow: boolean;
  snap: boolean;
  theme: 'light' | 'dark';
  ghost: Ghost | null;          // previewed proposal, not yet applied
  started: boolean;             // start screen dismissed
  toast: string | null;
  placing: AssetDef | null;     // catalog asset following the pointer, click to place
  panel: 'none' | 'proposals' | 'flow' | 'env';
  modal: 'none' | 'import' | 'assistant';
  intro: number;                // timestamp of last plan-to-3D lift animation start
  sidebarTab: 'library' | 'hall';
  focus: { kind: 'zone' | 'item' | 'building' | 'hall' | 'pose'; id?: string; t: number; pose?: { position: [number, number, number]; target: [number, number, number] } } | null; // camera target request
  muted: boolean;
  /** Deck shown and edited in a multi-deck building (null: the highest deck with contents). A view setting, outside history and files. */
  activeLevel: number | null;

  /**
   * One history step. `merge` folds it into the previous step when that one has the same label (a held key's repeats).
   * Moving between buildings is not a step: it leaves undo and redo as they are.
   */
  apply: (ops: Op | Op[], label?: string, merge?: boolean) => void;
  /** Live edit without a history entry (drag in progress). Call endGesture when done. */
  preview: (ops: Op | Op[]) => void;
  /** Record the previewed gesture as one history step, named `label` (a move unless told otherwise). */
  endGesture: (label?: string) => void;
  /** Move through history by n steps (negative = undo). */
  travel: (n: number) => void;
  /** Undo and redo land in the building where the step was taken. */
  undo: () => void;
  redo: () => void;
  load: (p: Project) => void;
  /**
   * Open another project. When the current one has history (or `keep`: work brought back from an earlier visit), one undo
   * step brings it back with its own history.
   */
  replace: (p: Project, label: string, keep?: boolean) => void;
  /**
   * Add facts fetched from outside (a site's climate) to the project and to every history step, without an undo step,
   * so undo and redo neither remove nor repeat them. `fn` returns its argument unchanged where it does not apply.
   */
  amend: (fn: (p: Project) => Project) => void;
  select: (ids: Id[], additive?: boolean) => void;
  set: (patch: Partial<Pick<State, 'hover' | 'view' | 'tool' | 'xray' | 'showFlow' | 'animateFlow' | 'snap' | 'theme' | 'ghost' | 'started' | 'toast' | 'placing' | 'panel' | 'modal' | 'intro' | 'sidebarTab' | 'muted' | 'focus' | 'activeLevel'>>) => void;
}

const run = (p: Project, ops: Op | Op[]) => (Array.isArray(ops) ? ops : [ops]).reduce(applyOp, p);

/**
 * A history step taken in another building: drop what was picked there and frame the building it lands in. When the step
 * takes away the building you are standing in (undoing a new building), land on the site instead.
 */
function landing(s: State, to: Project): Partial<State> {
  if (to.activeBuildingId === s.project.activeBuildingId) return {};
  const inside = s.view === 'plan' || s.view === 'orbit' || s.view === 'walk';
  if (inside && !to.buildings.some(b => b.id === s.project.activeBuildingId)) return { selection: [], hover: null, placing: null, view: 'site', focus: null };
  return { selection: [], hover: null, ...(s.view === 'plan' || s.view === 'orbit' ? { focus: { kind: 'hall', t: Date.now() } } : {}) };
}

export const useStore = create<State>((set, get) => ({
  project: sampleSite(),
  past: [], future: [], pastLabels: [], futureLabels: [], gestureBase: null,
  selection: [], hover: null,
  view: 'site', tool: 'select',
  xray: false, showFlow: false, animateFlow: false, snap: true,
  theme: 'light', ghost: null, started: false, toast: null,
  placing: null, panel: 'none', modal: 'none', intro: 0, sidebarTab: 'library', muted: false, focus: null, activeLevel: null,

  apply: (ops, label, merge) => {
    const s = get();
    if (isNavigation(ops)) { set({ project: run(s.project, ops) }); return; }
    const name = label ?? opLabel(ops);
    if (merge && !s.gestureBase && s.past.length && s.pastLabels[s.pastLabels.length - 1] === name) {
      set({ project: run(s.project, ops), future: [], futureLabels: [] });
      return;
    }
    const base = s.gestureBase ?? s.project;
    set({
      project: run(s.project, ops), past: [...s.past, base].slice(-200), future: [], gestureBase: null,
      pastLabels: [...s.pastLabels, name].slice(-200), futureLabels: [],
    });
  },
  preview: (ops) => {
    const s = get();
    set({ gestureBase: s.gestureBase ?? s.project, project: run(s.project, ops) });
  },
  endGesture: (label = 'Move') => {
    const s = get();
    if (!s.gestureBase) return;
    if (s.gestureBase !== s.project) set({ past: [...s.past, s.gestureBase].slice(-200), future: [], pastLabels: [...s.pastLabels, label].slice(-200), futureLabels: [] });
    set({ gestureBase: null });
  },
  undo: () => {
    const s = get();
    const prev = s.past[s.past.length - 1];
    if (!prev) return;
    const label = s.pastLabels[s.pastLabels.length - 1] ?? 'Edit';
    set({
      project: prev, past: s.past.slice(0, -1), future: [within(s.project, prev.activeBuildingId), ...s.future],
      pastLabels: s.pastLabels.slice(0, -1), futureLabels: [label, ...s.futureLabels],
      selection: s.selection.filter(id => prev.items.some(i => i.id === id)), ...landing(s, prev),
    });
  },
  redo: () => {
    const s = get();
    const next = s.future[0];
    if (!next) return;
    const label = s.futureLabels[0] ?? 'Edit';
    set({
      project: next, future: s.future.slice(1), past: [...s.past, within(s.project, next.activeBuildingId)],
      futureLabels: s.futureLabels.slice(1), pastLabels: [...s.pastLabels, label], ...landing(s, next),
    });
  },
  travel: (n) => {
    const st = get();
    for (let i = 0; i < Math.abs(n); i++) (n < 0 ? st.undo : st.redo)();
  },
  load: (p) => set({ project: p, past: [], future: [], pastLabels: [], futureLabels: [], selection: [], ghost: null }),
  replace: (p, label, keep = false) => {
    const s = get();
    if (!s.past.length && !keep) return s.load(p);
    set({
      project: p, past: [...s.past, s.project].slice(-200), pastLabels: [...s.pastLabels, label].slice(-200),
      future: [], futureLabels: [], gestureBase: null, selection: [], ghost: null,
    });
  },
  amend: (fn) => {
    const s = get();
    set({ project: fn(s.project), past: s.past.map(fn), future: s.future.map(fn), gestureBase: s.gestureBase && fn(s.gestureBase) });
  },
  select: (ids, additive) => {
    const cur = get().selection;
    if (!additive) return set({ selection: ids });
    const s = new Set(cur);
    ids.forEach(id => (s.has(id) ? s.delete(id) : s.add(id)));
    set({ selection: [...s] });
  },
  set: (patch) => set(patch),
}));

export const uid = (p = 'id') => `${p}_${Math.random().toString(36).slice(2, 9)}`;
export const selectedItems = (s: State) => s.project.items.filter(i => s.selection.includes(i.id));
