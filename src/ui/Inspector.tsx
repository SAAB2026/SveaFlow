import { useEffect, useMemo, useRef, useState } from 'react';
import { Lock, Unlock, Copy, Trash2, RotateCcw, ChevronDown, Minus, Plus, Check, X, TriangleAlert, Wrench, Sparkles } from 'lucide-react';
import { useStore, type Ghost } from '../core/store';
import { suggestFix } from '../analysis/fix';
import type { Item, DimSource, Flow } from '../core/types';
import * as A from '../core/actions';
import { stationLoad, taktMinutes } from '../analysis/station';
import { itemStatus, REASON_LABEL, REASON_STATUS, STATUS_COLOR, type Status } from '../analysis/status';
import { useRadial } from './RadialMenu';
import { useStory } from './StoryPanel';
import { useInsights } from './Insights';
import { useScoreOpen } from './ScoreBadge';
import { cancelGesture } from '../render/fx/state';
import s from './Inspector.module.css';
import CloseButton from './CloseButton';

const STATUS_WORD: Record<Status, string> = { ok: 'Ready', tight: 'Tight', blocked: 'Blocked' };
const STATUS_ICON = { ok: Check, tight: TriangleAlert, blocked: X } as const;

const SOURCE: Record<DimSource, string> = { drawing: 'Drawing', cad: 'CAD', catalog: 'Catalog', estimate: 'Estimate', user: 'User' };
const SWATCHES = ['#64748b', '#2563eb', '#0d9488', '#16a34a', '#d97706', '#dc2626', '#9333ea', '#db2777'];
const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * A field being typed in: saved once on Enter or blur, and still saved (to the item it was typed for)
 * when the card closes or moves to another item mid-edit.
 */
function useDraft(value: string, save: (draft: string) => void) {
  const [draft, setDraft] = useState(value);
  const dirty = useRef(false);
  const latest = useRef({ draft, save });
  latest.current = { draft, save };
  useEffect(() => setDraft(value), [value]);
  const flush = () => {
    if (!dirty.current) return;
    dirty.current = false;
    latest.current.save(latest.current.draft);
  };
  useEffect(() => flush, []); // eslint-disable-line react-hooks/exhaustive-deps
  const change = (v: string) => { dirty.current = true; setDraft(v); };
  return { draft, setDraft, change, flush };
}

function Num({ label, value, onCommit, step = 0.05, min }: {
  label: string; value: number; onCommit: (v: number) => void; step?: number; min?: number;
}) {
  const { draft, setDraft, change, flush } = useDraft(String(r2(value)), d => {
    const v = parseFloat(d);
    if (!Number.isFinite(v)) return setDraft(String(r2(value)));
    const c = min !== undefined ? Math.max(min, v) : v;
    setDraft(String(r2(c)));
    if (c !== value) onCommit(c);
  });
  return (
    <label className={s.field}>
      <span className={s.lab}>{label}</span>
      <input
        className={s.num} type="number" step={step} min={min} value={draft}
        onChange={e => change(e.target.value)} onBlur={flush}
        onKeyDown={e => { if (e.key === 'Enter') { flush(); (e.target as HTMLInputElement).blur(); } e.stopPropagation(); }}
      />
    </label>
  );
}

function TextField({ value, onCommit, label, className, maxLength }: {
  value: string; onCommit: (v: string) => void; label: string; className: string; maxLength?: number;
}) {
  const { draft, setDraft, change, flush } = useDraft(value, d => {
    const v = d.trim();
    if (v && v !== value) onCommit(v); else setDraft(value);
  });
  return (
    <input
      className={className} value={draft} aria-label={label} maxLength={maxLength}
      onChange={e => change(e.target.value)} onBlur={flush}
      onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLElement).blur(); e.stopPropagation(); }}
    />
  );
}

const Name = ({ value, onCommit }: { value: string; onCommit: (v: string) => void }) =>
  <TextField value={value} onCommit={onCommit} label="Name" className={s.name} />;

const Tag = ({ value, onCommit }: { value: string; onCommit: (v: string) => void }) =>
  <TextField value={value} onCommit={onCommit} label="Tag" className={s.tagIn} maxLength={8} />;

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

const COLORS = ['#2563eb', '#0d9488', '#d97706', '#9333ea', '#db2777', '#16a34a'];

function Minutes({ value, onCommit }: { value: number; onCommit: (v: number) => void }) {
  const [v, setV] = useState(value);
  const timer = useRef<number | undefined>(undefined);
  const pending = useRef<(() => void) | null>(null);
  useEffect(() => setV(value), [value]);
  // A change still waiting when the card closes is saved rather than dropped.
  useEffect(() => () => { window.clearTimeout(timer.current); pending.current?.(); }, []);
  const set = (n: number) => {
    const c = Math.min(480, Math.max(1, Math.round(n)));
    setV(c);
    window.clearTimeout(timer.current);
    pending.current = () => { pending.current = null; onCommit(c); };
    timer.current = window.setTimeout(() => pending.current?.(), 400);
  };
  const by = (e: React.MouseEvent, dir: number) => set(v + dir * (e.shiftKey ? 5 : 1));
  return (
    <span className={s.mins}>
      <button aria-label="Fewer minutes" disabled={v <= 1} onClick={e => by(e, -1)}><Minus size={11} /></button>
      <input
        className={s.minIn} type="number" min={1} max={480} value={v} aria-label="Minutes"
        onChange={e => { const n = parseFloat(e.target.value); if (Number.isFinite(n)) set(n); }}
        onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLElement).blur(); e.stopPropagation(); }}
      />
      <button aria-label="More minutes" disabled={v >= 480} onClick={e => by(e, 1)}><Plus size={11} /></button>
      <span className={s.unit}>min</span>
    </span>
  );
}

/** Custom colour: the item follows the picker live, and the pick lands as one undo step when the picker closes. */
function ColourPick({ item }: { item: Item }) {
  const ref = useRef<HTMLInputElement>(null);
  const live = useRef(false);
  const id = item.id;
  const value = /^#[0-9a-f]{6}$/i.test(item.color ?? '') ? item.color! : '#64748b';
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const drop = () => { if (live.current) { live.current = false; cancelGesture(); } };
    const done = () => {
      drop();
      const cur = useStore.getState().project.items.find(i => i.id === id);
      if (cur && el.value !== cur.color) useStore.getState().apply({ t: 'updateItems', patches: [{ id, patch: { color: el.value } }] }, 'Colour');
    };
    el.addEventListener('change', done);
    return () => { el.removeEventListener('change', done); drop(); };
  }, [id]);
  return (
    <input
      ref={ref} type="color" className={s.pick} aria-label="Custom colour" value={value}
      onChange={e => { live.current = true; useStore.getState().preview({ t: 'updateItems', patches: [{ id, patch: { color: e.target.value } }] }); }}
    />
  );
}

function Work({ item }: { item: Item }) {
  const apply = useStore(st => st.apply);
  const project = useStore(st => st.project);
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [target, setTarget] = useState('');
  useEffect(() => { setOpen(false); setAdding(false); }, [item.id]);
  const flows = project.flows;
  const load = stationLoad(project, item.id);
  const rows = flows.flatMap(f => f.steps.map((st, i) => ({ f, st, i })).filter(r => r.st.itemId === item.id));
  const setFlows = (fn: (fs: Flow[]) => Flow[]) => apply({ t: 'setFlows', flows: fn(useStore.getState().project.flows) }, 'Work');
  const edit = (fid: string, i: number, p: { minutes?: number }) => {
    // A late save (the card closed or the building changed meanwhile) only lands on the step it was made for.
    if (useStore.getState().project.flows.find(f => f.id === fid)?.steps[i]?.itemId !== item.id) return;
    setFlows(fs => fs.map(f => f.id !== fid ? f : { ...f, steps: f.steps.map((x, k) => k === i ? { ...x, ...p } : x) }));
  };
  const remove = (fid: string, i: number) =>
    setFlows(fs => fs.map(f => f.id !== fid ? f : { ...f, steps: f.steps.filter((_, k) => k !== i) }));
  const flowId = flows.some(f => f.id === target) ? target : (rows[0]?.f.id ?? flows[0]?.id ?? '');
  const startAdd = () => { setName(''); setTarget(''); setAdding(true); };
  const add = () => {
    const op = name.trim() || 'Work';
    const step = { itemId: item.id, op, minutes: 10 };
    const f = flows.find(x => x.id === flowId);
    if (!rows.length && !f) {
      const nf: Flow = { id: 'flow-' + Date.now().toString(36), name: `Work at ${item.label}`, color: COLORS[flows.length % COLORS.length], batchesPerDay: 10, steps: [step] };
      setFlows(fs => [...fs, nf]);
    } else if (f) {
      setFlows(fs => fs.map(x => {
        if (x.id !== f.id) return x;
        let at = x.steps.length;
        for (let k = x.steps.length - 1; k >= 0; k--) if (x.steps[k].itemId === item.id) { at = k + 1; break; }
        return { ...x, steps: [...x.steps.slice(0, at), step, ...x.steps.slice(at)] };
      }));
    }
    setAdding(false); setOpen(true);
  };
  let fit: { word: string; color: string } | null = null;
  if (load) {
    const takt = taktMinutes(project);
    const cycle = load.ops.reduce((a, o) => a + o.minutes, 0) / load.operators;
    const ratio = takt > 0 ? cycle / takt : load.utilisation;
    fit = ratio > 1 ? { word: 'Over', color: STATUS_COLOR.blocked } : ratio > 0.85 ? { word: 'Tight', color: STATUS_COLOR.tight } : { word: 'Fits', color: STATUS_COLOR.ok };
  }
  return (
    <div className={s.work}>
      <button className={s.more} aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <Wrench size={12} aria-hidden /> Work{rows.length > 0 && <span className={s.count}>{rows.length}</span>}
        {fit && <span className={s.tag + ' ' + s.fit} style={{ ['--c' as string]: fit.color }}>{fit.word}<span className="sr-only"> against takt</span></span>}
        <ChevronDown size={14} className={open ? s.flip : ''} />
      </button>
      {open && (
        <div className={s.wlist}>
          {rows.map(({ f, st, i }) => (
            <div key={f.id + i} className={s.wrow}>
              <i className={s.dot} style={{ background: f.color }} title={f.name} />
              <span className={s.wop} title={`${st.op} · ${f.name}`}>{st.op}</span>
              <Minutes value={st.minutes} onCommit={v => edit(f.id, i, { minutes: v })} />
              <button className={s.del} aria-label={`Remove ${st.op}`} title="Remove" onClick={() => remove(f.id, i)}><X size={12} /></button>
            </div>
          ))}
          {load && (
            <div className={s.bar} role="img" aria-label={`Utilisation ${Math.round(load.utilisation * 100)}%`} title={`Utilisation ${Math.round(load.utilisation * 100)}%`}>
              <i className={load.utilisation > 1 ? s.over : ''} style={{ width: `${Math.min(100, load.utilisation * 100)}%` }} />
            </div>
          )}
          {adding ? (
            <div className={s.addForm}>
              <input
                className={s.num} autoFocus value={name} placeholder="Operation" aria-label="Operation name" maxLength={40}
                onChange={e => setName(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') add(); if (e.key === 'Escape') setAdding(false); e.stopPropagation(); }}
              />
              {flows.length > 0 && (
                <select className={s.num} aria-label="Flow" value={flowId} onChange={e => setTarget(e.target.value)}>
                  {flows.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              )}
              <span className={s.addBtns}>
                <button className={s.primary} onClick={add}>Add</button>
                <button className={s.ghost} onClick={() => setAdding(false)}>Cancel</button>
              </span>
            </div>
          ) : (
            <button className={s.addOp} onClick={startAdd}><Plus size={12} aria-hidden /> Add operation</button>
          )}
        </div>
      )}
    </div>
  );
}

function FixButton({ item }: { item: Item }) {
  const project = useStore(st => st.project);
  const fix = useMemo(() => suggestFix(project, item.id), [project, item.id]);
  const shown = useRef<Ghost | null>(null);
  const hide = () => {
    if (shown.current && useStore.getState().ghost === shown.current) useStore.getState().set({ ghost: null });
    shown.current = null;
  };
  const show = () => {
    if (!fix) return;
    const g: Ghost = { items: [{ ...item, ...fix.patch }], label: fix.description };
    shown.current = g;
    useStore.getState().set({ ghost: g });
  };
  // A fresh suggestion (or leaving the card) drops a stale preview.
  useEffect(() => hide, [fix]);
  if (!fix) {
    return <button className={s.fix} disabled title="No small move or turn clears this">No quick fix</button>;
  }
  return (
    <button
      className={s.fix} title={fix.description}
      onPointerEnter={show} onPointerLeave={hide} onFocus={show} onBlur={hide}
      onClick={() => { hide(); useStore.getState().apply({ t: 'updateItems', patches: A.carryRiders(useStore.getState().project, [{ id: item.id, patch: fix.patch }]) }, 'Fix'); }}
    >
      <Sparkles size={11} aria-hidden />Fix<span className="sr-only">: {fix.description}</span>
    </button>
  );
}

function Single({ item }: { item: Item }) {
  const apply = useStore(st => st.apply);
  const project = useStore(st => st.project);
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [item.id]);
  // Whatever rests on the item keeps resting on it when it grows, rises or is reshaped.
  // Quick repeated clicks on one stepper are one step in the history (the card is this item's alone).
  const lastStep = useRef<{ label: string; at: number } | null>(null);
  const patch = (p: Partial<Item>, label: string, stepper = false) => {
    const now = useStore.getState().project;
    if (!now.items.some(i => i.id === item.id)) return;
    const t = performance.now(), last = lastStep.current;
    const merge = stepper && !!last && last.label === label && t - last.at < 1500;
    lastStep.current = stepper ? { label, at: t } : null;
    apply({ t: 'updateItems', patches: A.carryRiders(now, [{ id: item.id, patch: p }]) }, label, merge);
  };
  const cad = item.provenance.source === 'cad';
  const st = itemStatus(project, item.id);
  const StIcon = STATUS_ICON[st.status];
  // A typed size is the user's own number from then on, whatever it came from.
  const setSize = (k: 'w' | 'd' | 'h', v: number) => patch({ size: { ...item.size, [k]: v }, provenance: { ...item.provenance, source: 'user' } }, 'Resize');
  const ops = item.props.operators ?? 0;

  return (
    <>
      <div className={s.head}>
        <span className={s.chip}>{item.label}</span>
        <Name value={item.name} onCommit={v => patch({ name: v }, 'Rename')} />
        <CloseButton onClick={() => useStore.getState().select([])} />
      </div>
      <div className={s.chips}>
        <span className={s.tag} style={{ ['--c' as string]: STATUS_COLOR[st.status] }}>
          <StIcon size={11} strokeWidth={3} aria-hidden />{STATUS_WORD[st.status]}
        </span>
        {st.status !== 'ok' && <FixButton item={item} />}
        {st.reasons.map(r => (
          <span key={r} className={s.tag} style={{ ['--c' as string]: STATUS_COLOR[REASON_STATUS[r]] }}>{REASON_LABEL[r]}</span>
        ))}
        <span className={s.src} title={item.provenance.note ?? item.provenance.file ?? `Size from ${SOURCE[item.provenance.source].toLowerCase()}`}>{SOURCE[item.provenance.source]}</span>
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
              <button key={c} className={s.sw} style={{ background: c }} aria-label={`Colour ${c}`} aria-pressed={item.color === c} onClick={() => patch({ color: c }, 'Colour')} />
            ))}
            <ColourPick item={item} />
            {item.color && <button className={s.sw + ' ' + s.reset} aria-label="Reset colour" title="Reset colour" onClick={() => patch({ color: undefined }, 'Colour')}><X size={10} /></button>}
          </div>
          <label className={s.line}>
            <span className={s.lab}>Tag</span>
            <Tag value={item.label} onCommit={v => patch({ label: v }, 'Tag')} />
          </label>
          <div className={s.line}>
            <span className={s.lab}>Elevation</span>
            <span className={s.step}>
              <button aria-label="Lower" disabled={item.elevation <= 0} onClick={() => patch({ elevation: Math.max(0, r2(item.elevation - 0.05)) }, 'Lower', true)}><Minus size={12} /></button>
              <b className={s.elev}>{r2(item.elevation).toFixed(2)} m</b>
              <button aria-label="Raise" disabled={item.elevation >= 6} onClick={() => patch({ elevation: Math.min(6, r2(item.elevation + 0.05)) }, 'Raise', true)}><Plus size={12} /></button>
            </span>
          </div>
          {!cad && (
            <div className={s.grid3}>
              <Num label="W" value={item.size.w} min={0.05} onCommit={v => setSize('w', v)} />
              <Num label="D" value={item.size.d} min={0.05} onCommit={v => setSize('d', v)} />
              <Num label="H" value={item.size.h} min={0.05} onCommit={v => setSize('h', v)} />
            </div>
          )}
          {!item.locked && (
            <div className={s.grid3}>
              <Num label="X" value={item.position.x} step={0.1} onCommit={v => patch({ position: { ...item.position, x: v } }, 'Move')} />
              <Num label="Y" value={item.position.y} step={0.1} onCommit={v => patch({ position: { ...item.position, y: v } }, 'Move')} />
              <Num label="Angle" value={item.rotation} step={15} onCommit={v => patch({ rotation: ((v % 360) + 360) % 360 }, 'Rotate')} />
            </div>
          )}
          <div className={s.line}>
            <span className={s.lab}>Operators</span>
            <span className={s.step}>
              <button aria-label="Fewer operators" disabled={ops <= 0} onClick={() => patch({ props: { ...item.props, operators: ops - 1 } }, 'Crew', true)}><Minus size={12} /></button>
              <b>{ops}</b>
              <button aria-label="More operators" onClick={() => patch({ props: { ...item.props, operators: ops + 1 } }, 'Crew', true)}><Plus size={12} /></button>
            </span>
          </div>
        </div>
      )}
      <Work item={item} />
    </>
  );
}

const MAX_CHIPS = 8;

function Multi({ items }: { items: Item[] }) {
  return (
    <>
      <div className={s.head + ' ' + s.multi}>
        <div className={s.head + ' ' + s.labels}>
          {items.slice(0, MAX_CHIPS).map(i => <span key={i.id} className={s.chip}>{i.label}</span>)}
          {items.length > MAX_CHIPS && <span className={s.src}><span aria-hidden>…</span><span className="sr-only">and {items.length - MAX_CHIPS} more</span></span>}
        </div>
        <CloseButton onClick={() => useStore.getState().select([])} />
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
  const story = useStory(st => st.open);
  const insights = useInsights(st => st.open);
  const score = useScoreOpen(st => st.open);
  if (!selection.length || panel !== 'none' || story || insights || score || outside) return null;
  const items = allItems.filter(i => selection.includes(i.id));
  if (!items.length) return null;
  return (
    <aside className={s.card} onPointerDown={e => e.stopPropagation()}>
      {items.length === 1 ? <Single key={items[0].id} item={items[0]} /> : <Multi items={items} />}
    </aside>
  );
}
