import { useEffect, useState } from 'react';
import { Lock, Unlock, Copy, Trash2, RotateCcw, ChevronDown, Minus, Plus, Check, X, TriangleAlert } from 'lucide-react';
import { useStore } from '../core/store';
import type { Item, DimSource } from '../core/types';
import * as A from '../core/actions';
import { stationLoad } from '../analysis/station';
import { itemStatus, REASON_LABEL, REASON_STATUS, STATUS_COLOR, type Status } from '../analysis/status';
import { useRadial } from './RadialMenu';
import s from './Inspector.module.css';

const STATUS_WORD: Record<Status, string> = { ok: 'Ready', tight: 'Tight', blocked: 'Blocked' };
const STATUS_ICON = { ok: Check, tight: TriangleAlert, blocked: X } as const;

const SOURCE: Record<DimSource, string> = { drawing: 'Drawing', cad: 'CAD', catalog: 'Catalog', estimate: 'Estimate', user: 'User' };
const SWATCHES = ['#64748b', '#2563eb', '#0d9488', '#16a34a', '#d97706', '#dc2626', '#9333ea', '#db2777'];
const r2 = (n: number) => Math.round(n * 100) / 100;

function Num({ label, value, onCommit, step = 0.05, min }: {
  label: string; value: number; onCommit: (v: number) => void; step?: number; min?: number;
}) {
  const [draft, setDraft] = useState(String(r2(value)));
  useEffect(() => setDraft(String(r2(value))), [value]);
  const commit = () => {
    const v = parseFloat(draft);
    if (!Number.isFinite(v)) return setDraft(String(r2(value)));
    const c = min !== undefined ? Math.max(min, v) : v;
    setDraft(String(r2(c)));
    if (c !== value) onCommit(c);
  };
  return (
    <label className={s.field}>
      <span className={s.lab}>{label}</span>
      <input
        className={s.num} type="number" step={step} min={min} value={draft}
        onChange={e => setDraft(e.target.value)} onBlur={commit}
        onKeyDown={e => { if (e.key === 'Enter') { commit(); (e.target as HTMLInputElement).blur(); } e.stopPropagation(); }}
      />
    </label>
  );
}

function Name({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
  const [d, setD] = useState(value);
  useEffect(() => setD(value), [value]);
  return (
    <input
      className={s.name} value={d} aria-label="Name"
      onChange={e => setD(e.target.value)}
      onBlur={() => { const v = d.trim(); if (v && v !== value) onCommit(v); else setD(value); }}
      onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLElement).blur(); e.stopPropagation(); }}
    />
  );
}

function Tag({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
  const [d, setD] = useState(value);
  useEffect(() => setD(value), [value]);
  return (
    <input
      className={s.tagIn} value={d} aria-label="Tag" maxLength={8}
      onChange={e => setD(e.target.value)}
      onBlur={() => { const v = d.trim(); if (v && v !== value) onCommit(v); else setD(value); }}
      onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLElement).blur(); e.stopPropagation(); }}
    />
  );
}

function Act({ title, onClick, children, danger, on, disabled }: {
  title: string; onClick: () => void; children: React.ReactNode; danger?: boolean; on?: boolean; disabled?: boolean;
}) {
  return (
    <button className={`${s.act} ${danger ? s.danger : ''}`} title={title} aria-label={title} aria-pressed={on} disabled={disabled} onClick={onClick}>{children}</button>
  );
}

function Actions({ items }: { items: Item[] }) {
  // The radial menu offers the same buttons; show them in one place at a time.
  const radial = useRadial(st => !!st.open);
  if (radial) return null;
  const allLocked = items.every(i => i.locked);
  const ids = items.map(i => i.id);
  return (
    <div className={s.acts}>
      <Act title="Rotate 90°" onClick={() => A.rotate(ids, 90)} disabled={allLocked}><RotateCcw size={16} /></Act>
      <Act title="Duplicate" onClick={() => A.duplicate(ids)}><Copy size={16} /></Act>
      <Act title={allLocked ? 'Unlock' : 'Lock'} onClick={() => A.toggleLock(ids)} on={allLocked}>{allLocked ? <Lock size={16} /> : <Unlock size={16} />}</Act>
      <Act title="Delete" onClick={() => A.remove(ids)} danger disabled={allLocked}><Trash2 size={16} /></Act>
    </div>
  );
}

function Single({ item }: { item: Item }) {
  const apply = useStore(st => st.apply);
  const project = useStore(st => st.project);
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [item.id]);
  const patch = (p: Partial<Item>) => apply({ t: 'updateItems', patches: [{ id: item.id, patch: p }] });
  const cad = item.provenance.source === 'cad';
  const st = itemStatus(project, item.id);
  const StIcon = STATUS_ICON[st.status];
  const setSize = (k: 'w' | 'd' | 'h', v: number) => patch({ size: { ...item.size, [k]: v } });
  const ops = item.props.operators ?? 0;
  const load = open ? stationLoad(project, item.id) : null;

  return (
    <>
      <div className={s.head}>
        <span className={s.chip}>{item.label}</span>
        <Name value={item.name} onCommit={v => patch({ name: v })} />
        <span className={s.src} title={item.provenance.note ?? item.provenance.file}>{SOURCE[item.provenance.source]}</span>
      </div>
      <div className={s.chips}>
        <span className={s.tag} style={{ ['--c' as string]: STATUS_COLOR[st.status] }}>
          <StIcon size={11} strokeWidth={3} aria-hidden />{STATUS_WORD[st.status]}
        </span>
        {st.reasons.map(r => (
          <span key={r} className={s.tag} style={{ ['--c' as string]: STATUS_COLOR[REASON_STATUS[r]] }}>{REASON_LABEL[r]}</span>
        ))}
      </div>
      <Actions items={[item]} />
      <button className={s.more} aria-expanded={open} onClick={() => setOpen(o => !o)}>
        Details <ChevronDown size={14} className={open ? s.flip : ''} />
      </button>
      {open && (
        <div className={s.details}>
          <div className={s.meta}>{item.size.w.toFixed(2)} × {item.size.d.toFixed(2)} × {item.size.h.toFixed(2)} m · {(item.size.w * item.size.d).toFixed(1)} m²</div>
          <div className={s.swatches} role="group" aria-label="Colour">
            {SWATCHES.map(c => (
              <button key={c} className={s.sw} style={{ background: c }} aria-label={`Colour ${c}`} aria-pressed={item.color === c} onClick={() => patch({ color: c })} />
            ))}
            <input type="color" className={s.pick} aria-label="Custom colour" value={/^#[0-9a-f]{6}$/i.test(item.color ?? '') ? item.color : '#64748b'} onChange={e => patch({ color: e.target.value })} />
            {item.color && <button className={s.sw + ' ' + s.reset} aria-label="Reset colour" title="Reset colour" onClick={() => patch({ color: undefined })}><X size={10} /></button>}
          </div>
          <label className={s.line}>
            <span className={s.lab}>Tag</span>
            <Tag value={item.label} onCommit={v => patch({ label: v })} />
          </label>
          <div className={s.line}>
            <span className={s.lab}>Elevation</span>
            <span className={s.step}>
              <button aria-label="Lower" disabled={item.elevation <= 0} onClick={() => patch({ elevation: Math.max(0, r2(item.elevation - 0.05)) })}><Minus size={12} /></button>
              <b className={s.elev}>{r2(item.elevation).toFixed(2)} m</b>
              <button aria-label="Raise" disabled={item.elevation >= 6} onClick={() => patch({ elevation: Math.min(6, r2(item.elevation + 0.05)) })}><Plus size={12} /></button>
            </span>
          </div>
          {!cad && (
            <div className={s.grid3}>
              <Num label="W" value={item.size.w} min={0.05} onCommit={v => setSize('w', v)} />
              <Num label="D" value={item.size.d} min={0.05} onCommit={v => setSize('d', v)} />
              <Num label="H" value={item.size.h} min={0.05} onCommit={v => setSize('h', v)} />
            </div>
          )}
          <div className={s.line}>
            <span className={s.lab}>Operators</span>
            <span className={s.step}>
              <button aria-label="Fewer operators" disabled={ops <= 0} onClick={() => patch({ props: { ...item.props, operators: ops - 1 } })}><Minus size={12} /></button>
              <b>{ops}</b>
              <button aria-label="More operators" onClick={() => patch({ props: { ...item.props, operators: ops + 1 } })}><Plus size={12} /></button>
            </span>
          </div>
          {load && (
            <div className={s.load}>
              {load.ops.map((o, i) => (
                <div key={i} className={s.opRow}><span>{o.op}</span><span>{r2(o.minutes)} min</span></div>
              ))}
              <div className={s.bar} role="img" aria-label={`Utilisation ${Math.round(load.utilisation * 100)}%`}>
                <i className={load.utilisation > 1 ? s.over : ''} style={{ width: `${Math.min(100, load.utilisation * 100)}%` }} />
              </div>
              <div className={s.opRow}><span>Utilisation</span><span>{Math.round(load.utilisation * 100)}%</span></div>
            </div>
          )}
        </div>
      )}
    </>
  );
}

const MAX_CHIPS = 8;

function Multi({ items }: { items: Item[] }) {
  return (
    <>
      <div className={s.head + ' ' + s.labels}>
        {items.slice(0, MAX_CHIPS).map(i => <span key={i.id} className={s.chip}>{i.label}</span>)}
        {items.length > MAX_CHIPS && <span className={s.src}><span aria-hidden>…</span><span className="sr-only">and {items.length - MAX_CHIPS} more</span></span>}
      </div>
      <Actions items={items} />
    </>
  );
}

export default function Inspector() {
  const selection = useStore(st => st.selection);
  const panel = useStore(st => st.panel);
  const allItems = useStore(st => st.project.items);
  const outside = useStore(st => st.view === 'site' || st.view === 'world');
  if (!selection.length || panel !== 'none' || outside) return null;
  const items = allItems.filter(i => selection.includes(i.id));
  if (!items.length) return null;
  return (
    <aside className={s.card} onPointerDown={e => e.stopPropagation()}>
      {items.length === 1 ? <Single item={items[0]} /> : <Multi items={items} />}
    </aside>
  );
}
