import { useEffect, useRef, useState } from 'react';
import { Undo2 } from 'lucide-react';
import { useStore } from '../core/store';
import { undo as undoSound } from './sfx';
import styles from './UndoToast.module.css';
import CloseButton from './CloseButton';

const SHOW_MS = 5000;
const BIG = /^(delete|remove building|versions|site|add|paste)$|restore|morph|paint|apply/i;

/** Small "<action> · Undo" prompt after a destructive or large change. One at a time, gone after 5 s or the next action. */
export default function UndoToast() {
  const [note, setNote] = useState<{ label: string; key: number } | null>(null);
  const [presenting, setPresenting] = useState(false);
  const timer = useRef(0);

  useEffect(() => {
    let key = 0;
    const clear = () => { window.clearTimeout(timer.current); setNote(null); };
    const unsub = useStore.subscribe((s, prev) => {
      if (s.pastLabels.length > prev.pastLabels.length && s.past.length > prev.past.length) {
        const label = s.pastLabels[s.pastLabels.length - 1] ?? 'Edit';
        const before = prev.project, after = s.project;
        const switched = after.activeBuildingId !== before.activeBuildingId;
        const removed = after.buildings.length < before.buildings.length || (!switched && after.items.length < before.items.length);
        if (!switched && (BIG.test(label) || removed)) {
          // Replaces the ad-hoc "Ctrl+Z to undo" toast for the same action.
          if (s.toast && /undo/i.test(s.toast)) useStore.getState().set({ toast: null });
          window.clearTimeout(timer.current);
          setNote({ label, key: ++key });
          timer.current = window.setTimeout(() => setNote(null), SHOW_MS);
        } else clear();
      } else if (s.pastLabels.length < prev.pastLabels.length || s.future.length > prev.future.length) clear();
    });
    const poll = window.setInterval(() => setPresenting(!!document.body.dataset.presenting), 400);
    return () => { unsub(); window.clearInterval(poll); window.clearTimeout(timer.current); };
  }, []);

  if (!note || presenting) return null;
  return (
    <div className={styles.toast} role="status" key={note.key}>
      <span className={styles.label}>{note.label}</span>
      <span className={styles.dot} aria-hidden>·</span>
      <button className={styles.btn} onClick={() => { undoSound(); useStore.getState().undo(); setNote(null); window.clearTimeout(timer.current); }}>
        <Undo2 size={13} aria-hidden /> Undo
      </button>
      <CloseButton className={styles.x} onClick={() => { setNote(null); window.clearTimeout(timer.current); }} />
    </div>
  );
}
