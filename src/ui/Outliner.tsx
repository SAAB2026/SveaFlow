import { useEffect, useMemo, useRef, type KeyboardEvent } from 'react';
import { Lock, LockOpen, Trash2 } from 'lucide-react';
import { useStore } from '../core/store';
import { useAnalysis } from '../analysis/useAnalysis';
import type { Id } from '../core/types';
import s from './Catalog.module.css';

const byLabel = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Everything placed in the hall, sorted by label. Click selects; arrow keys walk the list. */
export default function Outliner() {
  const items = useStore(st => st.project.items);
  const selection = useStore(st => st.selection);
  const select = useStore(st => st.select);
  const apply = useStore(st => st.apply);
  const { conflicts } = useAnalysis();
  const list = useRef<HTMLDivElement>(null);

  const sorted = useMemo(() => [...items].sort((a, b) => byLabel.compare(a.label, b.label) || byLabel.compare(a.name, b.name)), [items]);
  const severity = useMemo(() => {
    const m = new Map<Id, 'error' | 'warn'>();
    for (const c of conflicts) for (const id of c.ids) if (c.severity === 'error' || !m.has(id)) m.set(id, c.severity);
    return m;
  }, [conflicts]);
  const sel = useMemo(() => new Set(selection), [selection]);

  // Follow selections made in the hall.
  const lead = selection[selection.length - 1];
  useEffect(() => {
    if (!lead) return;
    list.current?.querySelector<HTMLElement>(`[data-item="${CSS.escape(lead)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [lead]);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    e.stopPropagation(); // arrows here walk the list instead of nudging the selection
    if (!sorted.length) return;
    const at = lead ? sorted.findIndex(i => i.id === lead) : -1;
    const next = at < 0 ? (e.key === 'ArrowDown' ? 0 : sorted.length - 1) : Math.max(0, Math.min(sorted.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)));
    select([sorted[next].id]);
  };

  const toggleLock = (id: Id, locked: boolean) =>
    apply({ t: 'updateItems', patches: [{ id, patch: { locked: !locked } }] }, locked ? 'Unlock' : 'Lock');

  const remove = (id: Id) => {
    const p = useStore.getState().project;
    const flows = p.flows.map(f => ({ ...f, steps: f.steps.filter(st => st.itemId !== id) }));
    const changed = flows.some((f, k) => f.steps.length !== p.flows[k].steps.length);
    apply(changed ? [{ t: 'removeItems', ids: [id] }, { t: 'setFlows', flows }] : { t: 'removeItems', ids: [id] }, 'Delete');
    const st = useStore.getState();
    st.select(st.selection.filter(x => x !== id));
  };

  if (!sorted.length) return <div className={s.scroll} />;

  return (
    <div
      ref={list}
      className={`${s.scroll} ${s.outliner}`}
      role="listbox"
      aria-label="Items in hall"
      aria-multiselectable="true"
      aria-activedescendant={lead ? `ol-${lead}` : undefined}
      tabIndex={0}
      onKeyDown={onKey}
    >
      {sorted.map(i => {
        const on = sel.has(i.id);
        const sev = severity.get(i.id);
        return (
          <div
            key={i.id}
            id={`ol-${i.id}`}
            data-item={i.id}
            role="option"
            aria-selected={on}
            className={`${s.oRow} ${on ? s.oRowOn : ''}`}
            onClick={e => select([i.id], e.shiftKey || e.ctrlKey || e.metaKey)}
            onMouseEnter={() => useStore.getState().set({ hover: i.id })}
            onMouseLeave={() => { if (useStore.getState().hover === i.id) useStore.getState().set({ hover: null }); }}
          >
            <span className={s.chip}>{i.label}</span>
            <span className={s.oName}>{i.name}</span>
            <span className={s.acts}>
              <button
                tabIndex={-1}
                className={`${s.act} ${i.locked ? s.actPinned : ''}`}
                onClick={e => { e.stopPropagation(); toggleLock(i.id, !!i.locked); }}
                aria-label={i.locked ? `Unlock ${i.label}` : `Lock ${i.label}`}
                title={i.locked ? 'Unlock' : 'Lock'}
              >
                {i.locked ? <Lock size={13} /> : <LockOpen size={13} />}
              </button>
              <button
                tabIndex={-1}
                className={`${s.act} ${s.actDel}`}
                onClick={e => { e.stopPropagation(); remove(i.id); }}
                aria-label={`Delete ${i.label}`}
                title="Delete"
                disabled={i.locked}
              >
                <Trash2 size={13} />
              </button>
            </span>
            {sev && <span className={`${s.dot} ${sev === 'error' ? s.dotErr : s.dotWarn}`} title={sev === 'error' ? 'Conflict' : 'Warning'} />}
          </div>
        );
      })}
    </div>
  );
}
