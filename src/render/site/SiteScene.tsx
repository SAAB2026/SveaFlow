import { useMemo } from 'react';
import { useStore } from '../../core/store';
import { resolvedBuildings } from '../../core/site';
import { routeSiteMemo, type SiteRoute } from '../../analysis/siteRoute';
import Ground from './Ground';
import Props from './Props';
import Buildings from './Buildings';
import SiteFlows from './SiteFlows';
import { siteLayout } from './util';

// The compound: ground surfaces, landscaping and props, building shells, and site flows.
// Lights, background, haze and camera belong to the scene; this only adds geometry (in site coordinates).

const routeKey = (rs: SiteRoute[]) =>
  rs.map(r => `${r.flowId}:${r.mover}:${r.color}:${r.blocked ? 1 : 0}:${r.status}:${Math.round(r.perDay)}:${r.path.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(';')}`).join('|');

export default function SiteScene() {
  const project = useStore(s => s.project);
  const dark = useStore(s => s.theme === 'dark');

  const fresh = routeSiteMemo(project);
  const key = routeKey(fresh);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const routes = useMemo(() => fresh, [key]);

  const { site, buildings: rawBuildings, hall, activeBuildingId } = project;
  const layout = useMemo(
    () => siteLayout(project, routes.map(r => ({ pts: r.path, r: r.mover === 'person' ? 1.2 : 2.6 }))),
    // Only what the ground and landscaping depend on: the site, building placement and the live hall size.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [site, rawBuildings, hall, activeBuildingId, routes],
  );
  const buildings = useMemo(() => resolvedBuildings(project), [project]);

  return (
    <group>
      <Ground layout={layout} dark={dark} />
      <Props layout={layout} dark={dark} />
      <Buildings buildings={buildings} activeId={activeBuildingId} dark={dark} />
      <SiteFlows routes={routes} />
    </group>
  );
}
