import { useEffect, useRef, useState } from 'react';
import { Undo2 } from 'lucide-react';
import { useStore } from '../core/store';
import type { Project, ViewMode } from '../core/types';
import { undo as undoSound } from './sfx';
import styles from './UndoToast.module.css';
import CloseButton from './CloseButton';
import { hasEdits, useLeaveGuard } from './useLeaveGuard';
import { useToastLife } from './useToastLife';
import { useSaved } from '../services/autosave';

const SHOW_MS = 5000;
const BIG = /^(delete|remove building|move building|versions|site|add|paste)$|version|restore|morph|paint|apply/i;
/** A quiet second line for actions with an obvious next step. */
const HINT: Record<string, string> = { Cut: 'Ctrl+V to paste' };

type StorePatch = Parameters<ReturnType<typeof useStore.getState>['set']>[0];
/** The view the replaced project was seen in, restored with it by the pill's Undo. */
interface Restore { view: ViewMode }
let offer: ((label: string, restore: Restore) => void) | null = null;

/**
 * Opens another project. If the current one has edits, or is work brought back from an earlier visit, one undo step
 * (Ctrl+Z, or the pill's Undo) brings it back with its own history.
 */
export function replaceProject(next: Project, patch: StorePatch) {
  const st = useStore.getState();
  const keep = hasEdits() || useSaved.getState().restored?.id === st.project.id;
  const restore = keep ? { view: st.view } : null;
  st.replace(next, `Opened ${next.name}`, keep);
  st.set(patch);
  if (restore) offer?.(`Opened ${next.name}`, restore);
}

/**
 * Small "<action> · Undo" prompt after a destructive or large change. One at a time, gone after 5 s or the next action.
 * Also guards the tab against closing over unsaved edits and retires toasts nobody else clears.
 */
export default function UndoToast() {
  useLeaveGuard();
  useToastLife();
  const [note, setNote] = useState<{ label: string; key: number; restore?: Restore } | null>(null);
  const [presenting, setPresenting] = useState(false);
  const timer = useRef(0);
  const shown = useRef<string | null>(null);
  const dismiss = () => { window.clearTimeout(timer.current); shown.current = null; setNote(null); };

  useEffect(() => {
    let key = 0;
    const hide = () => { shown.current = null; setNote(null); };
    const clear = () => { window.clearTimeout(timer.current); hide(); };
    const show = (label: string, restore?: Restore) => {
      window.clearTimeout(timer.current);
      shown.current = label;
      setNote({ label, key: ++key, restore });
      timer.current = window.setTimeout(hide, SHOW_MS);
    };
    offer = show;
    const unsub = useStore.subscribe((s, prev) => {
      if (s.pastLabels.length > prev.pastLabels.length && s.past.length > prev.past.length) {
        const label = s.pastLabels[s.pastLabels.length - 1] ?? 'Edit';
        const before = prev.project, after = s.project;
        const switched = after.activeBuildingId !== before.activeBuildingId;
        const removed = after.buildings.length < before.buildings.length || (!switched && after.items.length < before.items.length);
        if (!switched && (BIG.test(label) || removed)) {
          // Replaces the ad-hoc "Ctrl+Z to undo" toast for the same action.
          if (s.toast && /undo/i.test(s.toast)) useStore.getState().set({ toast: null });
          show(label);
        } else clear();
      } else if (s.pastLabels.length < prev.pastLabels.length || s.future.length > prev.future.length) clear();
      // A toast that repeats the pill's own action ("Cut · Ctrl+V to paste") would sit on top of it.
      if (shown.current && s.toast && s.toast !== prev.toast && s.toast.startsWith(`${shown.current} ·`)) useStore.getState().set({ toast: null });
    });
    const poll = window.setInterval(() => setPresenting(!!document.body.dataset.presenting), 400);
    return () => { offer = null; unsub(); window.clearInterval(poll); window.clearTimeout(timer.current); };
  }, []);

  if (!note || presenting) return null;
  const hint = HINT[note.label];
  const undo = () => {
    undoSound();
    const st = useStore.getState();
    st.undo();
    if (note.restore) st.set({ started: true, view: note.restore.view, focus: null, modal: 'none', panel: 'none', placing: null });
    dismiss();
  };
  return (
    <div className={styles.toast} role="status" key={note.key}>
      <span className={styles.text}>
        <span className={styles.label}>{note.label}</span>
        {hint && <span className={styles.hint}>{hint}</span>}
      </span>
      <span className={styles.dot} aria-hidden>·</span>
      <button className={styles.btn} onClick={undo}>
        <Undo2 size={13} aria-hidden /> Undo
      </button>
      <CloseButton className={styles.x} onClick={dismiss} />
    </div>
  );
}
