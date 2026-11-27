import { useEffect, useState } from 'react';
import {
  Lock, Unlock, Copy, Trash2, RotateCcw, RotateCw, Group, Ungroup,
  AlignStartVertical, AlignCenterVertical, AlignEndVertical,
  AlignStartHorizontal, AlignCenterHorizontal, AlignEndHorizontal,
  AlignHorizontalSpaceAround, AlignVerticalSpaceAround, AlertTriangle,
} from 'lucide-react';
import { useStore, uid } from '../core/store';
import type { Item, DimSource } from '../core/types';
import { footprint, bounds } from '../core/geometry';
import { useAnalysis } from '../analysis/useAnalysis';
import s from './Inspector.module.css';

const SOURCE: Record<DimSource, string> = { drawing: 'Drawing', cad: 'CAD', catalog: 'Catalog', estimate: 'Estimate', user: 'User' };
const SWATCHES = ['#64748b', '#0b5fff', '#0ea5e9', '#14b8a6', '#16a34a', '#f59e0b', '#f97316', '#e11d48'];
const r2 = (n: number) => Math.round(n * 100) / 100;

function Num({ label, value, onCommit, step = 0.05, min, suffix, disabled }: {
  label: string; value: number; onCommit: (v: number) => void; step?: number; min?: number; suffix?: string; disabled?: boolean;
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
      <span className={s.numWrap}>
        <input
          className={s.num} type="number" step={step} min={min} value={draft} disabled={disabled}
          onChange={e => setDraft(e.target.value)} onBlur={commit}
          onKeyDown={e => { if (e.key === 'Enter') { commit(); (e.target as HTMLInputElement).blur(); } e.stopPropagation(); }}
        />
        {suffix && <em>{suffix}</em>}
      </span>
    </label>
  );
}

function Text({ value, onCommit, className, placeholder, area }: { value: string; onCommit: (v: string) => void; className?: string; placeholder?: string; area?: boolean }) {
  const [d, setD] = useState(value);
  useEffect(() => setD(value), [value]);
  const commit = () => { if (d !== value) onCommit(d); };
  const onKeyDown = (e: React.KeyboardEvent) => { if (!area && e.key === 'Enter') (e.target as HTMLElement).blur(); e.stopPropagation(); };
  return area
    ? <textarea rows={3} className={className} placeholder={placeholder} value={d} onBlur={commit} onChange={e => setD(e.target.value)} onKeyDown={onKeyDown} />
    : <input className={className} placeholder={placeholder} value={d} onBlur={commit} onChange={e => setD(e.target.value)} onKeyDown={onKeyDown} />;
}

function Single({ item }: { item: Item }) {
  const apply = useStore(st => st.apply);
  const select = useStore(st => st.select);
  const analysis = useAnalysis();
  const patch = (p: Partial<Item>) => apply({ t: 'updateItems', patches: [{ id: item.id, patch: p }] });
  const cad = item.provenance.source === 'cad';
  const lockedGeom = !!item.locked;
  const conflicts = (analysis?.conflicts ?? []).filter(c => c.ids.includes(item.id));
  const setSize = (k: 'w' | 'd' | 'h', v: number) => patch({ size: { ...item.size, [k]: v } });

  const duplicate = () => {
    const c: Item = { ...item, id: uid('item'), position: { x: item.position.x + 0.6, y: item.position.y + 0.6 }, groupId: undefined, locked: false };
    apply({ t: 'addItems', items: [c] });
    select([c.id]);
  };
  const del = () => { apply({ t: 'removeItems', ids: [item.id] }); select([]); };

  return (
    <>
      <div className={s.head}>
        <Text className={s.tag} value={item.label} onCommit={v => patch({ label: v })} />
        <Text className={s.name} value={item.name} onCommit={v => patch({ name: v })} />
        <button className={s.icon} title={item.locked ? 'Unlock' : 'Lock'} aria-pressed={!!item.locked} onClick={() => patch({ locked: !item.locked })}>
          {item.locked ? <Lock size={15} /> : <Unlock size={15} />}
        </button>
      </div>
      <div className={s.row}>
        <span className={`${s.badge} ${s['src_' + item.provenance.source] ?? ''}`} title={item.provenance.note ?? item.provenance.file ?? `Dimensions from ${SOURCE[item.provenance.source].toLowerCase()}`}>
          {SOURCE[item.provenance.source]}
        </span>
        <span className={s.area}>{r2(item.size.w * item.size.d)} m² footprint</span>
      </div>

      <div className={s.sec}>
        <div className={s.title}>Size (m){cad && <span className={s.cad}><Lock size={11} /> CAD dimensions</span>}</div>
        <div className={s.grid3}>
          <Num label="W" value={item.size.w} min={0.05} disabled={cad} onCommit={v => setSize('w', v)} />
          <Num label="D" value={item.size.d} min={0.05} disabled={cad} onCommit={v => setSize('d', v)} />
          <Num label="H" value={item.size.h} min={0.05} disabled={cad} onCommit={v => setSize('h', v)} />
        </div>
      </div>

      <div className={s.sec}>
        <div className={s.title}>Position (m)</div>
        <div className={s.grid3}>
          <Num label="X" value={item.position.x} disabled={lockedGeom} onCommit={v => patch({ position: { ...item.position, x: v } })} />
          <Num label="Y" value={item.position.y} disabled={lockedGeom} onCommit={v => patch({ position: { ...item.position, y: v } })} />
          <Num label="Elevation" value={item.elevation} min={0} disabled={lockedGeom} onCommit={v => patch({ elevation: v })} />
        </div>
        <div className={s.rotRow}>
          <Num label="Rotation" value={item.rotation} step={1} suffix="°" disabled={lockedGeom} onCommit={v => patch({ rotation: ((v % 360) + 360) % 360 })} />
          <button className={s.btn} disabled={lockedGeom} title="Rotate -90°" onClick={() => patch({ rotation: (item.rotation + 270) % 360 })}><RotateCcw size={14} />90</button>
          <button className={s.btn} disabled={lockedGeom} title="Rotate +90°" onClick={() => patch({ rotation: (item.rotation + 90) % 360 })}><RotateCw size={14} />90</button>
        </div>
      </div>

      <div className={s.sec}>
        <div className={s.title}>Colour</div>
        <div className={s.swatches}>
          {SWATCHES.map(c => (
            <button key={c} className={`${s.sw} ${item.color === c ? s.swOn : ''}`} style={{ background: c }} aria-label={c} onClick={() => patch({ color: c })} />
          ))}
          <input className={s.picker} type="color" value={/^#[0-9a-f]{6}$/i.test(item.color ?? '') ? item.color : '#64748b'} onChange={e => patch({ color: e.target.value })} aria-label="Custom colour" />
        </div>
      </div>

      <div className={s.sec}>
        <div className={s.title}>Process</div>
        <div className={s.grid2}>
          <Num label="Operators" value={item.props.operators ?? 0} step={1} min={0} onCommit={v => patch({ props: { ...item.props, operators: v } })} />
          <Num label="Cycle time" value={item.props.cycleMin ?? 0} step={0.5} min={0} suffix="min" onCommit={v => patch({ props: { ...item.props, cycleMin: v } })} />
        </div>
        <Text area className={s.notes} placeholder="Notes" value={item.props.notes ?? ''} onCommit={v => patch({ props: { ...item.props, notes: v } })} />
      </div>

      {conflicts.length > 0 && (
        <div className={s.sec}>
          <div className={s.title}>Issues</div>
          {conflicts.map(c => (
            <div key={c.id} className={`${s.conf} ${c.severity === 'error' ? s.err : s.warn}`}>
              <AlertTriangle size={13} /><span>{c.message}</span>
            </div>
          ))}
        </div>
      )}

      <div className={s.actions}>
        <button className={s.btn} onClick={duplicate}><Copy size={14} />Duplicate</button>
        <button className={`${s.btn} ${s.danger}`} onClick={del}><Trash2 size={14} />Delete</button>
      </div>
    </>
  );
}

type Box = { x0: number; y0: number; x1: number; y1: number };

function Multi({ items }: { items: Item[] }) {
  const apply = useStore(st => st.apply);
  const select = useStore(st => st.select);
  const boxes = items.map(i => ({ i, b: bounds(footprint(i)) as Box }));
  const all = bounds(boxes.flatMap(x => [{ x: x.b.x0, y: x.b.y0 }, { x: x.b.x1, y: x.b.y1 }])) as Box;
  const grouped = items.some(i => i.groupId);
  const allLocked = items.every(i => i.locked);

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
  const distribute = (axis: 'x' | 'y') => {
    if (items.length < 3) return;
    const lo = axis === 'x' ? 'x0' : 'y0', hi = axis === 'x' ? 'x1' : 'y1';
    const sorted = [...boxes].sort((p, q) => p.b[lo] - q.b[lo]);
    const total = sorted.reduce((t, x) => t + (x.b[hi] - x.b[lo]), 0);
    const gap = (all[hi] - all[lo] - total) / (sorted.length - 1);
    let cur = all[lo];
    const patches: { id: string; patch: Partial<Item> }[] = [];
    for (const { i, b } of sorted) {
      const d = cur - b[lo];
      cur += b[hi] - b[lo] + gap;
      if (i.locked) continue;
      const pos = axis === 'x' ? { x: i.position.x + d, y: i.position.y } : { x: i.position.x, y: i.position.y + d };
      patches.push({ id: i.id, patch: { position: pos } });
    }
    apply({ t: 'updateItems', patches });
  };
  const setAll = (patch: Partial<Item>) => apply({ t: 'updateItems', patches: items.map(i => ({ id: i.id, patch })) });

  const btn = (k: Parameters<typeof align>[0], icon: React.ReactNode, t: string) => (
    <button className={s.icon} title={t} aria-label={t} onClick={() => align(k)}>{icon}</button>
  );

  return (
    <>
      <div className={s.head}><div className={s.multiTitle}>{items.length} items</div></div>
      <div className={s.row}><span className={s.area}>{r2(all.x1 - all.x0)} × {r2(all.y1 - all.y0)} m</span></div>
      <div className={s.sec}>
        <div className={s.title}>Align</div>
        <div className={s.iconRow}>
          {btn('l', <AlignStartVertical size={16} />, 'Align left')}
          {btn('cx', <AlignCenterVertical size={16} />, 'Centre horizontally')}
          {btn('r', <AlignEndVertical size={16} />, 'Align right')}
          <span className={s.sep} />
          {btn('t', <AlignStartHorizontal size={16} />, 'Align top')}
          {btn('cy', <AlignCenterHorizontal size={16} />, 'Centre vertically')}
          {btn('b', <AlignEndHorizontal size={16} />, 'Align bottom')}
        </div>
        <div className={s.iconRow}>
          <button className={s.btn} disabled={items.length < 3} onClick={() => distribute('x')}><AlignHorizontalSpaceAround size={14} />Distribute H</button>
          <button className={s.btn} disabled={items.length < 3} onClick={() => distribute('y')}><AlignVerticalSpaceAround size={14} />Distribute V</button>
        </div>
      </div>
      <div className={s.actions}>
        <button className={s.btn} onClick={() => setAll({ groupId: uid('grp') })}><Group size={14} />Group</button>
        <button className={s.btn} disabled={!grouped} onClick={() => setAll({ groupId: undefined })}><Ungroup size={14} />Ungroup</button>
        <button className={s.btn} onClick={() => setAll({ locked: !allLocked })}>{allLocked ? <Unlock size={14} /> : <Lock size={14} />}{allLocked ? 'Unlock all' : 'Lock all'}</button>
        <button className={`${s.btn} ${s.danger}`} onClick={() => { apply({ t: 'removeItems', ids: items.map(i => i.id) }); select([]); }}><Trash2 size={14} />Delete all</button>
      </div>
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
    <aside className={s.panel} onPointerDown={e => e.stopPropagation()}>
      {items.length === 1 ? <Single item={items[0]} /> : <Multi items={items} />}
    </aside>
  );
}
