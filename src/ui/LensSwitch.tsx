import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ChevronUp, CircleCheck, DoorOpen, Eye, Grid3x3, Waves, type LucideIcon } from 'lucide-react';
import { useStore } from '../core/store';
import { LENSES, availableLenses, nextLens, useLens, type LensId } from '../render/look/lensStore';
import { rampCss } from '../render/look/ramps';
import css from './LensSwitch.module.css';

const ICON: Record<LensId, LucideIcon> = { normal: Eye, status: CircleCheck, flow: Waves, safety: DoorOpen, blueprint: Grid3x3 };

const SWATCH: Record<LensId, string> = {
  normal: 'linear-gradient(135deg, #f4f2ee, #c9ced6)',
  status: 'conic-gradient(#16a34a 0 50%, #f59e0b 0 75%, #e11d48 0)',
  flow: rampCss('flow') ?? '',
  safety: rampCss('safety') ?? '',
  blueprint: 'repeating-linear-gradient(0deg, transparent 0 5px, rgba(98,214,255,.75) 5px 6px), repeating-linear-gradient(90deg, #0d1f3c 0 5px, rgba(98,214,255,.75) 5px 6px)',
};

const BUILDING_VIEWS = new Set(['plan', 'orbit', 'walk']);

const typing = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
};

function Legend({ lens }: { lens: LensId }) {
  if (lens === 'status') {
    return (
      <div className={css.legend} aria-label="Ready, tight, blocked">
        <i style={{ background: '#16a34a' }} />Ready<span>·</span>
        <i style={{ background: '#f59e0b' }} />Tight<span>·</span>
        <i style={{ background: '#e11d48' }} />Blocked
      </div>
    );
  }
  const ramp = rampCss(lens);
  if (!ramp || (lens !== 'flow' && lens !== 'safety')) return null;
  const [lo, hi] = lens === 'flow' ? ['Quiet', 'Busy'] : ['Near', 'Far'];
  return (
    <div className={css.legend}>
      {lo}<b style={{ background: ramp } as CSSProperties} aria-hidden />{hi}
    </div>
  );
}

/** Lens pill at the bottom left of the stage: recolours the hall by status, flow, safety or as a blueprint. */
export default function LensSwitch() {
  const view = useStore(s => s.view);
  const started = useStore(s => s.started);
  const hall = useStore(s => s.project.hall);
  const flows = useStore(s => s.project.flows);
  const items = useStore(s => s.project.items);
  const lens = useLens(s => s.lens);
  const setLens = useLens(s => s.setLens);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const visible = started && BUILDING_VIEWS.has(view);
  const available = useMemo(() => availableLenses({ hall, flows, items }), [hall, flows, items]);

  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && open) { setOpen(false); return; }
      if (e.key.toLowerCase() !== 'l' || e.ctrlKey || e.metaKey || e.altKey || e.repeat || typing(e.target)) return;
      e.preventDefault();
      const s = useLens.getState();
      s.setLens(nextLens(s.lens, available));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [visible, available, open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('pointerdown', onDown);
    return () => window.removeEventListener('pointerdown', onDown);
  }, [open]);

  if (!visible) return null;
  const Icon = ICON[lens];
  const name = LENSES.find(l => l.id === lens)?.name ?? 'Normal';

  return (
    <div ref={root} className={css.root} data-chrome>
      {open && (
        <div className={css.menu} role="group" aria-label="Lenses">
          {LENSES.filter(l => available.includes(l.id)).map(l => (
            <button
              key={l.id}
              type="button"
              className={css.swatch}
              aria-pressed={l.id === lens}
              onClick={() => { setLens(l.id); setOpen(false); }}
            >
              <span className={css.chip} style={{ background: SWATCH[l.id] }} aria-hidden />
              <span className={css.name}>{l.name}</span>
            </button>
          ))}
        </div>
      )}
      <button
        type="button"
        className={css.pill}
        aria-haspopup="true"
        aria-expanded={open}
        title="Lens (L)"
        onClick={() => setOpen(o => !o)}
      >
        <Icon size={16} aria-hidden />
        <span>{name}</span>
        <span className="sr-only">lens</span>
        <ChevronUp size={14} className={css.chev} aria-hidden />
      </button>
      <Legend lens={lens} />
    </div>
  );
}
