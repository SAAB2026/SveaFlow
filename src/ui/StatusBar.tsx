import { useStore } from '../core/store';
import { useAnalysis } from '../analysis/useAnalysis';
import { routeFlowsMemo } from '../analysis/route';

export default function StatusBar() {
  const project = useStore(s => s.project);
  const select = useStore(s => s.select);
  const { conflicts, metrics: m } = useAnalysis();
  const results = routeFlowsMemo(project);
  const perDay = results.reduce((a, r) => a + (r.perDay || 0), 0);
  const flowNum = perDay >= 1000 ? (perDay / 1000).toFixed(1) : String(Math.round(perDay));
  const flowUnit = perDay >= 1000 ? 'km/day' : 'm/day';
  const n = conflicts.length;

  const pickConflict = () => {
    const c = conflicts[0];
    if (!c) return;
    const ids = c.ids;
    if (ids.length) select(ids);
  };

  return (
    <footer className="statusbar panel" aria-label="Layout metrics">
      <span className="chip"><b>{Math.round(m.hallArea)}</b> m² hall</span>
      <span className="chip"><b>{Math.round(m.hallArea ? (m.freeArea / m.hallArea) * 100 : 0)}%</b> free</span>
      <span className={`chip${m.corridorOk ? '' : ' warn'}`}>Corridor <b>{m.corridorMin != null && Number.isFinite(m.corridorMin) ? m.corridorMin.toFixed(2) : '–'} m</b></span>
      <span className="divider" />
      <button className={`chip${n ? (m.errors > 0 ? ' warn' : ' amber') : ''}`} title={n ? 'Select the items in the first conflict' : 'No conflicts'} onClick={pickConflict}><b>{n}</b> {n === 1 ? 'conflict' : 'conflicts'}</button>
      <span className="divider" />
      <span className="chip">Flow <b>{flowNum}</b> {flowUnit}</span>
    </footer>
  );
}
