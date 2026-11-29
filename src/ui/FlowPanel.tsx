import { useEffect, useRef } from 'react';
import { Pause, Play } from 'lucide-react';
import { useStore } from '../core/store';
import SiteRoutes from './flow/SiteRoutes';
import Processes from './flow/Processes';
import s from './FlowPanel.module.css';
import CloseButton, { useEscClose } from './CloseButton';
import { flowReturn } from './OverflowMenu';

/** Flows for the current level: vehicle and people routes on the site, process flows inside a building. */
export default function FlowPanel() {
  const panel = useStore(st => st.panel);
  const view = useStore(st => st.view);
  const animate = useStore(st => st.animateFlow);
  const set = useStore(st => st.set);
  const buildingId = useStore(st => st.project.activeBuildingId);
  useEscClose(panel === 'flow', () => set({ panel: 'none' }));
  // Flows the panel switched on go off again when it closes.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (panel === 'flow') { wasOpen.current = true; return; }
    if (!wasOpen.current) return;
    wasOpen.current = false;
    if (flowReturn.off && useStore.getState().showFlow) set({ showFlow: false, animateFlow: false });
    flowReturn.off = false;
  }, [panel, set]);
  if (panel !== 'flow') return null;
  const site = view === 'site' || view === 'world';

  return (
    <aside className={s.drawer} aria-label={site ? 'Routes' : 'Processes'}>
      <div className={s.head}>
        <span>{site ? '' : 'Processes'}</span>
        <span className={s.headActions}>
          <button type="button" className={s.round} aria-pressed={animate}
            onClick={() => set({ animateFlow: !animate, showFlow: true })}
            aria-label={animate ? 'Pause' : 'Play'} title={animate ? 'Pause' : 'Play'}>
            {animate ? <Pause size={12} /> : <Play size={12} />}
          </button>
          <CloseButton onClick={() => set({ panel: 'none' })} />
        </span>
      </div>
      <div className={s.body}>
        {site ? <SiteRoutes key="site" /> : <Processes key={buildingId} />}
      </div>
    </aside>
  );
}
