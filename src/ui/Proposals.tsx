import { useEffect, useMemo, useState } from 'react';
import { X, Save, GitCompare, RotateCcw, Trash2, ArrowUp, ArrowDown, Minus } from 'lucide-react';
import { useStore, uid } from '../core/store';
import type { Op } from '../core/store';
import type { Project, Proposal } from '../core/types';
import { diffDocs } from '../analysis/diff';
import { layoutMetrics } from '../analysis/metrics';
import { routeFlowsMemo } from '../analysis/route';
import MiniPlan from './MiniPlan';
import s from './Proposals.module.css';

interface M { free: number; conflicts: number; corridor: number | null; flow: number }

function metricsOf(p: Project): M {
  const m = layoutMetrics(p) as { freeArea: number; conflicts: number; corridorMin: number };
  let flow = 0;
  try { flow = (routeFlowsMemo(p) as { perDay: number }[]).reduce((a, r) => a + (r.perDay || 0), 0); } catch { /* routing unavailable */ }
  const c = m.corridorMin;
  return { free: m.freeArea, conflicts: m.conflicts, corridor: Number.isFinite(c) ? c : null, flow };
}

const f0 = (n: number) => Math.round(n).toLocaleString('en');
const fc = (c: number | null) => (c == null ? '–' : `${c.toFixed(1)} m`);
const ago = (t: number) => {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h ago` : new Date(t).toLocaleDateString('en');
};

function Delta({ label, a, b, fmt, higherBetter }: { label: string; a: number | null; b: number | null; fmt: (n: number) => string; higherBetter: boolean }) {
  if (a == null || b == null) return null;
  const d = b - a;
  const same = Math.abs(d) < 0.005;
  const cls = same ? s.same : (d > 0) === higherBetter ? s.better : s.worse;
  const Icon = same ? Minus : d > 0 ? ArrowUp : ArrowDown;
  return (
    <>
      <span>{label}</span>
      <span className={`${cls} ${s.delta}`}>
        <Icon size={12} aria-hidden /> {same ? 'same' : `${d > 0 ? '+' : '-'}${fmt(Math.abs(d))}`}
      </span>
    </>
  );
}

export default function Proposals() {
  const panel = useStore(st => st.panel);
  const project = useStore(st => st.project);
  const apply = useStore(st => st.apply);
  const set = useStore(st => st.set);
  const [name, setName] = useState('');
  const [cmp, setCmp] = useState<string | null>(null);

  const open = panel === 'proposals';
  const list = useMemo(() => [...project.proposals].sort((a, b) => b.createdAt - a.createdAt), [project.proposals]);
  const defName = `Version ${project.proposals.length + 1}`;

  const mets = useMemo(() => {
    if (!open) return new Map<string, M>();
    return new Map(list.map(pr => [pr.id, metricsOf({ ...project, ...pr.snapshot })]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, list]);
  const curMet = useMemo(() => (open && cmp ? metricsOf(project) : null), [open, cmp, project]);

  const clearCompare = () => { setCmp(null); set({ ghost: null }); };
  useEffect(() => { if (!open && cmp) clearCompare(); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (cmp && !project.proposals.some(p => p.id === cmp)) clearCompare(); }, [project.proposals, cmp]); // eslint-disable-line react-hooks/exhaustive-deps

  const compareDiff = useMemo(() => {
    const pr = cmp ? project.proposals.find(p => p.id === cmp) : null;
    return pr ? { pr, d: diffDocs(project, pr.snapshot) } : null;
  }, [cmp, project]);

  useEffect(() => {
    if (!compareDiff) return;
    const { pr, d } = compareDiff;
    const ids = new Set([...d.moved.map(m => m.id), ...d.resized.map(r => r.id), ...d.added.map(i => i.id)]);
    const items = pr.snapshot.items.filter(i => ids.has(i.id));
    set({ ghost: items.length ? { items, label: pr.name } : null });
  }, [compareDiff]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open) return null;

  const save = () => {
    const snap = structuredClone({ hall: project.hall, zones: project.zones, items: project.items, flows: project.flows });
    const pr: Proposal = { id: uid('prop'), name: name.trim() || defName, createdAt: Date.now(), author: 'user', snapshot: snap };
    apply({ t: 'setProposals', proposals: [...project.proposals, pr] });
    setName('');
  };
  const restore = (pr: Proposal) => {
    const snap = structuredClone(pr.snapshot);
    const ops: Op[] = [
      { t: 'setHall', hall: snap.hall },
      { t: 'setZones', zones: snap.zones },
      { t: 'setFlows', flows: snap.flows },
      { t: 'removeItems', ids: project.items.map(i => i.id) },
      { t: 'addItems', items: snap.items },
    ];
    apply(ops, `Restore ${pr.name}`);
    clearCompare();
  };
  const remove = (pr: Proposal) => {
    if (cmp === pr.id) clearCompare();
    apply({ t: 'setProposals', proposals: project.proposals.filter(p => p.id !== pr.id) });
  };

  return (
    <aside className={s.drawer} aria-label="Versions">
      <div className={s.head}>
        <span>Versions</span>
        <button className={s.iconBtn} onClick={() => set({ panel: 'none' })} aria-label="Close versions"><X size={16} /></button>
      </div>
      <form className={s.save} onSubmit={e => { e.preventDefault(); save(); }}>
        <input className={s.input} value={name} onChange={e => setName(e.target.value)} placeholder={defName} aria-label="Version name" />
        <button type="submit" className={`${s.btn} ${s.primary}`}><Save size={14} /> Save</button>
      </form>
      <div className={s.list}>
        {list.length === 0 && <div className={s.empty}>Save the current layout to compare it with later changes.</div>}
        {list.map(pr => {
          const m = mets.get(pr.id);
          const active = cmp === pr.id;
          const d = active && compareDiff ? compareDiff.d : null;
          const none = d && !d.moved.length && !d.added.length && !d.removed.length && !d.resized.length;
          return (
            <div key={pr.id} className={`${s.card} ${active ? s.active : ''}`}>
              <MiniPlan doc={pr.snapshot} title={pr.name} />
              <div className={s.cardHead}><span className={s.name}>{pr.name}</span><span className={s.time}>{ago(pr.createdAt)}</span></div>
              {m && (
                <div className={s.metrics}>
                  <span className={s.metric}><b>{f0(m.free)}</b>free m²</span>
                  <span className={s.metric}><b>{m.conflicts}</b>conflicts</span>
                  <span className={s.metric}><b>{fc(m.corridor)}</b>corridor</span>
                  <span className={s.metric}><b>{f0(m.flow)}</b>m/day</span>
                </div>
              )}
              <div className={s.actions}>
                <button className={s.btn} onClick={() => (active ? clearCompare() : setCmp(pr.id))} aria-pressed={active}><GitCompare size={14} /> {active ? 'Hide' : 'Compare'}</button>
                <button className={s.btn} onClick={() => restore(pr)}><RotateCcw size={14} /> Restore</button>
                <span className={s.spacer} />
                <button className={`${s.btn} ${s.danger}`} onClick={() => remove(pr)} aria-label={`Delete ${pr.name}`}><Trash2 size={14} /></button>
              </div>
              {d && m && curMet && (
                <div className={s.diff}>
                  <div className={s.split}>
                    <div>
                      <MiniPlan doc={project} highlight={new Set([...d.moved.map(x => x.id), ...d.resized.map(x => x.id), ...d.removed.map(i => i.id)])} height={72} title="Current" />
                      <div className={s.splitCap}>Current</div>
                    </div>
                    <div>
                      <MiniPlan doc={pr.snapshot} highlight={new Set([...d.moved.map(x => x.id), ...d.resized.map(x => x.id), ...d.added.map(i => i.id)])} height={72} title={pr.name} />
                      <div className={s.splitCap}>{pr.name}</div>
                    </div>
                  </div>
                  <div className={s.deltas}>
                    <Delta label="Free area" a={curMet.free} b={m.free} fmt={n => `${n.toFixed(1)} m²`} higherBetter />
                    <Delta label="Conflicts" a={curMet.conflicts} b={m.conflicts} fmt={n => String(Math.round(n))} higherBetter={false} />
                    <Delta label="Flow distance" a={curMet.flow} b={m.flow} fmt={n => `${f0(n)} m/day`} higherBetter={false} />
                    <Delta label="Corridor" a={curMet.corridor} b={m.corridor} fmt={n => `${n.toFixed(2)} m`} higherBetter />
                  </div>
                  <ul className={s.changes}>
                    {d.moved.map(x => <li key={`m${x.id}`}><span className={s.tag}>Moved</span>{x.label} {x.dist.toFixed(2)} m{Math.abs(x.drot) > 0.01 ? `, ${x.drot > 0 ? '+' : ''}${Math.round(x.drot)}°` : ''}</li>)}
                    {d.added.map(i => <li key={`a${i.id}`}><span className={s.tag}>Added</span>{i.label} {i.name}</li>)}
                    {d.removed.map(i => <li key={`r${i.id}`}><span className={s.tag}>Removed</span>{i.label} {i.name}</li>)}
                    {d.resized.map(x => <li key={`z${x.id}`}><span className={s.tag}>Resized</span>{x.label}</li>)}
                    {none && <li className={s.same}>Same equipment layout</li>}
                  </ul>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </aside>
  );
}
