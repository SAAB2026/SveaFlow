import { useStore } from '../core/store';
import { stationLoad, bottleneck } from '../analysis/station';
import s from './StationCard.module.css';

const colour = (u: number) => (u < 0.7 ? 'var(--ok)' : u < 0.9 ? '#f59e0b' : 'var(--warn)');
const pct = (u: number) => `${Math.round(u * 100)}%`;

export default function StationCard() {
  const project = useStore(st => st.project);
  const selection = useStore(st => st.selection);
  const showFlow = useStore(st => st.showFlow);
  const apply = useStore(st => st.apply);
  const select = useStore(st => st.select);

  const bn = bottleneck(project);
  const item = selection.length === 1 ? project.items.find(i => i.id === selection[0]) : undefined;
  const load = item ? stationLoad(project, item.id) : null;

  if (!item || !load) {
    if (selection.length || !showFlow || !bn) return null;
    const b = project.items.find(i => i.id === bn.itemId);
    if (!b) return null;
    return <button className={s.pill} onClick={() => select([b.id])}>Bottleneck: {b.label} · {pct(bn.utilisation)}</button>;
  }

  const setOps = (n: number) => apply({ t: 'updateItems', patches: [{ id: item.id, patch: { props: { ...item.props, operators: Math.max(1, n) } } }] });

  return (
    <div className={s.card}>
      <div className={s.head}>
        <span>{item.label} · {item.name}</span>
        {bn?.itemId === item.id && <span className={s.badge}>Bottleneck</span>}
      </div>
      <ul className={s.ops}>
        {load.ops.map((o, i) => <li key={i}><b>{o.op}</b> · {o.minutes} min × {o.batchesPerDay}/day</li>)}
      </ul>
      <div className={s.bar}><div className={s.fill} style={{ width: `${Math.min(100, load.utilisation * 100)}%`, background: colour(load.utilisation) }} /></div>
      <div className={s.util}><span>Utilisation</span><span>{pct(load.utilisation)}</span></div>
      <div className={s.row}>
        <span>Operators</span>
        <span className={s.step}>
          <button aria-label="Fewer operators" disabled={load.operators <= 1} onClick={() => setOps(load.operators - 1)}>−</button>
          <span>{load.operators}</span>
          <button aria-label="More operators" onClick={() => setOps(load.operators + 1)}>+</button>
        </span>
      </div>
      <div className={s.note}>From entered step times</div>
    </div>
  );
}
