import { useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import { Check, ChevronDown, GripVertical, Minus, Plus } from 'lucide-react';
import { STATUS_COLOR, STATUS_LABEL, type Status } from '../../analysis/status';
import { SWATCHES, loadClass, move, type Preset } from './meta';
import s from '../FlowPanel.module.css';

/** Status chip. `quiet` shows OK as a bare dot so only problems carry a label; `live` announces changes. */
export function StatusChip({ status, quiet, live }: { status: Status; quiet?: boolean; live?: boolean }) {
  const style = { ['--c' as string]: STATUS_COLOR[status] };
  if (quiet && status === 'ok') return <i className={s.dot} style={style} role="img" aria-label={STATUS_LABEL.ok} title={STATUS_LABEL.ok} />;
  return (
    <span className={s.tag} style={style} role={live ? 'status' : undefined}>
      <i className={s.dot} />{STATUS_LABEL[status]}
    </span>
  );
}

/** Load class chip that also opens the card's numbers. */
export function LoadToggle({ label, open, onToggle }: { label: string; open: boolean; onToggle: () => void }) {
  return (
    <button type="button" className={s.chipBtn} aria-expanded={open} onClick={onToggle} title="Details">
      {label}<ChevronDown size={12} style={{ transform: open ? 'rotate(180deg)' : undefined }} aria-hidden />
    </button>
  );
}

export function Stepper({ value, onChange, min = 1, max = 999, unit, label }: {
  value: number; onChange: (n: number) => void; min?: number; max?: number; unit?: string; label: string;
}) {
  const clamp = (n: number) => Math.max(min, Math.min(max, Math.round(n)));
  return (
    <span className={s.stepper}>
      <button type="button" aria-label={`Fewer ${label}`} onClick={() => onChange(clamp(value - 1))} disabled={value <= min}><Minus size={12} /></button>
      <input type="number" inputMode="numeric" aria-label={label} value={value} min={min} max={max}
        onChange={e => { const n = Number(e.target.value); if (Number.isFinite(n) && e.target.value !== '') onChange(clamp(n)); }} />
      {unit && <span className={s.unit}>{unit}</span>}
      <button type="button" aria-label={`More ${label}`} onClick={() => onChange(clamp(value + 1))} disabled={value >= max}><Plus size={12} /></button>
    </span>
  );
}

/** Light / Medium / Heavy presets, with the exact count as a stepper. */
export function LoadPicker({ value, onChange, presets, label }: {
  value: number; onChange: (n: number) => void; presets: Preset[]; label: string;
}) {
  const cls = loadClass(value, presets);
  return (
    <div className={s.load}>
      <div className={s.seg} role="radiogroup" aria-label={label}>
        {presets.map(p => (
          <button key={p.label} type="button" role="radio" aria-checked={cls === p.label} onClick={() => onChange(p.n)}>{p.label}</button>
        ))}
      </div>
      <Stepper value={value} onChange={onChange} label={label} />
    </div>
  );
}

export function Swatches({ value, onChange }: { value: string; onChange: (c: string) => void }) {
  return (
    <div className={s.swatches} role="radiogroup" aria-label="Colour">
      {SWATCHES.map(c => (
        <button key={c} type="button" role="radio" aria-checked={value.toLowerCase() === c} aria-label={c}
          className={s.swatch} style={{ background: c }} onClick={() => onChange(c)}>
          {value.toLowerCase() === c && <Check size={12} color="#fff" />}
        </button>
      ))}
    </div>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={s.field}>
      <span className={s.label}>{label}</span>
      {children}
    </div>
  );
}

/** Drag-to-reorder rows: drag starts from the grip only, and the grip also moves with the arrow keys. */
export function useReorder<T>(list: T[], onChange: (next: T[]) => void) {
  const [armed, setArmed] = useState<number | null>(null);
  const [from, setFrom] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const reset = () => { setArmed(null); setFrom(null); setOver(null); };
  const row = (i: number) => ({
    draggable: armed === i,
    'data-over': over === i && from !== null && from !== i ? (from < i ? 'below' : 'above') : undefined,
    onDragStart: (e: DragEvent) => { setFrom(i); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(i)); },
    onDragOver: (e: DragEvent) => { if (from === null) return; e.preventDefault(); setOver(i); },
    onDrop: (e: DragEvent) => { e.preventDefault(); if (from !== null) onChange(move(list, from, i)); reset(); },
    onDragEnd: reset,
  });
  const grip = (i: number, name: string) => (
    <button type="button" className={s.grip} aria-label={`Move ${name}`} title="Drag to reorder"
      onPointerDown={() => setArmed(i)} onPointerUp={() => setArmed(null)}
      onKeyDown={(e: KeyboardEvent) => {
        if (e.key === 'ArrowUp') { e.preventDefault(); onChange(move(list, i, i - 1)); }
        if (e.key === 'ArrowDown') { e.preventDefault(); onChange(move(list, i, i + 1)); }
      }}>
      <GripVertical size={14} />
    </button>
  );
  return { row, grip };
}
