import { useEffect } from 'react';
import { Check, DoorOpen, Scaling, SquareDashedMousePointer, Warehouse, type LucideIcon } from 'lucide-react';
import { useStore } from '../core/store';
import { activeBuilding } from '../core/site';
import { sizeClassOf } from '../core/hallEdit';
import { closeHallEditor, setHallTool, useHallEdit, type HallTool } from '../render/hall/store';
import css from './HallEditor.module.css';

export { openHallEditor, closeHallEditor, useHallEdit } from '../render/hall/store';

const TOOLS: { id: HallTool; label: string; icon: LucideIcon; hint: string }[] = [
  { id: 'resize', label: 'Resize', icon: Scaling, hint: 'Drag a handle' },
  { id: 'door', label: 'Door', icon: DoorOpen, hint: 'Click a wall · Right-click removes' },
  { id: 'gate', label: 'Gate', icon: Warehouse, hint: 'Click a wall · Right-click removes' },
  { id: 'room', label: 'Room', icon: SquareDashedMousePointer, hint: 'Drag on the floor' },
];

const fmt = (m: number) => `${+m.toFixed(2)}`;

/** Floating card for editing the active building's shell; the stage half lives in render/hall. */
export default function HallEditor() {
  const on = useHallEdit(s => s.on);
  const tool = useHallEdit(s => s.tool);
  const note = useHallEdit(s => s.note);
  const view = useStore(s => s.view);
  const placing = useStore(s => s.placing !== null);
  const name = useStore(s => activeBuilding(s.project)?.name ?? s.project.name);
  const W = useStore(s => s.project.hall.width);
  const D = useStore(s => s.project.hall.depth);

  // Leaving the hall views or picking up equipment ends editing.
  useEffect(() => {
    if (on && ((view !== 'plan' && view !== 'orbit') || placing)) closeHallEditor();
  }, [on, view, placing]);

  useEffect(() => {
    if (!on) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || useHallEdit.getState().busy || useStore.getState().modal !== 'none') return;
      e.stopPropagation();
      closeHallEditor();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [on]);

  if (!on) return null;
  const hint = note ?? TOOLS.find(t => t.id === tool)?.hint;

  return (
    <section className={css.card} aria-label="Edit building">
      <div className={css.head}>
        <span className={css.name} title={name}>{name}</span>
        <span className={css.chip} title="Size class">{sizeClassOf(W, D)}</span>
      </div>
      <div className={css.tools} role="toolbar" aria-label="Building tools">
        {TOOLS.map(t => (
          <button key={t.id} type="button" className={css.tile} aria-pressed={tool === t.id} onClick={() => setHallTool(t.id)}>
            <t.icon size={20} strokeWidth={1.8} aria-hidden />
            <span>{t.label}</span>
          </button>
        ))}
        <button type="button" className={`${css.tile} ${css.done}`} onClick={closeHallEditor}>
          <Check size={20} strokeWidth={2} aria-hidden />
          <span>Done</span>
        </button>
      </div>
      <p className={note ? `${css.hint} ${css.note}` : css.hint} role="status">{hint}</p>
      <details className={css.details}>
        <summary>Details</summary>
        <div className={css.dims}>{fmt(W)} × {fmt(D)} m</div>
      </details>
    </section>
  );
}
