import { useMemo } from 'react';
import type { Project } from '../../core/types';
import { useStore } from '../../core/store';
import { resolvedBuildings } from '../../core/site';
import { routeSiteMemo, type SiteRoute } from '../../analysis/siteRoute';
import Ground from './Ground';
import Props from './Props';
import Buildings from './Buildings';
import SiteFlows from './SiteFlows';
import { siteLayout } from './util';
import OutdoorLayer from './outdoor/OutdoorLayer';

// The compound: ground surfaces, landscaping and props, building shells, and site flows.
// Lights, background, haze and camera belong to the scene; this only adds geometry (in site coordinates).

const routeKey = (rs: SiteRoute[]) =>
  rs.map(r => `${r.flowId}:${r.mover}:${r.color}:${r.blocked ? 1 : 0}:${r.status}:${Math.round(r.perDay)}:${r.path.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(';')}`).join('|');

/** The two differ only in where buildings stand: same site, hall and building contents. */
const placementOnly = (a: Project, b: Project) =>
  a.site === b.site && a.hall === b.hall && a.activeBuildingId === b.activeBuildingId && a.buildings.length === b.buildings.length
  && a.buildings.every((x, i) => x.id === b.buildings[i].id && x.doc === b.buildings[i].doc);

export default function SiteScene() {
  const project = useStore(s => s.project);
  const gestureBase = useStore(s => s.gestureBase);
  const dark = useStore(s => s.theme === 'dark');
  // While buildings are being carried (a move, its glide back, a version morph), routes and landscaping stay as they
  // were when the gesture began and catch up once it ends; the buildings themselves follow the pointer.
  const settled = gestureBase && placementOnly(gestureBase, project) ? gestureBase : project;

  const fresh = routeSiteMemo(settled);
  const key = routeKey(fresh);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const routes = useMemo(() => fresh, [key]);

  const { site, buildings: rawBuildings, hall, activeBuildingId } = settled;
  const layout = useMemo(
    () => siteLayout(settled, routes.map(r => ({ pts: r.path, r: r.mover === 'person' ? 1.2 : 2.6 }))),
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
      <OutdoorLayer />
    </group>
  );
}
