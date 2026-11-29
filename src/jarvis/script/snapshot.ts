import type { AssetDef, Project, SiteElement } from '../../core/types';
import { bounds, footprint } from '../../core/geometry';
import { buildingFootprint, resolvedBuildings } from '../../core/site';
import { blockingZones } from '../../core/snap';
import { MAX_HALL, MIN_HALL } from '../../core/hallEdit';
import { CAD_ASSETS, CATALOG, SEARCH_KEYWORDS } from '../../catalog/catalog';
import { isSiteAsset } from '../../catalog/siteCatalog';
import { DECK_SLAB, MAX_LEVELS, clearHeight, elevationFor, levelCount, levelHeight, levelOf } from '../../core/levels';
import { LIMITS, type Box, type Snapshot } from './protocol';

// The read-only picture of the site a script sees as `site`.

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const boxOf = (b: Box): Box => ({ x0: r3(b.x0), y0: r3(b.y0), x1: r3(b.x1), y1: r3(b.y1) });

/** Equipment a script may place: the project's imported library first, then the catalogue. */
export function scriptAssets(p: Project): AssetDef[] {
  const seen = new Set<string>();
  return [...p.library, ...CATALOG, ...CAD_ASSETS].filter(a => !isSiteAsset(a) && !seen.has(a.id) && !!seen.add(a.id));
}

/** Site-plan bounding box of an outdoor element. */
export function elementBox(e: SiteElement): Box | null {
  if (e.polygon?.length) return bounds(e.polygon);
  if (e.path?.length) {
    const b = bounds(e.path), h = (e.width ?? 0) / 2;
    return { x0: b.x0 - h, y0: b.y0 - h, x1: b.x1 + h, y1: b.y1 + h };
  }
  if (e.position) return bounds(footprint({ position: e.position, rotation: e.rotation ?? 0, size: { w: e.size?.w ?? 1, d: e.size?.d ?? 1, h: 0 } }));
  return null;
}

export function snapshot(p: Project): Snapshot {
  const all = resolvedBuildings(p);
  return {
    site: {
      width: p.site.width, depth: p.site.depth, active: p.activeBuildingId,
      buildings: all.map(b => {
        const h = b.doc.hall;
        return {
          id: b.id, name: b.name, kind: b.kind, x: r3(b.origin.x), y: r3(b.origin.y), w: h.width, d: h.depth, h: h.height,
          rotation: b.rotation, levels: levelCount(h), levelHeight: r3(levelHeight(h)), clear: r3(clearHeight(h)), box: boxOf(bounds(buildingFootprint(b))),
          keepouts: blockingZones({ ...p, zones: b.doc.zones }).map(z => boxOf(bounds(z.polygon))),
        };
      }),
      items: all.flatMap(b => b.doc.items.map(i => {
        const k = levelOf(i, b.doc.hall);
        return {
          id: i.id, tag: i.label, asset: i.assetId, name: i.name, building: b.id, x: r3(i.position.x), y: r3(i.position.y),
          level: k, z: r3(Math.max(0, i.elevation - elevationFor(k, b.doc.hall))), rotation: r3(i.rotation),
          w: i.size.w, d: i.size.d, h: i.size.h, locked: !!i.locked,
        };
      })),
      zones: all.flatMap(b => {
        const hard = new Set(blockingZones({ ...p, zones: b.doc.zones }).map(z => z.id));
        return b.doc.zones.map(z => ({ name: z.name, kind: z.kind, building: b.id, hard: hard.has(z.id), ...boxOf(bounds(z.polygon)) }));
      }),
      elements: p.site.elements.filter(e => e.kind !== 'tree').flatMap(e => {
        const b = elementBox(e);
        return b ? [{ kind: e.kind, name: e.name ?? '', ...boxOf(b) }] : [];
      }),
      catalogue: scriptAssets(p).map(a => ({
        asset: a.id, name: a.name, category: a.category, w: a.size.w, d: a.size.d, h: a.size.h, keywords: SEARCH_KEYWORDS[a.id] ?? '',
      })),
    },
    limits: {
      places: LIMITS.places, edits: LIMITS.edits, buildings: LIMITS.buildings, zones: LIMITS.zones, logChars: LIMITS.logChars,
      minHall: MIN_HALL, maxHall: MAX_HALL, maxLevels: MAX_LEVELS, levelHeight: LIMITS.levelHeight, maxLevelHeight: LIMITS.maxLevelHeight,
      slab: DECK_SLAB, hallHeight: LIMITS.hallHeight,
    },
  };
}
