import { useEffect, useMemo, useState } from 'react';
import { Check, ChevronDown, Focus, Minus, Plus, X } from 'lucide-react';
import { useStore } from '../core/store';
import type { Item } from '../core/types';
import { itemStatus, STATUS_COLOR, type Status } from '../analysis/status';
import { useSimStore, stationStateAt } from '../sim/simStore';
import { isFocusable, jigInfo, toolCartItem, toolCartSpot, useJig, type Duration, type TaktFit } from '../render/jig/jigModel';
import s from './JigFocus.module.css';

const STATUS_WORD: Record<Status, string> = { ok: 'Ready', tight: 'Tight', blocked: 'Blocked' };
const DURATION: Record<Duration, string> = { short: 'Short', medium: 'Medium', long: 'Long' };
const FIT: Record<TaktFit, { word: string; color: string }> = {
  fits: { word: 'Fits takt', color: '#16a34a' }, tight: { word: 'Tight', color: '#f59e0b' }, over: { word: 'Over takt', color: '#e11d48' },
};
const LIVE = { idle: { word: 'Idle', color: '#64748b' }, flowing: { word: 'Working', color: '#16a34a' }, backing: { word: 'Backing up', color: '#f59e0b' }, overflow: { word: 'Backing up', color: '#e11d48' } } as const;
const MAX_CREW = 8;
const r1 = (n: number) => Math.round(n * 10) / 10;

const typing = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
};
const onStage = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !el || el === document.body || el === document.documentElement || el.tagName === 'CANVAS' || !!el.closest?.('[data-jig-focus]');
};

/** The one selected item that can be focused, or undefined. */
function useFocusable(): Item | undefined {
  const selection = useStore(st => st.selection);
  const project = useStore(st => st.project);
  const view = useStore(st => st.view);
  const panel = useStore(st => st.panel);
  if (selection.length !== 1 || panel !== 'none' || (view !== 'plan' && view !== 'orbit')) return undefined;
  const it = project.items.find(i => i.id === selection[0]);
  return it && isFocusable(project, it) ? it : undefined;
}

function enter(id: string, frame = true) {
  useJig.getState().enter(id);
  if (frame) useStore.getState().set({ focus: { kind: 'item', id, t: Date.now() } });
}

function eligibleNow(): Item | undefined {
  const st = useStore.getState();
  if (st.selection.length !== 1 || st.panel !== 'none' || st.modal !== 'none' || (st.view !== 'plan' && st.view !== 'orbit')) return undefined;
  const it = st.project.items.find(i => i.id === st.selection[0]);
  return it && isFocusable(st.project, it) ? it : undefined;
}

function Chip({ color, children, title }: { color: string; children: React.ReactNode; title?: string }) {
  return <span className={s.tag} style={{ ['--c' as string]: color }} title={title}>{children}</span>;
}

function Panel({ item }: { item: Item }) {
  const project = useStore(st => st.project);
  const apply = useStore(st => st.apply);
  const simOn = useSimStore(st => st.on);
  const t = useSimStore(st => st.t);
  const result = useSimStore(st => st.result);
  const [open, setOpen] = useState(false);
  const info = useMemo(() => jigInfo(project, item), [project, item]);
  const status = useMemo(() => itemStatus(project, item.id).status, [project, item.id]);
  const live = simOn && result ? stationStateAt(t, result).get(item.id) : undefined;

  const setCrew = (n: number) => apply({ t: 'updateItems', patches: [{ id: item.id, patch: { props: { ...item.props, operators: n } } }] }, 'Crew');
  const addCart = () => {
    const spot = toolCartSpot(project, item, info.spots.map(x => x.pos));
    const cart = spot && toolCartItem(project, spot.position, spot.rotation);
    if (!cart) { useStore.getState().set({ toast: 'No free spot within reach' }); return; }
    apply({ t: 'addItems', items: [cart] }, 'Add tool cart');
  };

  const toolsNear = info.tools.length > 0, partsNear = info.parts.length > 0;
  const fit = info.fit ? FIT[info.fit] : null;

  return (
    <aside className={s.panel} data-jig-focus onPointerDown={e => e.stopPropagation()} aria-label="Jig focus">
      <div className={s.head}>
        <span className={s.label}>{item.label}</span>
        <span className={s.name} title={item.name}>{item.name}</span>
        <button className={s.close} onClick={() => useJig.getState().exit()} aria-label="Exit focus" title="Exit focus (Esc)"><X size={14} /></button>
      </div>
      <div className={s.chips}>
        <Chip color={STATUS_COLOR[status]}>{STATUS_WORD[status]}</Chip>
        {fit && <Chip color={fit.color}>{fit.word}</Chip>}
        {live && <Chip color={LIVE[live.pressure].color}><i className={s.dot} aria-hidden />{LIVE[live.pressure].word}</Chip>}
      </div>

      <div className={s.section}>Work</div>
      {info.ops.length ? (
        <ul className={s.ops}>
          {info.ops.map((o, i) => (
            <li key={i} className={s.op}>
              <i className={s.swatch} style={{ background: o.color }} aria-hidden />
              <span className={s.opName} title={o.flowName}>{o.op}</span>
              {open && <span className={s.num}>{r1(o.minutes)} min</span>}
              <span className={`${s.dur} ${s[o.duration]}`}>{DURATION[o.duration]}</span>
            </li>
          ))}
        </ul>
      ) : <div className={s.empty}>No flow</div>}

      <div className={s.row}>
        <span className={s.section}>Crew</span>
        <span className={s.step}>
          <button aria-label="Fewer operators" disabled={info.crew <= 1} onClick={() => setCrew(info.crew - 1)}><Minus size={12} /></button>
          <b aria-live="polite">{info.crew}</b>
          <button aria-label="More operators" disabled={info.crew >= MAX_CREW} onClick={() => setCrew(info.crew + 1)}><Plus size={12} /></button>
        </span>
      </div>

      <div className={s.row}>
        <span className={s.section}>Reach</span>
        <span className={s.reach}>
          <Chip color={toolsNear ? '#16a34a' : '#f59e0b'}>{toolsNear ? <Check size={11} strokeWidth={3} aria-hidden /> : <X size={11} strokeWidth={3} aria-hidden />}Tools</Chip>
          <Chip color={partsNear ? '#16a34a' : '#f59e0b'}>{partsNear ? <Check size={11} strokeWidth={3} aria-hidden /> : <X size={11} strokeWidth={3} aria-hidden />}Parts</Chip>
        </span>
      </div>
      {!toolsNear && <button className={s.add} onClick={addCart}><Plus size={13} />Add tool cart</button>}

      <button className={s.more} aria-expanded={open} onClick={() => setOpen(o => !o)}>
        Details <ChevronDown size={14} className={open ? s.flip : ''} />
      </button>
      {open && (
        <div className={s.details}>
          {info.ops.length > 0 && <div className={s.line}><span>Per batch</span><span>{r1(info.perBatch)} min</span></div>}
          {info.ops.length > 0 && info.crew > 1 && <div className={s.line}><span>Shared by {info.crew}</span><span>{r1(info.perBatchCrew)} min</span></div>}
          {info.takt > 0 && <div className={s.line}><span>Takt</span><span>{r1(info.takt)} min</span></div>}
          {info.nearestTool !== null && <div className={s.line}><span>Nearest tools</span><span>{info.nearestTool.toFixed(2)} m</span></div>}
          {info.nearestParts !== null && <div className={s.line}><span>Nearest parts</span><span>{info.nearestParts.toFixed(2)} m</span></div>}
          {live && <div className={s.line}><span>Queue</span><span>{live.queue}</span></div>}
        </div>
      )}
    </aside>
  );
}

export default function JigFocus() {
  const item = useFocusable();
  const focusId = useJig(st => st.id);

  // Leave focus when the selection moves on, the item goes, or the view changes.
  useEffect(() => {
    if (focusId && item?.id !== focusId) useJig.getState().exit();
  }, [focusId, item?.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (typing(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      const jig = useJig.getState();
      if (e.key === 'Escape' && jig.id && useStore.getState().modal === 'none' && onStage(e.target)) {
        e.preventDefault(); e.stopImmediatePropagation(); jig.exit();
        return;
      }
      if (e.key === 'F2') {
        const it = eligibleNow();
        if (!it) return;
        e.preventDefault();
        if (jig.id === it.id) jig.exit(); else enter(it.id);
      }
    };
    // Double-clicking the item frames it (store focus); when that item is focusable, focus mode follows.
    const onDbl = (e: MouseEvent) => {
      if ((e.target as HTMLElement | null)?.tagName !== 'CANVAS') return;
      setTimeout(() => {
        const f = useStore.getState().focus;
        const it = eligibleNow();
        if (!it || !f || f.kind !== 'item' || f.id !== it.id || Date.now() - f.t > 800) return;
        enter(it.id, false);
      }, 0);
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('dblclick', onDbl);
    return () => { window.removeEventListener('keydown', onKey, true); window.removeEventListener('dblclick', onDbl); };
  }, []);

  if (!item) return null;
  if (focusId === item.id) return <Panel item={item} />;
  return (
    <button className={s.chip} data-jig-focus onPointerDown={e => e.stopPropagation()} onClick={() => enter(item.id)} title="Or double-click the station">
      <Focus size={14} aria-hidden />Focus<kbd className={s.kbd}>F2</kbd>
    </button>
  );
}
