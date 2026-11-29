import type { AssetDef, BuildingKind, Category, Clearance, Mover, SiteElementKind, Size3 } from '../core/types';
import { TEMPLATES } from '../data/templates';

/**
 * Site library: buildings, outdoor elements and movers. They share the AssetDef shape so the
 * sidebar, drag and drop and store.placing treat them like equipment.
 */
export const SITE_CATEGORY = 'site' as Category;

const none: Clearance = { front: 0, back: 0, left: 0, right: 0 };

export const KIND_COLOR: Record<BuildingKind, string> = {
  workshop: '#0b5fff', assembly: '#7c3aed', warehouse: '#d97706', office: '#0891b2', paint: '#db2777', utility: '#475569',
  hangar: '#0f766e', composite: '#4f46e5', parking: '#65a30d',
};

function site(id: string, name: string, size: Size3, color: string, shape: string, note: string): AssetDef {
  return {
    id, name, category: SITE_CATEGORY, size, resizable: true, color,
    model: { kind: 'procedural', shape }, clearance: none, provenance: { source: 'catalog', note },
  };
}

export type SiteGroupId = 'buildings' | 'outdoor' | 'movers';

export const BUILDING_PREFIX = 'bld-';
const ELEMENTS: Record<string, SiteElementKind> = {
  'site-tree': 'tree', 'site-parking': 'parking', 'site-container': 'container', 'site-dock': 'dock',
};
const MOVERS: Record<string, Mover> = {
  'site-truck': 'truck', 'site-forklift': 'forklift', 'site-agv': 'agv', 'site-tugger': 'tugger', 'site-person': 'person', 'site-aircraft': 'aircraft',
};

const buildings = (): AssetDef[] =>
  TEMPLATES.map(t => site(`${BUILDING_PREFIX}${t.id}`, t.name, { ...t.size }, KIND_COLOR[t.kind] ?? '#0b5fff', 'building', t.description));

const outdoor: AssetDef[] = [
  site('site-tree', 'Tree', { w: 5, d: 5, h: 7 }, '#16a34a', 'tree', 'Deciduous tree'),
  site('site-parking', 'Parking', { w: 12.5, d: 5, h: 0.05 }, '#64748b', 'parking', 'Five car bays'),
  site('site-container', 'Container', { w: 6.06, d: 2.44, h: 2.59 }, '#0e7490', 'container', '20 ft shipping container'),
  site('site-dock', 'Loading dock', { w: 3.5, d: 4, h: 1.2 }, '#475569', 'dock', 'Dock leveller'),
];

const movers: AssetDef[] = [
  site('site-truck', 'Truck', { w: 16.5, d: 2.55, h: 4 }, '#475569', 'truck', 'Articulated lorry'),
  site('site-forklift', 'Forklift', { w: 2.6, d: 1.2, h: 2.1 }, '#eab308', 'forklift', 'Counterbalance forklift'),
  site('site-agv', 'AGV', { w: 1.4, d: 0.8, h: 0.4 }, '#f59e0b', 'agv', 'Automated guided vehicle'),
  site('site-tugger', 'Tugger train', { w: 3, d: 1.2, h: 1.6 }, '#0b5fff', 'tugger', 'Tugger with carts'),
  site('site-person', 'Person', { w: 0.6, d: 0.6, h: 1.75 }, '#14b8a6', 'person', 'Walking route'),
  site('site-aircraft', 'Aircraft', { w: 36, d: 34, h: 12 }, '#334155', 'aircraft', 'Taxiing aircraft'),
];

export interface SiteGroup { id: SiteGroupId; name: string; items: AssetDef[] }

export function siteGroups(): SiteGroup[] {
  return [
    { id: 'buildings', name: 'Buildings', items: buildings() },
    { id: 'outdoor', name: 'Outdoor', items: outdoor },
    { id: 'movers', name: 'Vehicles & people', items: movers },
  ];
}

export const isSiteAsset = (a: Pick<AssetDef, 'category'>) => a.category === SITE_CATEGORY;
/** Template id for a building asset ('bld-<templateId>'), else null. */
export const templateIdOf = (assetId: string) => (assetId.startsWith(BUILDING_PREFIX) ? assetId.slice(BUILDING_PREFIX.length) : null);
/** Site element kind an outdoor asset places, else null. */
export const siteElementKindOf = (assetId: string): SiteElementKind | null => ELEMENTS[assetId] ?? null;
/** Mover of a vehicle/person entry (these open the flow panel instead of being placed), else null. */
export const moverOf = (assetId: string): Mover | null => MOVERS[assetId] ?? null;
/** Building kind of a building asset, from its template. */
export const buildingKindOf = (assetId: string): BuildingKind | null => {
  const id = templateIdOf(assetId);
  return (id && TEMPLATES.find(t => t.id === id)?.kind) || null;
};

/** Extra search terms for site assets (Swedish and common synonyms). */
export const SITE_KEYWORDS: Record<string, string> = {
  'site-tree': 'träd tree',
  'site-parking': 'parkering p-plats bil parking car',
  'site-container': 'container frakt shipping',
  'site-dock': 'lastkaj lastbrygga kaj lossning dock loading ramp',
  'site-truck': 'lastbil lastbilar truck lorry',
  'site-forklift': 'truck gaffeltruck gaffel forklift',
  'site-agv': 'agv autonom truck automated guided vehicle',
  'site-tugger': 'dragtåg tugger tåg train',
  'site-person': 'person operatör människa gångväg walker',
  'site-aircraft': 'flygplan aircraft plane taxi',
};
const BUILDING_WORDS: Record<string, string> = {
  workshop: 'verkstad workshop', assembly: 'montering monteringshall assembly', warehouse: 'lager lagerbyggnad warehouse',
  office: 'kontor office', paint: 'lackering målning paint', utility: 'teknik utility', hangar: 'hangar hall', composite: 'komposit composite',
  parking: 'parkeringshus parkeringsgarage parkering garage bil car park parking garage multi-storey',
};
export const siteKeywords = (a: Pick<AssetDef, 'id'>): string => {
  const k = buildingKindOf(a.id);
  return SITE_KEYWORDS[a.id] ?? (k ? `byggnad hall building ${BUILDING_WORDS[k] ?? ''}` : '');
};
