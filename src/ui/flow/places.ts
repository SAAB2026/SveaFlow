import type { Building, Mover, Opening, Project, SiteElementKind, SiteStop } from '../../core/types';
import { resolvedBuildings } from '../../core/site';
import { ROUTE_RADIUS } from '../../analysis/siteRoute';

/** A place a site route can stop at: a building door or gate on the outer wall, or a site gate, dock, parking or yard. */
export interface Place { key: string; label: string; group: string; kind: 'door' | 'gate' | 'dock' | 'parking' | 'yard' | 'air'; stop: SiteStop }

const AIR: SiteElementKind[] = ['apron', 'runway', 'taxiway', 'compass', 'pen'];
const GROUND: SiteElementKind[] = ['gate', 'dock', 'parking', 'yard', 'apron'];
const KIND_NAME: Partial<Record<SiteElementKind, string>> = {
  gate: 'Gate', dock: 'Dock', parking: 'Parking', yard: 'Yard', apron: 'Apron', runway: 'Runway', taxiway: 'Taxiway', compass: 'Compass base', pen: 'Engine run pen',
};
const ELEMENT_KIND: Partial<Record<SiteElementKind, Place['kind']>> = { gate: 'gate', dock: 'dock', parking: 'parking', yard: 'yard' };

function onOuterWall(b: Building, o: Opening): boolean {
  const { width: W, depth: D } = b.doc.hall;
  const mx = (o.a.x + o.b.x) / 2, my = (o.a.y + o.b.y) / 2, tol = 0.3;
  return Math.abs(mx) < tol || Math.abs(mx - W) < tol || Math.abs(my) < tol || Math.abs(my - D) < tol;
}

export const stopKey = (s: SiteStop) =>
  s.buildingId ? `b/${s.buildingId}/${s.openingId ?? ''}` : s.elementId ? `e/${s.elementId}` : s.point ? `p/${s.point.x},${s.point.y}` : 'none';

/** Every place on the site, plus whether the given mover can use it. */
export function allPlaces(p: Project, mover: Mover): (Place & { usable: boolean })[] {
  const out: (Place & { usable: boolean })[] = [];
  const r = ROUTE_RADIUS[mover];
  for (const b of resolvedBuildings(p)) {
    for (const o of b.doc.hall.openings) {
      if (!onOuterWall(b, o)) continue;
      const width = Math.hypot(o.b.x - o.a.x, o.b.y - o.a.y);
      // Trucks stop at gates and docks; aircraft need a hangar gate wider than their tow radius;
      // other vehicles use gates or doors wide enough for their body; people use any door.
      const usable = mover === 'person' ? true
        : mover === 'aircraft' ? o.kind === 'gate' && width >= 2 * r
        : mover === 'truck' ? o.kind === 'gate'
        : o.kind === 'gate' || (o.kind === 'door' && width >= 2 * r);
      const label = `${b.name} · ${o.name}`;
      out.push({ key: stopKey({ buildingId: b.id, openingId: o.id }), label, group: b.name, kind: o.kind === 'gate' ? 'gate' : 'door', stop: { buildingId: b.id, openingId: o.id, label }, usable });
    }
  }
  for (const e of p.site.elements) {
    const air = AIR.includes(e.kind);
    if (!air && !GROUND.includes(e.kind)) continue;
    const label = e.name ?? KIND_NAME[e.kind] ?? e.kind;
    const usable = mover === 'aircraft' ? air : GROUND.includes(e.kind);
    out.push({ key: stopKey({ elementId: e.id }), label, group: 'Site', kind: ELEMENT_KIND[e.kind] ?? 'air', stop: { elementId: e.id, label }, usable });
  }
  return out;
}

/** Places this mover can reach: wide enough openings; aircraft only airfield surfaces and hangar gates. */
export function sitePlaces(p: Project, mover: Mover): Place[] {
  return allPlaces(p, mover).filter(x => x.usable);
}

/** Display name of a stop, from the current site when it still exists. */
export function stopLabel(p: Project, s: SiteStop): string {
  const key = stopKey(s);
  const hit = allPlaces(p, 'person').find(x => x.key === key);
  return hit?.label ?? s.label ?? 'Stop';
}

/** Short name for a default route title: the element name, or the building name for a door. */
export function shortLabel(p: Project, s: SiteStop): string {
  if (s.buildingId) return p.buildings.find(b => b.id === s.buildingId)?.name ?? s.label ?? 'Stop';
  if (s.elementId) { const e = p.site.elements.find(x => x.id === s.elementId); return e?.name ?? (e && KIND_NAME[e.kind]) ?? s.label ?? 'Stop'; }
  return s.label ?? 'Stop';
}
