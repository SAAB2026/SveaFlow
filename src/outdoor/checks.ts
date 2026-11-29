import type { Id, Project, SiteElement, Vec2 } from '../core/types';
import { bounds, footprint, pointInPoly, polysOverlap } from '../core/geometry';
import { buildingFootprint, resolvedBuildings } from '../core/site';
import { outsideSite } from '../core/snap';
import { HOLD_DIST, RUNWAY_W, TAXIWAY_W } from '../render/airfield/airfieldGeom';
import { objectsOf, objectFootprint } from './objects';

// Where an outdoor object may stand: inside the site, off building footprints, clear of runways (the whole strip up
// to the holding points), taxiways, roads, walkways, fences, fixed props and other objects. A caller that was asked
// for a runway, taxiway or road by name lets that one surface through.

export type Blocker = 'outside' | 'building' | 'runway' | 'taxiway' | 'road' | 'element' | 'object';

export const BLOCKER_TEXT: Record<Blocker, string> = {
  outside: 'Outside site', building: 'On building', runway: 'Runway strip', taxiway: 'On taxiway',
  road: 'On road', element: 'Overlaps', object: 'Overlaps',
};

export interface CheckOpts {
  /** Objects left out of the overlap test (the ones being moved). */
  exclude?: Iterable<Id>;
  /** Taxiways may be stood on (aircraft and airside equipment). */
  taxiways?: boolean;
  /** Elements asked for by name: their surface is allowed. */
  allow?: Iterable<Id>;
  /** Open ground only: stay off aprons, parking lots and yards, which fill by their own layouts. */
  openGround?: boolean;
}

interface Lane { id: Id; pts: Vec2[]; half: number }

function segDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

const cross = (o: Vec2, a: Vec2, b: Vec2) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
function segsCross(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const d1 = cross(c, d, a), d2 = cross(c, d, b), d3 = cross(a, b, c), d4 = cross(a, b, d);
  return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0));
}
const segSeg = (a: Vec2, b: Vec2, c: Vec2, d: Vec2) =>
  segsCross(a, b, c, d) ? 0 : Math.min(segDist(a, c, d), segDist(b, c, d), segDist(c, a, b), segDist(d, a, b));

/** Shortest distance from a polygon to a polyline (0 when they touch or the line runs inside). */
export function polyToPath(poly: Vec2[], pts: Vec2[]): number {
  if (pts.some(p => pointInPoly(p, poly))) return 0;
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    if (pts.length === 1) best = Math.min(best, segDist(pts[0], a, b));
    for (let j = 1; j < pts.length; j++) best = Math.min(best, segSeg(a, b, pts[j - 1], pts[j]));
    if (best === 0) return 0;
  }
  return best;
}

const CELL = 24;

/** Footprints bucketed on a coarse grid, for fast overlap tests among many objects. */
class Grid {
  private cells = new Map<string, Vec2[][]>();
  private keys(poly: Vec2[]): string[] {
    const b = bounds(poly), out: string[] = [];
    for (let i = Math.floor(b.x0 / CELL); i <= Math.floor(b.x1 / CELL); i++) {
      for (let j = Math.floor(b.y0 / CELL); j <= Math.floor(b.y1 / CELL); j++) out.push(`${i},${j}`);
    }
    return out;
  }
  add(poly: Vec2[]) {
    for (const k of this.keys(poly)) { const c = this.cells.get(k); if (c) c.push(poly); else this.cells.set(k, [poly]); }
  }
  hits(poly: Vec2[]): boolean {
    for (const k of this.keys(poly)) for (const q of this.cells.get(k) ?? []) if (polysOverlap(poly, q, 1e-3)) return true;
    return false;
  }
}

const lane = (e: SiteElement, width: number, extra = 0): Lane | null =>
  e.path && e.path.length > 1 ? { id: e.id, pts: e.path, half: (e.width ?? width) / 2 + extra } : null;

/** A footprint tester for one layout. `take` books a spot so later spots in the same batch keep clear of it. */
export interface Checker {
  issue: (poly: Vec2[]) => Blocker | null;
  take: (poly: Vec2[]) => void;
}

export function checker(p: Project, opts: CheckOpts = {}): Checker {
  const allow = new Set(opts.allow ?? []);
  const exclude = new Set(opts.exclude ?? []);
  const els = p.site.elements.filter(e => !allow.has(e.id));
  const pick = (k: SiteElement['kind'], width: number, extra = 0) =>
    els.filter(e => e.kind === k).map(e => lane(e, width, extra)).filter((x): x is Lane => !!x);
  // The runway strip runs out to the holding points; nothing parks inside it.
  const runways = pick('runway', RUNWAY_W).map(l => ({ ...l, half: Math.max(l.half, HOLD_DIST - 5) }));
  const taxiways = opts.taxiways ? [] : pick('taxiway', TAXIWAY_W);
  const roads = [...pick('road', 6), ...pick('walkway', 2)];
  const fences = pick('fence', 0.1, 0.2);
  const points = els.filter(e => e.position && (e.kind === 'tree' || e.size)).map(e => {
    const size = e.kind === 'tree' ? { w: 1.5, d: 1.5, h: 1 } : e.size!;
    return footprint({ position: e.position!, rotation: e.rotation ?? 0, size });
  });
  const paved = opts.openGround ? els.filter(e => (e.kind === 'apron' || e.kind === 'parking' || e.kind === 'yard') && e.polygon && e.polygon.length > 2).map(e => e.polygon!) : [];
  const buildings = resolvedBuildings(p).map(buildingFootprint);
  const grid = new Grid();
  for (const o of objectsOf(p.site)) if (!exclude.has(o.id)) grid.add(objectFootprint(o));
  const crosses = (poly: Vec2[], ls: Lane[]) => ls.some(l => polyToPath(poly, l.pts) < l.half);

  return {
    issue: poly => {
      if (outsideSite(p.site, poly)) return 'outside';
      if (buildings.some(b => polysOverlap(poly, b))) return 'building';
      if (crosses(poly, runways)) return 'runway';
      if (crosses(poly, taxiways)) return 'taxiway';
      if (crosses(poly, roads)) return 'road';
      if (crosses(poly, fences) || points.some(q => polysOverlap(poly, q)) || paved.some(q => polysOverlap(poly, q))) return 'element';
      if (grid.hits(poly)) return 'object';
      return null;
    },
    take: poly => grid.add(poly),
  };
}
