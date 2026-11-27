import { Undo2, Redo2 } from 'lucide-react';
import { useStore } from '../core/store';

export default function UndoRedo() {
  const canUndo = useStore(s => s.past.length > 0);
  const canRedo = useStore(s => s.future.length > 0);
  const view = useStore(s => s.view);
  const undo = useStore(s => s.undo);
  const redo = useStore(s => s.redo);
  if (view === 'walk') return null;

  return (
    <div className="undo-redo">
      <button className="icon-btn float" title="Undo (Ctrl+Z)" aria-label="Undo" aria-keyshortcuts="Control+Z" disabled={!canUndo} onClick={undo}>
        <Undo2 size={16} aria-hidden />
      </button>
      <button className="icon-btn float" title="Redo (Ctrl+Shift+Z)" aria-label="Redo" aria-keyshortcuts="Control+Shift+Z" disabled={!canRedo} onClick={redo}>
        <Redo2 size={16} aria-hidden />
      </button>
    </div>
  );
}
