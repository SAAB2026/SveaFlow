import type { CSSProperties } from 'react';
import { AlertTriangle, Pause, Play, X } from 'lucide-react';
import { useStore } from '../core/store';
import { routeFlowsMemo } from '../analysis/route';

const fmt = (m: number) => (m >= 100 ? m.toFixed(0) : m.toFixed(1));

const S: Record<string, CSSProperties> = {
  panel: {
    position: 'absolute', top: 64, right: 12, width: 300, maxHeight: 'calc(100% - 64px - 48px)',
    display: 'flex', flexDirection: 'column', background: 'var(--panel)', border: '1px solid var(--line)',
    borderRadius: 14, boxShadow: '0 8px 30px rgba(15,23,42,.12)', backdropFilter: 'blur(14px)',
    WebkitBackdropFilter: 'blur(14px)', fontSize: 13, color: 'var(--ink)', overflow: 'hidden', zIndex: 20,
  },
  head: { display: 'flex', alignItems: 'center', gap: 6, padding: '10px 10px 10px 14px', borderBottom: '1px solid var(--line)' },
  title: { fontWeight: 600, flex: 1 },
  btn: {
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 4, height: 28, minWidth: 28,
    padding: '0 8px', border: '1px solid var(--line)', borderRadius: 8, background: 'transparent',
    color: 'inherit', font: 'inherit', cursor: 'pointer',
  },
  body: { overflowY: 'auto', padding: '4px 0' },
  flow: { padding: '10px 14px', borderBottom: '1px solid var(--line)' },
  name: { display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 },
  dot: { width: 10, height: 10, borderRadius: 999, flex: 'none' },
  stats: { display: 'flex', gap: 14, margin: '6px 0 8px', color: 'var(--muted)' },
  num: { color: 'var(--ink)', fontWeight: 600, fontVariantNumeric: 'tabular-nums' },
  warn: { display: 'flex', alignItems: 'center', gap: 4, color: 'var(--warn, #e11d48)', fontWeight: 600 },
  steps: { listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 3 },
  step: { display: 'grid', gridTemplateColumns: '18px 38px 1fr auto', alignItems: 'center', gap: 6 },
  idx: { color: 'var(--muted)', fontVariantNumeric: 'tabular-nums', textAlign: 'right' },
  label: { fontWeight: 600 },
  leg: { color: 'var(--muted)', fontVariantNumeric: 'tabular-nums' },
  empty: { padding: 14, color: 'var(--muted)' },
};

export default function FlowPanel() {
  const panel = useStore(s => s.panel);
  const project = useStore(s => s.project);
  const animate = useStore(s => s.animateFlow);
  const set = useStore(s => s.set);
  if (panel !== 'flow') return null;

  const routes = routeFlowsMemo(project);
  const items = new Map(project.items.map(i => [i.id, i]));

  return (
    <aside style={S.panel} aria-label="Material flow">
      <div style={S.head}>
        <span style={S.title}>Flows</span>
        <button
          type="button" style={S.btn} aria-pressed={animate}
          onClick={() => set({ animateFlow: !animate, showFlow: true })}
          title={animate ? 'Pause parts' : 'Play parts'} aria-label={animate ? 'Pause' : 'Play'}
        >
          {animate ? <Pause size={14} /> : <Play size={14} />}
        </button>
        <button type="button" style={S.btn} onClick={() => set({ panel: 'none' })} aria-label="Close" title="Close">
          <X size={14} />
        </button>
      </div>
      <div style={S.body}>
        {project.flows.length === 0 && <div style={S.empty}>No flows</div>}
        {project.flows.map(flow => {
          const r = routes.find(x => x.flowId === flow.id);
          let legIdx = -1;
          return (
            <section key={flow.id} style={S.flow}>
              <div style={S.name}>
                <span style={{ ...S.dot, background: flow.color }} />
                <span>{flow.name}</span>
              </div>
              <div style={S.stats}>
                <span>Batch <span style={S.num}>{fmt(r?.total ?? 0)} m</span></span>
                <span>Day <span style={S.num}>{fmt(r?.perDay ?? 0)} m</span></span>
                {r && r.blockedCount > 0 && (
                  <span style={S.warn}><AlertTriangle size={13} />{r.blockedCount} blocked</span>
                )}
              </div>
              <ol style={S.steps}>
                {flow.steps.map((st, i) => {
                  const it = items.get(st.itemId);
                  if (it) legIdx++;
                  const leg = it && legIdx > 0 ? r?.legs[legIdx - 1] : undefined;
                  return (
                    <li key={i} style={S.step}>
                      <span style={S.idx}>{i + 1}</span>
                      <span style={S.label}>{it?.label ?? '?'}</span>
                      <span>{st.op}</span>
                      <span style={leg?.blocked ? S.warn : S.leg} title={leg?.blocked ? 'No free path' : undefined}>
                        {leg ? fmt(leg.length) : ''}
                      </span>
                    </li>
                  );
                })}
              </ol>
            </section>
          );
        })}
      </div>
    </aside>
  );
}
