import type {
  Building, BuildingDoc, BuildingKind, Hall, Item, Opening, Project, Site, SiteElement, SiteLocation, Size3, Vec2, Wall, WorkDay, Zone, ZoneKind,
} from '../../core/types';
import { rect } from '../../core/geometry';
import { freshId } from '../ids';
import { getAsset } from '../../catalog/catalog';

// Small builders shared by the presets. Sizes come from the catalog when the asset is known there, so a
// preset always matches what the library shows; the fallbacks keep a preset buildable on its own.

export interface Preset {
  id: string;
  name: string;
  tagline: string;
  story: string;
  next?: string;
  location: { lat: number; lon: number; name: string };
  build: () => Project;
}

const FALLBACK: Record<string, { size: Size3; color: string }> = {
  'fighter-sections': { size: { w: 9.4, d: 15.2, h: 3.4 }, color: '#94a3b8' },
  'fighter-mated': { size: { w: 9.4, d: 15.2, h: 4.2 }, color: '#94a3b8' },
  'fighter-systems': { size: { w: 9.4, d: 15.2, h: 4.6 }, color: '#a3acb9' },
  'fighter-complete': { size: { w: 9.4, d: 15.2, h: 4.6 }, color: '#9ca3af' },
  'fighter-painted': { size: { w: 9.4, d: 15.2, h: 4.6 }, color: '#64748b' },
  'wing-panel': { size: { w: 2.2, d: 6.5, h: 0.5 }, color: '#cbd5e1' },
  'fuselage-section': { size: { w: 2.4, d: 5.5, h: 2.4 }, color: '#cbd5e1' },
};

/** Catalog size of an asset, or a fallback while the asset is not in the catalog. */
export function assetSize(assetId: string): Size3 {
  const a = getAsset(assetId, []);
  if (a) return { ...a.size };
  const f = FALLBACK[assetId];
  if (!f) throw new Error(`Unknown asset ${assetId}`);
  return { ...f.size };
}

/** Rotation that puts an asset's long side along the plan y axis (or x axis). */
export const longAlong = (assetId: string, axis: 'x' | 'y'): number => {
  const s = assetSize(assetId);
  const longX = s.w >= s.d;
  return (axis === 'x') === longX ? 0 : 90;
};

/** Footprint extent along plan x and y for an asset at a rotation of 0 or 90. */
export function extent(assetId: string, rotation: number, size?: Partial<Size3>): { x: number; y: number } {
  const s = { ...assetSize(assetId), ...size };
  return rotation % 180 === 0 ? { x: s.w, y: s.d } : { x: s.d, y: s.w };
}

interface ItemOpts { size?: Partial<Size3>; elevation?: number; operators?: number; cycleMin?: number; color?: string; notes?: string }

export function item(id: string, assetId: string, label: string, name: string, x: number, y: number, rotation = 0, o: ItemOpts = {}): Item {
  const a = getAsset(assetId, []);
  const size = { ...assetSize(assetId), ...o.size };
  return {
    id, assetId, label, name,
    position: { x: +x.toFixed(3), y: +y.toFixed(3) }, rotation, elevation: o.elevation ?? 0,
    size,
    color: o.color ?? a?.color ?? FALLBACK[assetId]?.color,
    props: { operators: o.operators, cycleMin: o.cycleMin, notes: o.notes },
    provenance: o.size ? { source: 'estimate', note: 'Sized for this layout' } : { source: 'catalog', note: 'Typical dimensions' },
  };
}

const walls4 = (w: number, d: number, h: number): Wall[] => [
  { id: 'w_n', a: { x: 0, y: 0 }, b: { x: w, y: 0 }, thickness: 0.25, height: h },
  { id: 'w_e', a: { x: w, y: 0 }, b: { x: w, y: d }, thickness: 0.25, height: h },
  { id: 'w_s', a: { x: w, y: d }, b: { x: 0, y: d }, thickness: 0.25, height: h },
  { id: 'w_w', a: { x: 0, y: d }, b: { x: 0, y: 0 }, thickness: 0.25, height: h },
];

export const hall = (w: number, d: number, h: number, openings: Opening[], inner: Wall[] = []): Hall =>
  ({ width: w, depth: d, height: h, walls: [...walls4(w, d, h), ...inner], openings });

export const opening = (id: string, kind: Opening['kind'], name: string, ax: number, ay: number, bx: number, by: number, height: number): Opening =>
  ({ id, kind, name, a: { x: ax, y: ay }, b: { x: bx, y: by }, height });

export const innerWall = (id: string, ax: number, ay: number, bx: number, by: number, height = 4): Wall =>
  ({ id, a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness: 0.15, height });

const ZONE_COLOR: Record<ZoneKind, string> = {
  work: '#dbeafe', corridor: '#fef08a', keepout: '#fecaca', storage: '#e2e8f0', loading: '#fef9c3', room: '#f1f5f9', safety: '#fdba74',
};

export const zone = (id: string, name: string, kind: ZoneKind, x0: number, y0: number, x1: number, y1: number, extra: Partial<Zone> = {}): Zone =>
  ({ id, name, kind, polygon: rect(x0, y0, x1, y1), color: ZONE_COLOR[kind], ...extra });

export const corridor = (id: string, name: string, x0: number, y0: number, x1: number, y1: number, minClearWidth: number): Zone =>
  zone(id, name, 'corridor', x0, y0, x1, y1, { minClearWidth, hard: true });

export const building = (id: string, name: string, kind: BuildingKind, origin: Vec2, color: string, doc: BuildingDoc): Building =>
  ({ id, name, kind, origin, rotation: 0, color, doc });

export const road = (id: string, name: string, path: Vec2[], width: number, kind: SiteElement['kind'] = 'road'): SiteElement =>
  ({ id, kind, name, path, width });

export const area = (id: string, kind: SiteElement['kind'], name: string | undefined, x0: number, y0: number, x1: number, y1: number): SiteElement =>
  ({ id, kind, ...(name ? { name } : {}), polygon: rect(x0, y0, x1, y1) });

export const tree = (id: string, x: number, y: number, h = 7): SiteElement =>
  ({ id, kind: 'tree', position: { x, y }, size: { w: 4, d: 4, h } });

/** Evenly spaced trees from one point to another. */
export const treeRow = (prefix: string, from: Vec2, to: Vec2, n: number, h?: number): SiteElement[] =>
  Array.from({ length: n }, (_, i) => {
    const t = n === 1 ? 0.5 : i / (n - 1);
    return tree(`${prefix}${i + 1}`, +(from.x + (to.x - from.x) * t).toFixed(2), +(from.y + (to.y - from.y) * t).toFixed(2), h);
  });

/** Closed rectangular loop as a polyline. */
export const loop = (x0: number, y0: number, x1: number, y1: number): Vec2[] =>
  [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }, { x: x0, y: y0 }];

export const P = (x: number, y: number): Vec2 => ({ x, y });

export const TWO_SHIFTS: WorkDay = { start: 360, end: 1320, breaks: [{ start: 570, end: 590 }, { start: 690, end: 720 }, { start: 1020, end: 1050 }] };

/** Assemble a project whose first building starts active. */
export function makeProject(o: {
  id: string; name: string; site: Omit<Site, 'location'>; location: SiteLocation; buildings: Building[]; active?: string; day?: WorkDay;
}): Project {
  const active = o.buildings.find(b => b.id === o.active) ?? o.buildings[0];
  const { hall: h, zones, items, flows, underlay } = active.doc;
  return {
    schema: 'sveaflow/1', id: freshId(o.id), name: o.name,
    hall: h, zones, items, flows, ...(underlay ? { underlay } : {}),
    library: [], comments: [], proposals: [],
    site: { ...o.site, location: o.location },
    buildings: o.buildings, activeBuildingId: active.id,
    ...(o.day ? { day: o.day } : {}),
  };
}

export const where = (lat: number, lon: number, name: string): SiteLocation => ({ lat, lon, name, northDeg: 0, timeZone: 'Europe/Stockholm' });
