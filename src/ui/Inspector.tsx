import { useEffect, useState } from 'react';
import {
  Lock, Unlock, Copy, Trash2, RotateCw, Group, ChevronDown, Minus, Plus,
  AlignStartVertical, AlignCenterVertical, AlignEndVertical,
  AlignStartHorizontal, AlignCenterHorizontal, AlignEndHorizontal,
} from 'lucide-react';
import { useStore, uid } from '../core/store';
import type { Item, DimSource } from '../core/types';
import { footprint, bounds } from '../core/geometry';
import { useAnalysis } from '../analysis/useAnalysis';
import { stationLoad } from '../analysis/station';
import s from './Inspector.module.css';

const SOURCE: Record<DimSource, string> = { drawing: 'Drawing', cad: 'CAD', catalog: 'Catalog', estimate: 'Estimate', user: 'User' };
const SWATCHES = ['#64748b', '#0b5fff', '#14b8a6', '#16a34a', '#f59e0b', '#e11d48'];
const r2 = (n: number) => Math.round(n * 100) / 100;

function Num({ label, value, onCommit, step = 0.05, min, disabled }: {
  label: string; value: number; onCommit: (v: number) => void; step?: number; min?: number; disabled?: boolean;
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
      <span className={s.lab}>{label}{disabled && <Lock size={9} aria-label="Locked" />}</span>
      <input
        className={s.num} type="number" step={step} min={min} value={draft} disabled={disabled}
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

function Act({ title, onClick, children, danger, on }: { title: string; onClick: () => void; children: React.ReactNode; danger?: boolean; on?: boolean }) {
  return (
    <button className={`${s.act} ${danger ? s.danger : ''}`} title={title} aria-label={title} aria-pressed={on} onClick={onClick}>{children}</button>
  );
}

function Actions({ items }: { items: Item[] }) {
  const apply = useStore(st => st.apply);
  const select = useStore(st => st.select);
  const allLocked = items.every(i => i.locked);
  const ids = items.map(i => i.id);
  const rotate = () => apply({ t: 'updateItems', patches: items.filter(i => !i.locked).map(i => ({ id: i.id, patch: { rotation: (i.rotation + 90) % 360 } })) });
  const duplicate = () => {
    const copies = items.map(i => ({ ...i, id: uid('item'), position: { x: i.position.x + 0.5, y: i.position.y + 0.5 }, groupId: undefined, locked: false }));
    apply({ t: 'addItems', items: copies });
    select(copies.map(c => c.id));
  };
  const lock = () => apply({ t: 'updateItems', patches: ids.map(id => ({ id, patch: { locked: !allLocked } })) });
  const del = () => { apply({ t: 'removeItems', ids }); select([]); };
  return (
    <div className={s.acts}>
      <Act title="Rotate 90°" onClick={rotate}><RotateCw size={16} /></Act>
      <Act title="Duplicate" onClick={duplicate}><Copy size={16} /></Act>
      <Act title={allLocked ? 'Unlock' : 'Lock'} onClick={lock} on={allLocked}>{allLocked ? <Lock size={16} /> : <Unlock size={16} />}</Act>
      <Act title="Delete" onClick={del} danger><Trash2 size={16} /></Act>
    </div>
  );
}

function Single({ item }: { item: Item }) {
  const apply = useStore(st => st.apply);
  const project = useStore(st => st.project);
  const { conflicts } = useAnalysis();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [item.id]);
  const patch = (p: Partial<Item>) => apply({ t: 'updateItems', patches: [{ id: item.id, patch: p }] });
  const cad = item.provenance.source === 'cad';
  const mine = conflicts.filter(c => c.ids.includes(item.id)).slice(0, 2);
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
      <div className={s.meta}>{item.size.w.toFixed(2)} × {item.size.d.toFixed(2)} × {item.size.h.toFixed(2)} m · {(item.size.w * item.size.d).toFixed(1)} m²</div>
      <Actions items={[item]} />
      {mine.map(c => (
        <div key={c.id} className={`${s.conf} ${c.severity === 'error' ? s.err : s.warn}`}>{c.message}</div>
      ))}
      <button className={s.more} aria-expanded={open} onClick={() => setOpen(o => !o)}>
        Details <ChevronDown size={14} className={open ? s.flip : ''} />
      </button>
      {open && (
        <div className={s.details}>
          <div className={s.grid3}>
            <Num label="X" value={item.position.x} disabled={item.locked} onCommit={v => patch({ position: { ...item.position, x: v } })} />
            <Num label="Y" value={item.position.y} disabled={item.locked} onCommit={v => patch({ position: { ...item.position, y: v } })} />
            <Num label="Rotation" value={item.rotation} step={1} disabled={item.locked} onCommit={v => patch({ rotation: ((v % 360) + 360) % 360 })} />
            <Num label="W" value={item.size.w} min={0.05} disabled={cad} onCommit={v => setSize('w', v)} />
            <Num label="D" value={item.size.d} min={0.05} disabled={cad} onCommit={v => setSize('d', v)} />
            <Num label="H" value={item.size.h} min={0.05} disabled={cad} onCommit={v => setSize('h', v)} />
          </div>
          <div className={s.line}>
            <span className={s.lab}>Colour</span>
            <span className={s.swatches}>
              {SWATCHES.map(c => (
                <button key={c} className={`${s.sw} ${item.color === c ? s.swOn : ''}`} style={{ background: c }} aria-label={c} onClick={() => patch({ color: c })} />
              ))}
            </span>
          </div>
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

type Box = { x0: number; y0: number; x1: number; y1: number };

function Multi({ items }: { items: Item[] }) {
  const apply = useStore(st => st.apply);
  const boxes = items.map(i => ({ i, b: bounds(footprint(i)) as Box }));
  const all = bounds(boxes.flatMap(x => [{ x: x.b.x0, y: x.b.y0 }, { x: x.b.x1, y: x.b.y1 }])) as Box;

  const align = (k: 'l' | 'cx' | 'r' | 't' | 'cy' | 'b') => {
    const patches = boxes.filter(x => !x.i.locked).map(({ i, b }) => {
      let dx = 0, dy = 0;
      if (k === 'l') dx = all.x0 - b.x0;
      else if (k === 'r') dx = all.x1 - b.x1;
      else if (k === 'cx') dx = (all.x0 + all.x1) / 2 - (b.x0 + b.x1) / 2;
      else if (k === 't') dy = all.y0 - b.y0;
      else if (k === 'b') dy = all.y1 - b.y1;
      else dy = (all.y0 + all.y1) / 2 - (b.y0 + b.y1) / 2;
      return { id: i.id, patch: { position: { x: i.position.x + dx, y: i.position.y + dy } } };
    });
    apply({ t: 'updateItems', patches });
  };
  const group = () => { const g = uid('grp'); apply({ t: 'updateItems', patches: items.map(i => ({ id: i.id, patch: { groupId: g } })) }); };
  const al = (k: Parameters<typeof align>[0], icon: React.ReactNode, t: string) => <Act title={t} onClick={() => align(k)}>{icon}</Act>;

  return (
    <>
      <div className={s.head}><span className={s.multi}>{items.length} items</span></div>
      <div className={s.meta}>{(all.x1 - all.x0).toFixed(2)} × {(all.y1 - all.y0).toFixed(2)} m</div>
      <Actions items={items} />
      <div className={s.acts}>
        {al('l', <AlignStartVertical size={16} />, 'Align left')}
        {al('cx', <AlignCenterVertical size={16} />, 'Align centre')}
        {al('r', <AlignEndVertical size={16} />, 'Align right')}
        {al('t', <AlignStartHorizontal size={16} />, 'Align top')}
        {al('cy', <AlignCenterHorizontal size={16} />, 'Align middle')}
        {al('b', <AlignEndHorizontal size={16} />, 'Align bottom')}
      </div>
      <button className={s.group} onClick={group}><Group size={14} /> Group</button>
    </>
  );
}

export default function Inspector() {
  const selection = useStore(st => st.selection);
  const panel = useStore(st => st.panel);
  const allItems = useStore(st => st.project.items);
  if (!selection.length || panel !== 'none') return null;
  const items = allItems.filter(i => selection.includes(i.id));
  if (!items.length) return null;
  return (
    <aside className={s.card} onPointerDown={e => e.stopPropagation()}>
      {items.length === 1 ? <Single item={items[0]} /> : <Multi items={items} />}
    </aside>
  );
}
