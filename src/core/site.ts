import type { Building, BuildingDoc, Project, Vec2 } from './types';
import { rect } from './geometry';

// Helpers for the site level. The active building's live content is the project's top-level
// hall/zones/items/flows/underlay, so every building-level tool keeps working on one DocCore.

export function activeDoc(p: Project): BuildingDoc {
  return { hall: p.hall, zones: p.zones, items: p.items, flows: p.flows, underlay: p.underlay };
}

/** All buildings with the active one's doc replaced by the live top-level content. */
export function resolvedBuildings(p: Project): Building[] {
  return p.buildings.map(b => (b.id === p.activeBuildingId ? { ...b, doc: activeDoc(p) } : b));
}

export function activeBuilding(p: Project): Building | undefined {
  return p.buildings.find(b => b.id === p.activeBuildingId);
}

/** Write the live content back into the buildings list (call before switching or saving the site). */
export function commitActive(p: Project): Project {
  return { ...p, buildings: resolvedBuildings(p) };
}

/** Make another building active: its doc becomes the top-level working copy. */
export function enterBuilding(p: Project, id: string): Project {
  if (id === p.activeBuildingId) return p;
  const committed = commitActive(p);
  const target = committed.buildings.find(b => b.id === id);
  if (!target) return p;
  const { hall, zones, items, flows, underlay } = target.doc;
  return { ...committed, hall, zones, items, flows, underlay, activeBuildingId: id };
}

const rot = (v: Vec2, deg: number): Vec2 => {
  const t = (deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
  // CCW as seen from above with y pointing south (same convention as item rotation).
  return { x: v.x * c + v.y * s, y: -v.x * s + v.y * c };
};

/** Building-local plan point to site coordinates. */
export function toSite(b: Pick<Building, 'origin' | 'rotation'>, local: Vec2): Vec2 {
  const r = rot(local, b.rotation);
  return { x: b.origin.x + r.x, y: b.origin.y + r.y };
}

/** Site point to building-local plan coordinates. */
export function fromSite(b: Pick<Building, 'origin' | 'rotation'>, site: Vec2): Vec2 {
  return rot({ x: site.x - b.origin.x, y: site.y - b.origin.y }, -b.rotation);
}

/** Building outline on the site (4 corners). */
export function buildingFootprint(b: Building): Vec2[] {
  return rect(0, 0, b.doc.hall.width, b.doc.hall.depth).map(v => toSite(b, v));
}

type BareProject = Omit<Project, 'site' | 'buildings' | 'activeBuildingId'> & Partial<Pick<Project, 'site' | 'buildings' | 'activeBuildingId'>>;

/** Wrap a single-hall project into a one-building site (blank halls, imported drawings, old files). */
export function asSiteProject(p: BareProject, buildingName = p.name): Project {
  if (p.site && p.buildings?.length && p.activeBuildingId) return p as Project;
  const id = 'b_main';
  const margin = 12;
  const building: Building = {
    id, name: buildingName, kind: 'workshop', origin: { x: margin, y: margin }, rotation: 0, color: '#0b5fff',
    doc: { hall: p.hall, zones: p.zones, items: p.items, flows: p.flows, underlay: p.underlay },
  };
  return {
    ...p,
    site: { width: p.hall.width + margin * 2, depth: p.hall.depth + margin * 2, elements: [], flows: [] },
    buildings: [building],
    activeBuildingId: id,
  };
}
