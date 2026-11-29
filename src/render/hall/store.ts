import { create } from 'zustand';
import { useStore } from '../../core/store';

export type HallTool = 'resize' | 'door' | 'gate' | 'room';

interface HallEditState {
  on: boolean;
  tool: HallTool;
  /** Short feedback from the stage (a refused edit), cleared after a moment. */
  note: string | null;
  /** A drag is in progress on the stage (Esc cancels it instead of closing the editor). */
  busy: boolean;
}

export const useHallEdit = create<HallEditState>(() => ({ on: false, tool: 'resize', note: null, busy: false }));

/** Start editing the active building's shell: the plan unless the hall is already on stage, framed whole so every handle shows. */
export function openHallEditor() {
  const s = useStore.getState();
  if (s.view !== 'plan' && s.view !== 'orbit') s.set({ view: 'plan' });
  s.select([]);
  s.set({ hover: null, placing: null, tool: 'select', focus: { kind: 'hall', t: Date.now() } });
  useHallEdit.setState({ on: true, tool: 'resize', note: null, busy: false });
}

export function closeHallEditor() {
  useHallEdit.setState({ on: false, note: null, busy: false });
}

export const setHallTool = (tool: HallTool) => useHallEdit.setState({ tool, note: null });

let noteTimer: ReturnType<typeof setTimeout> | undefined;
export function hallNote(note: string) {
  useHallEdit.setState({ note });
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => { if (useHallEdit.getState().note === note) useHallEdit.setState({ note: null }); }, 2400);
}
