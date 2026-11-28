import { create } from 'zustand';
import { Check } from 'lucide-react';
import { useStore } from '../core/store';
import type { Comment } from '../core/types';
import s from './NotesList.module.css';
import CloseButton, { useEscClose } from './CloseButton';

/** Notes belong to a building through their id prefix; a trailing "~" marks a resolved note. */
export const noteId = (buildingId: string, u: string) => `${buildingId}:${u}`;
export const isResolved = (c: Comment) => c.id.endsWith('~');
export const inBuilding = (c: Comment, buildingId: string) => c.id.startsWith(`${buildingId}:`) || !c.id.includes(':');
export const toggleResolved = (c: Comment): Comment => ({ ...c, id: isResolved(c) ? c.id.slice(0, -1) : `${c.id}~` });

export const useNotesUi = create<{ open: boolean; showResolved: boolean; setOpen: (o: boolean) => void; setShowResolved: (v: boolean) => void }>(set => ({
  open: false, showResolved: false, setOpen: open => set({ open }), setShowResolved: showResolved => set({ showResolved }),
}));

export function ago(t: number, now = Date.now()) {
  const m = Math.max(0, Math.round((now - t) / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

export function useBuildingNotes() {
  const comments = useStore(st => st.project.comments);
  const bid = useStore(st => st.project.activeBuildingId);
  return comments.filter(c => inBuilding(c, bid));
}

export default function NotesList() {
  const { open, showResolved, setOpen, setShowResolved } = useNotesUi();
  const notes = useBuildingNotes();
  const all = useStore(st => st.project.comments);
  const apply = useStore(st => st.apply);
  const set = useStore(st => st.set);
  useEscClose(open, () => setOpen(false));
  if (!open) return null;
  const openCount = notes.filter(c => !isResolved(c)).length;
  const list = notes.map((c, i) => ({ c, n: i + 1 })).filter(({ c }) => showResolved || !isResolved(c));
  const focus = (c: Comment) => {
    const { x, y } = c.position;
    set({ focus: { kind: 'pose', pose: { position: [x + 6, 8, y + 6], target: [x, 0, y] }, t: Date.now() } });
  };
  return (
    <div className={`${s.pop} pill`} data-chrome role="dialog" aria-label="Notes">
      <div className={s.head}>
        <b>Notes</b>
        <label className={s.opt}><input type="checkbox" checked={showResolved} onChange={e => setShowResolved(e.target.checked)} /> Resolved</label>
        <CloseButton onClick={() => setOpen(false)} />
      </div>
      {list.length === 0 ? (
        <p className={s.empty}>{openCount === 0 ? 'No open notes. Press N, then click the layout.' : 'No notes.'}</p>
      ) : (
        <ul className={s.list}>
          {list.map(({ c, n }) => (
            <li key={c.id} className={isResolved(c) ? s.done : ''}>
              <button className={s.row} onClick={() => focus(c)}>
                <span className={s.num}>{n}</span>
                <span className={s.txt}>{c.text}</span>
                <span className={s.time}>{ago(c.createdAt)}</span>
              </button>
              <button className={s.x} aria-label={isResolved(c) ? 'Reopen note' : 'Resolve note'} onClick={() => apply({ t: 'setComments', comments: all.map(x => (x.id === c.id ? toggleResolved(x) : x)) })}><Check size={14} /></button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
