import { useStore } from '../core/store';
import type { ViewMode } from '../core/types';
import { openGallery } from '../ui/TemplateGallery';
import { startTour } from '../render/Tour';
import { pushRecent, quietly, record, snapshot, type Stop } from './history';
import type { CommandId, Place } from './place';

// goTo is the one navigation verb: every jump, wherever it starts, goes through here and is recorded.

type Runner = () => void;
const external: Partial<Record<CommandId, Runner>> = {};

/** Systems that own a command (simulation, lenses, presets) register how to run it. */
export function registerCommand(id: CommandId, run: Runner): () => void {
  external[id] = run;
  return () => { if (external[id] === run) delete external[id]; };
}

/** Runs a registered handler, otherwise announces the command for whoever listens. */
const delegated = (id: CommandId): Runner => () => {
  const run = external[id];
  if (run) run();
  else window.dispatchEvent(new CustomEvent('sveaflow:command', { detail: { id } }));
};

const view = (v: ViewMode): Runner => () => useStore.getState().set({ view: v, placing: null, hover: null });

export const COMMANDS: Record<CommandId, Runner> = {
  plan: view('plan'),
  orbit: view('orbit'),
  walk: view('walk'),
  sim: delegated('sim'),
  lenses: delegated('lenses'),
  present: () => startTour(),
  newBuilding: () => openGallery('building'),
  presets: delegated('presets'),
  importDrawing: () => useStore.getState().set({ modal: 'import' }),
};

/** Building-level view to land in: keep plan or 3D, otherwise 3D. */
const insideView = (v: ViewMode): ViewMode => (v === 'plan' || v === 'orbit' ? v : 'orbit');

export interface GoToOptions {
  /** The place to return to with Back (defaults to where the user is now). */
  from?: Stop;
}

export function goTo(place: Place, opts: GoToOptions = {}) {
  record(opts.from ?? snapshot());
  quietly(() => run(place));
  if (place.kind !== 'command') pushRecent(place);
}

function run(place: Place) {
  const s = useStore.getState();
  const t = Date.now();
  switch (place.kind) {
    case 'site':
    case 'world':
      s.set({ view: place.kind, placing: null, hover: null, focus: null });
      return;
    case 'command':
      COMMANDS[place.id as CommandId]?.();
      return;
    case 'version':
      s.set({ panel: 'proposals' });
      return;
    case 'building': {
      if (!s.project.buildings.some(b => b.id === place.id)) return;
      if (place.id !== s.project.activeBuildingId) s.apply({ t: 'enterBuilding', id: place.id }, 'Open building');
      useStore.getState().set({ view: 'orbit', focus: { kind: 'hall', t }, placing: null, hover: null });
      useStore.getState().select([]);
      return;
    }
    case 'room':
    case 'item': {
      const bid = place.buildingId ?? s.project.activeBuildingId;
      if (!s.project.buildings.some(b => b.id === bid)) return;
      const focus = { kind: place.kind === 'room' ? 'zone' as const : 'item' as const, id: place.id, t };
      // A focus sent together with the building switch or view change becomes the camera's destination,
      // so the flight goes straight to the room or machine instead of stopping at the hall first.
      if (bid !== s.project.activeBuildingId) s.apply({ t: 'enterBuilding', id: bid }, 'Open building');
      const st = useStore.getState();
      st.set({ view: insideView(st.view), focus, placing: null, hover: null });
      st.select(place.kind === 'item' ? [place.id] : []);
      return;
    }
  }
}
