import { useState } from 'react';
import { ChevronDown, Pause, Play, X } from 'lucide-react';
import { useStore } from '../core/store';
import { routeFlowsMemo } from '../analysis/route';
import { STATUS_COLOR } from '../analysis/status';
import s from './FlowPanel.module.css';

const lengthClass = (perDay: number) => (perDay < 300 ? 'Short' : perDay < 800 ? 'Medium' : 'Long');
const fmt = (m: number) => (m >= 100 ? m.toFixed(0) : m.toFixed(1));

export default function FlowPanel() {
  const panel = useStore(st => st.panel);
  const project = useStore(st => st.project);
  const animate = useStore(st => st.animateFlow);
  const set = useStore(st => st.set);
  const [openId, setOpenId] = useState<string | null>(null);
  if (panel !== 'flow') return null;

  const routes = routeFlowsMemo(project);
  const items = new Map(project.items.map(i => [i.id, i]));

  return (
    <aside className={s.drawer} aria-label="Flows">
      <div className={s.head}>
        <span>Flows</span>
        <button type="button" className={s.iconBtn} onClick={() => set({ panel: 'none' })} aria-label="Close"><X size={16} /></button>
      </div>
      <div className={s.body}>
        {project.flows.length === 0 && <div className={s.empty}>No flows yet</div>}
        {project.flows.map(flow => {
          const r = routes.find(x => x.flowId === flow.id);
          const open = openId === flow.id;
          let legIdx = -1;
          return (
            <section key={flow.id} className={s.card}>
              <span className={s.bar} style={{ background: flow.color }} />
              <div className={s.row}>
                <span className={s.name}>{flow.name}</span>
                <button type="button" className={s.round} aria-pressed={animate}
                  onClick={() => set({ animateFlow: !animate, showFlow: true })}
                  aria-label={animate ? 'Pause' : 'Play'} title={animate ? 'Pause' : 'Play'}>
                  {animate ? <Pause size={12} /> : <Play size={12} />}
                </button>
                <button type="button" className={s.round} aria-expanded={open} aria-label="Steps" title="Steps"
                  onClick={() => setOpenId(open ? null : flow.id)}>
                  <ChevronDown size={14} style={{ transform: open ? 'rotate(180deg)' : undefined, transition: 'transform 150ms' }} />
                </button>
              </div>
              <div className={s.chips}>
                {(() => {
                  const blocked = !!r && r.blockedCount > 0;
                  const lc = lengthClass(r?.perDay ?? 0);
                  const stat = blocked ? 'blocked' : lc === 'Long' ? 'tight' : 'ok';
                  return (
                    <>
                      <span className={s.tag} style={{ ['--c' as string]: STATUS_COLOR[stat] }}><i className={s.dot} />{blocked ? 'Blocked' : lc}</span>
                      {blocked && <span className={s.tag} style={{ ['--c' as string]: STATUS_COLOR.tight }}>{lc}</span>}
                    </>
                  );
                })()}
              </div>
              {open && <div className={s.sub}>{fmt(r?.total ?? 0)} m per batch · {fmt(r?.perDay ?? 0)} m/day</div>}
              {open && (
                <ol className={s.steps}>
                  {flow.steps.map((st, i) => {
                    const it = items.get(st.itemId);
                    if (it) legIdx++;
                    const leg = it && legIdx > 0 ? r?.legs[legIdx - 1] : undefined;
                    return (
                      <li key={i} className={s.step}>
                        <span className={s.lab}>{it?.label ?? '?'}</span>
                        <span>{st.op}</span>
                        <span className={leg?.blocked ? s.red : s.leg} title={leg?.blocked ? 'No free path' : undefined}>
                          {leg ? (leg.blocked ? 'blocked' : `${fmt(leg.length)} m`) : ''}
                        </span>
                      </li>
                    );
                  })}
                </ol>
              )}
            </section>
          );
        })}
      </div>
    </aside>
  );
}
