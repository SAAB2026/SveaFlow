import type { AssetDef, Building, BuildingKind, Category, Clearance, Hall, Item, Opening, Project, Size3, Vec2, Zone, ZoneKind } from '../core/types';
import { bounds, footprint, pointInPoly, polygonArea, polysOverlap, rect, toPlan } from '../core/geometry';
import { CAD_ASSETS, CATALOG, SEARCH_KEYWORDS, getAsset } from '../catalog/catalog';
import { BUILDING_PREFIX, buildingKindOf, isSiteAsset, moverOf, siteGroups } from '../catalog/siteCatalog';
import { corridorWidth, defaultClearance, findConflicts } from '../analysis/checks';
import { allStatuses, type ItemStatus } from '../analysis/status';
import { bottleneck, stationLoad } from '../analysis/station';
import { activeBuilding, resolvedBuildings } from '../core/site';
import { rowPitch } from '../core/snap';
import { elevationFor, levelCount, levelHeight, levelOf } from '../core/levels';

// Scene ontology: what every object on screen is, what it is for and where things belong.
// Pure functions of the project (no React, no store), so the brain summary, the placement code and tests agree.
//
//   describe(project, place?)            compact text of every instance in scope, budgeted for a fast model
//   rules(assetOrKind)                   placement knowledge for one kind
//   suggestSpots(project, asset, n, o?)  legal, ranked positions for one or many copies

// ================================================================ roles

export const ROLES = [
  'machining', 'fabrication', 'assembly', 'inspection', 'finishing', 'storage', 'tooling', 'logistics',
  'automation', 'utility', 'safety', 'office', 'staff', 'product', 'marker', 'building', 'outdoor',
] as const;
export type Role = typeof ROLES[number];

/** What an object of each role is for, in a few words. */
export const ROLE_FOR: Record<Role, string> = {
  machining: 'cuts and shapes parts',
  fabrication: 'welds, bends and forms metal or composite',
  assembly: 'joins parts into assemblies',
  inspection: 'checks quality',
  finishing: 'cleans, cures or paints',
  storage: 'holds stock, parts and material',
  tooling: 'keeps tools at the station',
  logistics: 'moves and stages material',
  automation: 'automated handling',
  utility: 'supplies air, power and services',
  safety: 'protects people',
  office: 'desk work and meetings',
  staff: 'people and welfare',
  product: 'the product being built',
  marker: 'marks space',
  building: 'a building on the site',
  outdoor: 'outdoor site element',
};

/** Role of every catalogue entry (building, CAD and site entries included). A test keeps this complete. */
export const ASSET_ROLE: Record<string, Role> = {
  'cnc-mill': 'machining', lathe: 'machining', drill: 'machining', bandsaw: 'machining',
  'press-brake': 'fabrication', press: 'fabrication', washer: 'finishing',
  bench: 'assembly', 'welding-table': 'fabrication', 'assembly-table': 'assembly', 'qc-table': 'inspection',
  desk: 'office', cabinet: 'tooling', trolley: 'tooling', 'tool-cart': 'tooling',
  bin: 'storage', rack: 'storage', 'parts-rack': 'storage',
  pallet: 'logistics', forklift: 'logistics', agv: 'logistics',
  welder: 'fabrication', compressor: 'utility', tank: 'utility',
  'jig-fuselage': 'assembly', 'jig-wing': 'assembly', 'jig-small': 'assembly', 'work-platform': 'assembly',
  robot: 'automation', person: 'staff', box: 'marker', 'zone-marker': 'marker',
  'fighter-sections': 'product', 'fighter-mated': 'product', 'fighter-systems': 'product', 'fighter-complete': 'product',
  'fighter-painted': 'product', 'wing-panel': 'product', 'fuselage-section': 'product',
  'cad-assembly-workbench': 'assembly', 'cad-bench-vise': 'tooling', 'cad-cnc-vcs-530-c': 'machining',
  'cad-irb-120': 'automation', 'cad-welding-workbench': 'fabrication',
  'site-tree': 'outdoor', 'site-parking': 'outdoor', 'site-container': 'storage', 'site-dock': 'logistics',
  'site-truck': 'logistics', 'site-forklift': 'logistics', 'site-agv': 'logistics', 'site-tugger': 'logistics',
  'site-person': 'staff', 'site-aircraft': 'product',
  car: 'logistics', van: 'logistics', 'ev-charger': 'utility', 'pay-station': 'office', 'boom-barrier': 'safety',
};

/** Fallback for assets outside the table (imported CAD, future entries). */
export const CATEGORY_ROLE: Record<Category, Role> = {
  machine: 'machining', bench: 'assembly', jig: 'assembly', robot: 'automation', storage: 'storage', cabinet: 'tooling',
  transport: 'logistics', utility: 'utility', safety: 'safety', generic: 'marker', product: 'product',
};

/** What a building of each kind is for. */
export const BUILDING_ROLE: Record<BuildingKind, Role> = {
  workshop: 'machining', assembly: 'assembly', warehouse: 'storage', office: 'office', paint: 'finishing',
  utility: 'utility', hangar: 'assembly', composite: 'fabrication', parking: 'logistics',
};

// Item names that reveal a use different from the asset's default ("Main switchboard" on a cabinet,
// "Quality control" on an assembly table). Order matters: the first match wins.
const NAME_ROLE: [RegExp, Role][] = [
  [/\b(tool|welding) (cabinet|trolley|cart|chest|crib|board|wall)|\btrolley|\bcarts?\b/, 'tooling'],
  [/\b(qc|ndt|cmm)\b|quality|inspect|ultrasonic|\bscan|metrolog|measur|\btest/, 'inspection'],
  [/switchboard|electric|charger|compressor|transformer|hvac|boiler|receiver|\bpower\b|\bair\b/, 'utility'],
  [/fire|extinguish|first aid|eyewash|chemical|solvent|flammab|hazard|spill|tender|rescue|safety|shower/, 'safety'],
  [/locker|\bbreak\b|canteen|\brest\b|toilet|technician|painter|operator|worker|mechanic|staff/, 'staff'],
  [/office|\bdesk|meeting|brief|reception|conference|planning/, 'office'],
  [/\bstore\b|stock|freezer|\bbins?\b|\bracks?\b|shel|warehouse|buffer/, 'storage'],
  [/\bkit|pallet|forklift|\bagv\b|tugger|\bdock|shipping|dispatch|receiving|goods/, 'logistics'],
  [/\bmill|lathe|turning|router|\bdrill|grind|\bsaw\b|\bcnc|machin/, 'machining'],
  [/weld|\bbend|brake|\bpress\b|cutter|\bply\b|forming|sheet|laser/, 'fabrication'],
  [/paint|spray|washer|clean|clave|\bcur(e|ing)|oven|mixing|coat|blast/, 'finishing'],
  [/robot|cobot/, 'automation'],
  [/\bjig|fixture|assembl|platform|avionics|workbench/, 'assembly'],
];

/** Assets whose kind is fixed whatever their label says (a forklift stays logistics). */
const STICKY: Set<Category> = new Set(['product', 'robot', 'transport']);
const STICKY_ASSET = new Set(['person', 'site-person']);

export type RoleSource = 'table' | 'name' | 'category' | 'building' | 'fallback';

/** Role of a catalogue or library asset, and where it came from. */
export function roleOfAsset(asset: Pick<AssetDef, 'id' | 'category'> | string): { role: Role; source: RoleSource } {
  const id = typeof asset === 'string' ? asset : asset.id;
  if (ASSET_ROLE[id]) return { role: ASSET_ROLE[id], source: 'table' };
  if (id.startsWith(BUILDING_PREFIX)) {
    const k = buildingKindOf(id);
    return { role: k ? BUILDING_ROLE[k] : 'building', source: 'building' };
  }
  const cat = typeof asset === 'string' ? undefined : asset.category;
  if (cat && CATEGORY_ROLE[cat]) return { role: CATEGORY_ROLE[cat], source: 'category' };
  return { role: 'marker', source: 'fallback' };
}

/** Role of an item: its name when that says what it is for, otherwise its asset. */
export function roleOf(item: Pick<Item, 'assetId' | 'name'> & Partial<Pick<Item, 'label'>>, library: AssetDef[] = []): Role {
  const asset = getAsset(item.assetId, library);
  const base = roleOfAsset(asset ?? item.assetId).role;
  if ((asset && STICKY.has(asset.category)) || STICKY_ASSET.has(item.assetId)) return base;
  const name = item.name.toLowerCase();
  for (const [re, role] of NAME_ROLE) if (re.test(name)) return role;
  return base;
}

/**
 * Catalogue entry for a free name: id, exact name, then a name or synonym containing every word
 * ("jig" -> the smallest jig, "workbench", "hylla"). Library (imported) assets first.
 */
export function findAsset(query: string, library: AssetDef[] = []): AssetDef | undefined {
  const q = query.trim().toLowerCase();
  if (!q) return undefined;
  const all = [...library, ...CATALOG, ...CAD_ASSETS];
  const exact = all.find(a => a.id.toLowerCase() === q || a.name.toLowerCase() === q);
  if (exact) return exact;
  const words = q.split(/\s+/).map(w => w.replace(/s$/, ''));
  const hits = all.filter(a => {
    const hay = `${a.id} ${a.name} ${SEARCH_KEYWORDS[a.id] ?? ''}`.toLowerCase();
    return words.every(w => hay.includes(w));
  });
  // A whole word of the name first ("car" is Car, not Tool cart), then a name containing it, then a synonym; among
  // equals the smallest footprint (the everyday variant).
  const rank = (a: AssetDef) => {
    const name = a.name.toLowerCase();
    return name.split(/[^a-z0-9åäö]+/).includes(words[0]) ? 0 : name.includes(words[0]) ? 1 : 2;
  };
  return hits.sort((a, b) => rank(a) - rank(b) || a.size.w * a.size.d - b.size.w * b.size.d)[0];
}

/** Every catalogue entry the app offers: equipment, CAD and site library. */
export function catalogueEntries(): AssetDef[] {
  return [...CATALOG, ...CAD_ASSETS, ...siteGroups().flatMap(g => g.items)];
}

// ================================================================ decks

/** Decks of a hall: how many, how far apart, which one an item stands on and each one's floor height. */
export interface Decks {
  count: number;
  /** Metres between decks. */
  height: number;
  /** Deck an item stands on, 0 = ground. */
  of: (it: Pick<Item, 'elevation'>) => number;
  /** Floor height of deck k. */
  floor: (k: number) => number;
}

export function decksOf(hall: Hall): Decks {
  return { count: levelCount(hall), height: levelHeight(hall), of: it => levelOf(it, hall), floor: k => elevationFor(k, hall) };
}

// ================================================================ naming things

/** Everyday words for catalogue families: the item ids each covers and the entry placed when one is asked for. */
const FAMILIES: { re: RegExp; ids: RegExp; place: string }[] = [
  { re: /\b(fighter ?jets?|jets?|fighters?|planes?|aeroplanes?|airplanes?|aircraft|flygplan)\b/, ids: /^fighter-/, place: 'fighter-complete' },
  { re: /\b(cars?|automobiles?|bil|bilar)\b/, ids: /^car$/, place: 'car' },
  { re: /\b(vans?|skåpbil(ar)?)\b/, ids: /^van$/, place: 'van' },
];
const ALL_WORDS = /^(all|any|everything|every ?thing|all items|items?|things|equipment|stuff)$/;
const singular = (w: string) => w.replace(/(ches|shes|xes|ses)$/, m => m.slice(0, -2)).replace(/([^s])s$/, '$1');

/** The catalogue entry for a name or an everyday word ("fighter jets", "cars"), or undefined. */
export function assetByWord(query: string, library: AssetDef[] = []): AssetDef | undefined {
  const q = query.trim().toLowerCase();
  if (!q) return undefined;
  const all = [...library, ...CATALOG, ...CAD_ASSETS];
  const exact = all.find(a => a.id.toLowerCase() === q || a.name.toLowerCase() === q);
  if (exact) return exact;
  const fam = FAMILIES.find(f => f.re.test(q));
  return fam ? all.find(a => a.id === fam.place) : undefined;
}

/** Which items a word covers: an exact catalogue name, a family ("jets"), a category or role ("machines"), or words of the name. */
export function itemMatcher(word: string, library: AssetDef[] = []): (it: Item) => boolean {
  const q = word.trim().toLowerCase();
  if (!q || ALL_WORDS.test(q)) return () => true;
  const exact = [...library, ...CATALOG, ...CAD_ASSETS].find(a => a.name.toLowerCase() === q || a.id.toLowerCase() === q);
  if (exact) return it => it.assetId === exact.id;
  const fam = FAMILIES.find(f => f.re.test(q));
  if (fam) return it => fam.ids.test(it.assetId);
  const words = q.split(/[\s,]+/).filter(Boolean).map(singular);
  const one = words.length === 1 ? words[0] : '';
  return it => {
    const a = getAsset(it.assetId, library);
    if (one && (a?.category === one || roleOf(it, library) === one)) return true;
    const hay = `${it.name} ${it.label} ${it.assetId} ${SEARCH_KEYWORDS[it.assetId] ?? ''}`.toLowerCase();
    return words.every(w => hay.includes(w));
  };
}

const KIND_WORDS: [RegExp, BuildingKind][] = [
  [/\b(parking|garage|car ?park|multi.?stor(e)?y|deck)/, 'parking'], [/\bhangar/, 'hangar'], [/\bwarehouse|\bstore ?house/, 'warehouse'],
  [/\bpaint/, 'paint'], [/\boffice/, 'office'], [/\bassembly/, 'assembly'], [/\bworkshop/, 'workshop'], [/\bcomposite/, 'composite'], [/\butility/, 'utility'],
];

/** Building kind an everyday phrase names ("car park" is parking), or undefined. */
export const kindOfWords = (phrase: string): BuildingKind | undefined => KIND_WORDS.find(([re]) => re.test(phrase.toLowerCase()))?.[1];

/** A building by name (exact, then contained either way), then by the kind its words name ("the garage"). */
export function findBuilding(p: Project, phrase: string): Building | undefined {
  const q = phrase.trim().toLowerCase().replace(/^the\s+/, '');
  if (!q) return undefined;
  const all = resolvedBuildings(p);
  const exact = all.find(b => b.name.toLowerCase() === q);
  if (exact) return exact;
  const part = all.filter(b => b.name.toLowerCase().includes(q) || q.includes(b.name.toLowerCase())).sort((a, b) => b.name.length - a.name.length)[0];
  if (part) return part;
  const kind = kindOfWords(q);
  return kind ? all.find(b => b.kind === kind) : undefined;
}

/** A filter over items, as the brain names it. Every field narrows; none means every item in the open building. */
export interface Where {
  /** Catalogue name or everyday word: "Aircraft, complete", "jets", "racks", "machines". */
  asset?: string;
  /** Building name, or "all"; default the open building. */
  building?: string;
  /** Deck, 1 = ground. */
  level?: number;
  zone?: string;
  tags?: string[];
  /** Plan box in metres. */
  area?: { x0: number; y0: number; x1: number; y1: number };
}

export interface Matched {
  groups: { building: Building; items: Item[] }[];
  /** Why the filter itself could not be applied (unknown building, zone or deck). */
  problem?: string;
}

/** Items a filter picks, per building. Pure. */
export function matchItems(p: Project, w: Where): Matched {
  const all = resolvedBuildings(p);
  const name = (w.building ?? '').trim();
  let scope: Building[];
  if (!name) scope = all.filter(b => b.id === p.activeBuildingId);
  else if (/^(all|every|everywhere|site|all buildings|every building)$/i.test(name)) scope = all;
  else {
    const b = findBuilding(p, name);
    if (!b) return { groups: [], problem: `No building called "${name}". Buildings: ${all.map(x => x.name).join(', ')}.` };
    scope = [b];
  }
  const matches = itemMatcher(w.asset ?? '', p.library);
  const tags = w.tags?.length ? new Set(w.tags.map(t => t.trim().toLowerCase())) : null;
  const groups: Matched['groups'] = [];
  for (const b of scope) {
    const decks = decksOf(b.doc.hall);
    if (w.level !== undefined && (w.level < 1 || w.level > decks.count)) {
      return { groups: [], problem: `${b.name} has ${decks.count === 1 ? 'one deck' : `${decks.count} decks`}.` };
    }
    let zone: Zone | undefined;
    if (w.zone) {
      const q = w.zone.trim().toLowerCase();
      zone = b.doc.zones.find(z => z.name.toLowerCase() === q) ?? b.doc.zones.find(z => z.name.toLowerCase().includes(q) || q.includes(z.name.toLowerCase()));
      if (!zone) {
        if (scope.length === 1) return { groups: [], problem: `No zone called "${w.zone}" in ${b.name}.` };
        continue;
      }
    }
    const a = w.area;
    const items = b.doc.items.filter(it => matches(it)
      && (!tags || tags.has(it.label.toLowerCase()))
      && (w.level === undefined || decks.of(it) === w.level - 1)
      && (!zone || pointInPoly(it.position, zone.polygon))
      && (!a || (it.position.x >= Math.min(a.x0, a.x1) && it.position.x <= Math.max(a.x0, a.x1) && it.position.y >= Math.min(a.y0, a.y1) && it.position.y <= Math.max(a.y0, a.y1))));
    groups.push({ building: b, items });
  }
  return { groups };
}

// ================================================================ rules

export type Orient = 'wall' | 'row' | 'aisle' | 'free';
export type Grouping = 'single' | 'pair' | 'row' | 'grid' | 'cluster';
export type Avoid = 'corridor' | 'door' | 'emergency' | 'keepout' | 'clearance' | 'wall';

export interface PlacementRule {
  role: Role;
  /** What it is for. */
  for: string;
  /** Roles it belongs near, most important first. */
  near: Role[];
  /** Zone kinds it belongs in. */
  zones: ZoneKind[];
  /** Openings it belongs near (racks near docks, staff near doors). */
  openings: Opening['kind'][];
  /** Spaces it must never block. */
  avoid: Avoid[];
  /** Roles it should keep away from (sparks, noise, dust). */
  awayFrom: Role[];
  /** Access clearance in metres per side; front is local +y. */
  clearance: Clearance;
  /** wall = back to a wall; row = in line with its kind; aisle = front to a corridor. */
  orient: Orient;
  group: Grouping;
  /** Where in the flow it sits. */
  stage?: 'start' | 'middle' | 'end';
  /** One line of placement advice. */
  note: string;
}

const C = (front: number, back = 0.3, left = 0.3, right = left): Clearance => ({ front, back, left, right });
const FLOOR: Avoid[] = ['corridor', 'door', 'emergency', 'keepout', 'clearance'];

type Base = Omit<PlacementRule, 'role' | 'for'>;
const ROLE_RULES: Record<Role, Base> = {
  machining: {
    near: ['tooling', 'storage', 'machining', 'finishing'], zones: ['work'], openings: [], avoid: FLOOR, awayFrom: ['office', 'inspection'],
    clearance: C(1.0, 0.5, 0.5), orient: 'aisle', group: 'row', stage: 'start',
    note: 'Machines in a row, fronts to the aisle, tools and stock within reach.',
  },
  fabrication: {
    near: ['fabrication', 'storage', 'tooling', 'utility'], zones: ['work'], openings: [], avoid: FLOOR, awayFrom: ['office', 'inspection', 'safety', 'finishing'],
    clearance: C(1.0, 0.5, 0.8), orient: 'aisle', group: 'row', stage: 'start',
    note: 'Welding and forming together behind screens, away from offices and flammables.',
  },
  assembly: {
    near: ['assembly', 'tooling', 'storage', 'inspection'], zones: ['work'], openings: [], avoid: FLOOR, awayFrom: ['fabrication'],
    clearance: C(0.9, 0.5, 0.6), orient: 'aisle', group: 'row', stage: 'middle',
    note: 'Stations in flow order along the aisle, parts storage and tools beside them.',
  },
  inspection: {
    near: ['assembly', 'logistics', 'finishing'], zones: ['work', 'room'], openings: [], avoid: FLOOR, awayFrom: ['fabrication', 'machining'],
    clearance: C(0.9, 0.3, 0.5), orient: 'wall', group: 'single', stage: 'end',
    note: 'Quality check at the end of the line, before dispatch, away from dust and vibration.',
  },
  finishing: {
    near: ['machining', 'assembly', 'utility'], zones: ['work', 'room'], openings: [], avoid: FLOOR, awayFrom: ['office', 'fabrication'],
    clearance: C(0.8, 0.3, 0.3), orient: 'wall', group: 'single', stage: 'middle',
    note: 'Washing, curing and paint after machining, with services close by.',
  },
  storage: {
    near: ['logistics', 'assembly', 'machining'], zones: ['storage', 'loading'], openings: ['gate', 'door'], avoid: FLOOR, awayFrom: ['office'],
    clearance: C(1.2, 0.1, 0.2), orient: 'wall', group: 'row',
    note: 'Racks along walls or back to back near docks and receiving, aisles in front.',
  },
  tooling: {
    near: ['machining', 'assembly', 'fabrication'], zones: ['work'], openings: [], avoid: FLOOR, awayFrom: [],
    clearance: C(0.6, 0.1, 0.1), orient: 'wall', group: 'pair',
    note: 'Beside the station it serves, never in the aisle.',
  },
  logistics: {
    near: ['storage', 'logistics'], zones: ['loading', 'storage'], openings: ['gate', 'door'], avoid: FLOOR, awayFrom: ['office'],
    clearance: C(0.3, 0.1, 0.1), orient: 'free', group: 'grid', stage: 'start',
    note: 'Pallets and vehicles in the loading area near gates, clear of walkways.',
  },
  automation: {
    near: ['machining', 'assembly', 'fabrication'], zones: ['work'], openings: [], avoid: FLOOR, awayFrom: ['office', 'staff'],
    clearance: C(1.2, 1.2, 1.2), orient: 'free', group: 'cluster', stage: 'middle',
    note: 'Robot cell with full reach clearance, fenced from walkways.',
  },
  utility: {
    near: ['utility', 'fabrication', 'machining'], zones: ['room'], openings: [], avoid: FLOOR, awayFrom: ['office', 'inspection'],
    clearance: C(0.8, 0.5, 0.5), orient: 'wall', group: 'cluster',
    note: 'Along an outer wall or in a plant room, service access in front.',
  },
  safety: {
    near: ['fabrication', 'finishing', 'staff'], zones: ['safety', 'room'], openings: ['emergency', 'door'], avoid: FLOOR, awayFrom: ['fabrication'],
    clearance: C(0.8, 0, 0.1), orient: 'wall', group: 'single',
    note: 'On a wall near exits and the hazard it covers; flammables away from sparks.',
  },
  office: {
    near: ['office', 'staff'], zones: ['room'], openings: ['door'], avoid: FLOOR, awayFrom: ['machining', 'fabrication', 'automation', 'utility'],
    clearance: C(0.8, 0.2, 0.3), orient: 'wall', group: 'grid',
    note: 'In rooms near the entrance, away from noise.',
  },
  staff: {
    near: ['office', 'staff'], zones: ['room'], openings: ['door'], avoid: FLOOR, awayFrom: ['automation', 'fabrication'],
    clearance: C(0.6, 0.1, 0.1), orient: 'wall', group: 'row',
    note: 'Lockers and break areas by the staff door; people stand at their station.',
  },
  product: {
    near: ['assembly', 'product', 'tooling'], zones: ['work'], openings: ['gate'], avoid: FLOOR, awayFrom: ['office'],
    clearance: C(1.5, 1.5, 1.5), orient: 'row', group: 'row', stage: 'middle',
    note: 'Product stations in a takt line along the hall, platforms and jigs around them.',
  },
  marker: {
    near: [], zones: [], openings: [], avoid: ['door', 'emergency', 'keepout'], awayFrom: [],
    clearance: C(0, 0, 0), orient: 'free', group: 'single',
    note: 'Free marker; keep it off doors and exits.',
  },
  building: {
    near: ['building'], zones: [], openings: [], avoid: ['keepout'], awayFrom: [],
    clearance: C(6, 6, 6), orient: 'row', group: 'single',
    note: 'Buildings along roads, docks facing the yard, fire distance between them.',
  },
  outdoor: {
    near: ['building'], zones: [], openings: [], avoid: ['keepout'], awayFrom: [],
    clearance: C(0, 0, 0), orient: 'free', group: 'single',
    note: 'Parking near the staff entrance, trees along edges, clear of roads.',
  },
};

// Per-asset refinements on top of the role (the user's examples: jig near assembly and storage, QA at the end, racks by docks).
const ASSET_RULES: Record<string, Partial<Base>> = {
  'jig-fuselage': { near: ['assembly', 'storage', 'product'], group: 'row', orient: 'row', note: 'Jigs in a line along the hall, parts storage and platforms beside them.' },
  'jig-wing': { near: ['assembly', 'storage', 'product'], group: 'row', orient: 'row', note: 'Jigs in a line along the hall, parts storage and platforms beside them.' },
  'jig-small': { near: ['assembly', 'storage', 'tooling'], group: 'cluster', orient: 'free', note: 'Next to the assembly station it feeds, close to parts storage.' },
  'work-platform': { near: ['product', 'assembly'], group: 'pair', orient: 'free', note: 'Either side of the product or jig it serves.' },
  'qc-table': { stage: 'end', note: 'Quality check at the end of the line, before dispatch.' },
  rack: { openings: ['gate', 'door'], near: ['logistics', 'storage'], note: 'Racks near docks or receiving, along walls or back to back.' },
  'parts-rack': { near: ['assembly', 'machining', 'storage'], note: 'Parts racks beside the stations they feed.' },
  bin: { near: ['machining', 'fabrication'], group: 'single', note: 'Swarf and scrap bins beside the machines.' },
  pallet: { group: 'grid', note: 'Pallets in a grid in the loading area near gates.' },
  forklift: { zones: ['loading'], group: 'row', note: 'Parked in the loading area by its charger, off walkways.' },
  agv: { zones: ['loading'], group: 'row', note: 'Parked at its charging spot, off walkways.' },
  welder: { near: ['fabrication'], orient: 'free', group: 'single', note: 'Beside the welding table it serves.' },
  'welding-table': { group: 'row', note: 'Welding tables together behind a screen.' },
  desk: { group: 'grid', note: 'Desks in rooms near the entrance, away from noise.' },
  robot: { group: 'single', note: 'Robot cell with full reach clearance.' },
  person: { near: ['assembly', 'machining', 'product'], zones: ['work'], clearance: C(0.3, 0.3, 0.3), orient: 'free', group: 'single', note: 'At the station they work.' },
  compressor: { note: 'Compressor and receiver together in the plant room or along an outer wall.' },
  tank: { near: ['utility'], note: 'Receiver tank next to the compressor.' },
  cabinet: { note: 'Cabinets beside the station they serve, back to a wall.' },
};

/** Resolve a rule key: asset id, asset name, role, category or item. */
function resolveAsset(x: string | AssetDef | Pick<Item, 'assetId' | 'name'>, library: AssetDef[]): { asset?: AssetDef; role: Role; key?: string } {
  if (typeof x !== 'string') {
    if ('assetId' in x) return { asset: getAsset(x.assetId, library), role: roleOf(x, library), key: x.assetId };
    return { asset: x, role: roleOfAsset(x).role, key: x.id };
  }
  const k = x.trim();
  const low = k.toLowerCase();
  if ((ROLES as readonly string[]).includes(low)) return { role: low as Role };
  if (CATEGORY_ROLE[low as Category]) return { role: CATEGORY_ROLE[low as Category] };
  const exact = getAsset(k, library) ?? catalogueEntries().find(a => a.id === k || a.name.toLowerCase() === low);
  if (exact) return { asset: exact, role: roleOfAsset(exact).role, key: exact.id };
  // A free name such as "Quality station": its words decide, else the closest catalogue entry.
  for (const [re, role] of NAME_ROLE) if (re.test(low)) return { role };
  const asset = findAsset(k, library);
  if (asset) return { asset, role: roleOfAsset(asset).role, key: asset.id };
  return { role: 'marker' };
}

/** Placement knowledge for an asset, item, role or category. Catalogue clearance wins when the asset has one. */
export function rules(assetOrKind: string | AssetDef | Pick<Item, 'assetId' | 'name'>, library: AssetDef[] = []): PlacementRule {
  const r = resolveAsset(assetOrKind, library);
  const base: Base = { ...ROLE_RULES[r.role] };
  const extra = r.key ? ASSET_RULES[r.key] : undefined;
  const merged: Base = { ...base, ...(extra ?? {}) };
  const ac = r.asset?.clearance;
  if (ac && !isSiteAsset(r.asset!) && (ac.front || ac.back || ac.left || ac.right) && !extra?.clearance) merged.clearance = { ...ac };
  return { role: r.role, for: ROLE_FOR[r.role], ...merged };
}

// ================================================================ helpers

const r1 = (v: number) => (Math.round(v * 10) / 10).toFixed(1).replace(/\.0$/, '').replace(/^-0$/, '0');
/** Short metres: 0.5 -> ".5", 1.0 -> "1". */
const sm = (v: number) => r1(v).replace(/^0\./, '.');
const norm360 = (r: number) => ((Math.round(r) % 360) + 360) % 360;
const tagOf = (i: Pick<Item, 'label' | 'name'>) => i.label || i.name;
const cap = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, Math.max(0, n - 1)).trimEnd()}…`);
type Box = { x0: number; y0: number; x1: number; y1: number };
const touch = (a: Box, b: Box) => a.x0 < b.x1 - 1e-9 && b.x0 < a.x1 - 1e-9 && a.y0 < b.y1 - 1e-9 && b.y0 < a.y1 - 1e-9;
const boxGap = (a: Box, b: Box) => Math.hypot(Math.max(0, a.x0 - b.x1, b.x0 - a.x1), Math.max(0, a.y0 - b.y1, b.y0 - a.y1));
const centroid = (pts: Vec2[]): Vec2 => ({ x: pts.reduce((s, p) => s + p.x, 0) / pts.length, y: pts.reduce((s, p) => s + p.y, 0) / pts.length });
const OVERHEAD = 2.1;
const OPENING_DEPTH: Record<Opening['kind'], number> = { door: 1.0, emergency: 1.5, gate: 2.0 };

function natural(a: string, b: string) { return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }); }

function wallRect(a: Vec2, b: Vec2, t: number): Vec2[] {
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const nx = (-(b.y - a.y) / len) * (t / 2), ny = ((b.x - a.x) / len) * (t / 2);
  return [{ x: a.x + nx, y: a.y + ny }, { x: b.x + nx, y: b.y + ny }, { x: b.x - nx, y: b.y - ny }, { x: a.x - nx, y: a.y - ny }];
}

/** Access zone: footprint grown by the clearance on each side. */
function accessZone(it: Pick<Item, 'position' | 'rotation' | 'size'>, c: Clearance): Vec2[] {
  const hw = it.size.w / 2, hd = it.size.d / 2;
  return [toPlan(it, -hw - c.left, -hd - c.back), toPlan(it, hw + c.right, -hd - c.back), toPlan(it, hw + c.right, hd + c.front), toPlan(it, -hw - c.left, hd + c.front)];
}

const OVERLAY: Set<ZoneKind> = new Set(['safety', 'corridor', 'keepout']);

/** Zones whose polygon holds the item's centre: the primary (smallest non-overlay) zone and overlays. */
const AREA = new WeakMap<Vec2[], number>();
const areaOf = (poly: Vec2[]) => { let a = AREA.get(poly); if (a === undefined) { a = polygonArea(poly); AREA.set(poly, a); } return a; };

export function zonesOf(p: Pick<Project, 'zones'>, at: Vec2): { primary?: Zone; overlays: Zone[] } {
  const hits = p.zones.filter(z => z.polygon.length >= 3 && pointInPoly(at, z.polygon));
  const sorted = hits.length > 1 ? hits.sort((a, b) => areaOf(a.polygon) - areaOf(b.polygon) || natural(a.name, b.name)) : hits;
  const primary = sorted.find(z => !OVERLAY.has(z.kind)) ?? sorted[0];
  return { primary, overlays: sorted.filter(z => z !== primary) };
}

/** Flow neighbours of every item: which items feed it and which it feeds, over all flows. */
export function flowLinks(p: Pick<Project, 'flows'>): Map<string, { from: Set<string>; to: Set<string> }> {
  const out = new Map<string, { from: Set<string>; to: Set<string> }>();
  const get = (id: string) => { let v = out.get(id); if (!v) { v = { from: new Set(), to: new Set() }; out.set(id, v); } return v; };
  for (const f of p.flows) {
    for (let k = 0; k < f.steps.length; k++) {
      const cur = f.steps[k].itemId;
      get(cur);
      if (k > 0 && f.steps[k - 1].itemId !== cur) get(cur).from.add(f.steps[k - 1].itemId);
      if (k < f.steps.length - 1 && f.steps[k + 1].itemId !== cur) get(cur).to.add(f.steps[k + 1].itemId);
    }
  }
  return out;
}

const SIDE = (o: Opening, W: number, D: number) => {
  const m = { x: (o.a.x + o.b.x) / 2, y: (o.a.y + o.b.y) / 2 };
  const d = [[m.y, 'N'], [D - m.y, 'S'], [m.x, 'W'], [W - m.x, 'E']] as [number, string][];
  return d.sort((a, b) => a[0] - b[0])[0][1];
};

// ================================================================ describe

export interface Analysis { statuses?: Map<string, ItemStatus>; bottleneckId?: string | null }

export interface DescribeOpts {
  /** 'building' (default unless the project has no hall) or 'site'. */
  scope?: 'building' | 'site';
  /** Only this zone (id or name). */
  zone?: string;
  /** Character budget. Big halls switch to per-zone summaries to stay inside it. Default 3000. */
  budget?: number;
  /** Precomputed analysis to skip recomputing it. */
  analysis?: Analysis;
}
export type Place = 'building' | 'site' | DescribeOpts;

export const DESCRIBE_BUDGET = 3000;

interface Row {
  item: Item; role: Role; zone?: Zone; overlays: Zone[]; line: [string, string, string]; notable: boolean; status: string;
}
type Level = 0 | 1 | 2 | 3 | 4;
const LEVEL_HEAD: Record<Level, string> = {
  0: 'Items: tag name|cat/role|x,y rot|WxD c front,back,side|flows|+overlay|status',
  1: 'Items: tag name|role|x,y rot|WxD|flows|status',
  2: 'Items: tag name|role|x,y rot|status',
  3: 'Zones with item counts; notable items marked !',
  4: 'Zones with item counts',
};
/** Notable items listed per zone and in total in the summary levels. */
const NOTABLE_PER_ZONE = 3, NOTABLE_MAX = 12;

/** Status words for an item: non-ok checks, utilisation from flows, bottleneck flag. Empty when unremarkable. */
function statusText(p: Project, it: Item, st: ItemStatus | undefined, bnId: string | null | undefined): string {
  const out: string[] = [];
  if (st && st.status !== 'ok') out.push(`${st.status}(${st.reasons.join(',')})`);
  const load = stationLoad(p, it.id);
  if (load) out.push(`u${Math.round(load.utilisation * 100)}%`);
  if (bnId === it.id) out.push('bottleneck');
  return out.join(' ');
}

function clearanceText(c: Clearance): string {
  const v = [c.front, c.back, c.left, c.right];
  if (v.every(x => x === 0)) return '';
  if (v.every(x => Math.abs(x - v[0]) < 1e-6)) return ` c${sm(v[0])}`;
  if (Math.abs(c.left - c.right) < 1e-6) return ` c${sm(c.front)},${sm(c.back)},${sm(c.left)}`;
  return ` c${v.map(sm).join(',')}`;
}

/** Text of every instance in the active building (or the site), budgeted for a fast model's prompt. */
export function describe(p: Project, place?: Place): string {
  const o: DescribeOpts = typeof place === 'string' ? { scope: place } : (place ?? {});
  const budget = Math.max(400, o.budget ?? DESCRIBE_BUDGET);
  if (o.scope === 'site') return describeSite(p, budget);
  return describeBuilding(p, o, budget);
}

function describeBuilding(p: Project, o: DescribeOpts, budget: number): string {
  const W = p.hall.width, D = p.hall.depth;
  const statuses = o.analysis?.statuses ?? allStatuses(p, findConflicts(p));
  const bnId = o.analysis?.bottleneckId !== undefined ? o.analysis.bottleneckId : bottleneck(p)?.itemId ?? null;
  const links = flowLinks(p);
  const byId = new Map(p.items.map(i => [i.id, i]));
  const tag = (id: string) => { const it = byId.get(id); return it ? tagOf(it) : '?'; };
  const b = activeBuilding(p);

  const onlyZone = o.zone ? p.zones.find(z => z.id === o.zone || z.name.toLowerCase() === o.zone!.toLowerCase()) : undefined;

  const head: string[] = [];
  head.push(`Building ${b?.name ?? p.name}${b ? ` (${b.kind}, for ${ROLE_FOR[BUILDING_ROLE[b.kind]]})` : ''}. Hall ${r1(W)}x${r1(D)}x${r1(p.hall.height)} m; x right, y down, metres; rotation deg CCW, front = local +y (r0 faces +y).`);
  const decks = decksOf(p.hall);
  if (decks.count > 1) {
    const per = Array.from({ length: decks.count }, () => 0);
    for (const it of p.items) per[decks.of(it)]++;
    head.push(`${decks.count} decks ${r1(decks.height)} m apart, deck k floor at z=${r1(decks.height)}(k-1); items per deck ${per.join(',')}.`);
  }
  if (p.hall.openings.length) {
    const ops = [...p.hall.openings].sort((a, c) => natural(a.name, c.name) || a.a.x - c.a.x || a.a.y - c.a.y).map(op => `${op.name} ${op.kind} ${SIDE(op, W, D)} ${r1((op.a.x + op.b.x) / 2)},${r1((op.a.y + op.b.y) / 2)}`);
    head.push(`Openings: ${ops.join('; ')}.`);
  }
  if (p.flows.length) {
    head.push(`Flows: ${[...p.flows].sort((a, c) => natural(a.name, c.name)).map(f => `${f.name} ${f.batchesPerDay}/day ${f.steps.map(s => tag(s.itemId)).join('>')}`).join('; ')}.`);
  }

  // Rows per item.
  const rows: Row[] = [];
  for (const it of p.items) {
    const { primary, overlays } = zonesOf(p, it.position);
    if (onlyZone && primary !== onlyZone && !overlays.includes(onlyZone)) continue;
    const role = roleOf(it, p.library);
    const asset = getAsset(it.assetId, p.library);
    const cat = asset?.category ?? 'generic';
    const st = statuses.get(it.id);
    const status = statusText(p, it, st, bnId);
    const fl = links.get(it.id);
    const tags = (ids: Set<string>) => [...ids].map(tag).sort(natural).join(',');
    const flows = fl ? [fl.from.size ? `in ${tags(fl.from)}` : '', fl.to.size ? `out ${tags(fl.to)}` : ''].filter(Boolean).join(' ') : '';
    const rot = norm360(it.rotation) ? ` r${norm360(it.rotation)}` : '';
    const elev = it.elevation >= 0.05 ? ` z${r1(it.elevation)}` : '';
    const over = overlays.filter(z => z.kind === 'safety' || z.kind === 'keepout').map(z => `+${z.name}`).join(' ');
    const kind = cat === role ? role : `${cat}/${role}`;
    const id = `${tagOf(it)} ${it.name}`;
    const geo = `${r1(it.position.x)},${r1(it.position.y)}${rot}${elev}|${r1(it.size.w)}x${r1(it.size.d)}`;
    const full = `${id}|${kind}|${geo}${clearanceText(defaultClearance(it, p.library))}${flows ? `|${flows}` : ''}${over ? `|${over}` : ''}${status ? `|${status}` : ''}`;
    const mid = `${id}|${role}|${geo}${flows ? `|${flows}` : ''}${status ? `|${status}` : ''}`;
    const short = `${id}|${role}|${r1(it.position.x)},${r1(it.position.y)}${rot}${status ? `|${status}` : ''}`;
    rows.push({ item: it, role, zone: primary, overlays, line: [full, mid, short], notable: !!st && st.status !== 'ok' || bnId === it.id, status });
  }
  rows.sort((a, c) => natural(tagOf(a.item), tagOf(c.item)));

  // Group rows by primary zone, zones in name order, unzoned last.
  const zones = (onlyZone ? [onlyZone] : [...p.zones].sort((a, c) => natural(a.name, c.name)));
  const zoneHead = (z: Zone) => {
    const bb = bounds(z.polygon);
    const area = polygonArea(z.polygon);
    const inside = rows.filter(r => r.zone === z);
    const used = inside.reduce((s, r) => s + (r.item.elevation < OVERHEAD ? r.item.size.w * r.item.size.d : 0), 0);
    let extra = '';
    if (z.kind === 'corridor') { const cw = corridorWidth(p, z); extra = ` min ${r1(cw.min)}/${r1(cw.required)} m${cw.ok ? '' : ' TOO NARROW'}`; }
    else if (!OVERLAY.has(z.kind)) extra = ` free~${Math.max(0, Math.round(area - used))}m²`;
    return `[${z.name}] ${z.kind}${z.hard ? ' hard' : ''} ${r1(bb.x0)},${r1(bb.y0)}..${r1(bb.x1)},${r1(bb.y1)} ${Math.round(area)}m²${extra}`;
  };

  const render = (level: Level): string => {
    const out = [...head];
    out.push(LEVEL_HEAD[level]);
    let notable = 0, hidden = 0;
    const block = (title: string, list: Row[]) => {
      out.push(title);
      if (level < 3) { for (const r of list) out.push(r.line[level as 0 | 1 | 2]); return; }
      // Summary: counts by name and role with tags, then notable items in full.
      const groups = new Map<string, Row[]>();
      for (const r of list) {
        const base = r.item.name.split('·')[0].replace(/\([^)]*\)/g, '').replace(/\s*\d+\s*$/, '').trim() || r.item.name;
        const key = `${base}|${r.role}`;
        groups.set(key, [...(groups.get(key) ?? []), r]);
      }
      const parts = [...groups].sort((a, c) => c[1].length - a[1].length || natural(a[0], c[0])).map(([k, rs]) => {
        const [name, role] = k.split('|');
        const tags = rs.map(r => tagOf(r.item));
        const t = tags.length > 3 ? `${tags[0]}-${tags[tags.length - 1]}` : tags.join(',');
        return `${name} ${rs.length} ${role} ${t}`;
      });
      if (parts.length) out.push(` ${parts.join('; ')}`);
      if (level === 4) { hidden += list.filter(r => r.notable).length; return; }
      // Bottleneck first, then blocked, then tight.
      const rank = (r: Row) => (r.item.id === bnId ? 0 : r.status.startsWith('blocked') ? 1 : 2);
      const marks = list.filter(r => r.notable).sort((a, c) => rank(a) - rank(c));
      marks.forEach((r, k) => {
        if (k < NOTABLE_PER_ZONE && notable < NOTABLE_MAX) { out.push(` ! ${r.line[2]}`); notable++; } else hidden++;
      });
    };
    for (const z of zones) {
      const list = rows.filter(r => r.zone === z);
      if (!list.length && level >= 3 && OVERLAY.has(z.kind) && z.kind !== 'corridor') continue;
      block(zoneHead(z), list);
    }
    const loose = rows.filter(r => !r.zone || !zones.includes(r.zone));
    if (loose.length && !onlyZone) block('[No zone]', loose);
    if (hidden) out.push(`+${hidden} more items with warnings.`);
    if (!rows.length) out.push('No items.');
    return out.join('\n');
  };

  let s = '';
  for (const level of [0, 1, 2, 3, 4] as const) {
    s = render(level);
    if (s.length <= budget) return s;
  }
  return cap(s, budget);
}

function describeSite(p: Project, budget: number): string {
  const out: string[] = [];
  out.push(`Site ${r1(p.site.width)}x${r1(p.site.depth)} m; x east, y south.${p.site.location ? ` ${p.site.location.name}.` : ''}`);
  const bs = resolvedBuildings(p);
  out.push('Buildings: name|kind/for|centre x,y rot|WxD|items|doors');
  for (const b of [...bs].sort((a, c) => natural(a.name, c.name)) as Building[]) {
    const w = b.doc.hall.width, d = b.doc.hall.depth;
    const q = norm360(b.rotation) % 180 === 90;
    const c = b.rotation % 360 === 0 ? { x: b.origin.x + w / 2, y: b.origin.y + d / 2 } : centroidOfBuilding(b);
    const ex = q ? `${r1(d)}x${r1(w)}` : `${r1(w)}x${r1(d)}`;
    const roles = new Map<Role, number>();
    for (const it of b.doc.items) { const r = roleOf(it, p.library); roles.set(r, (roles.get(r) ?? 0) + 1); }
    const top = [...roles].sort((a, c) => c[1] - a[1]).slice(0, 3).map(([r, n]) => `${r} ${n}`).join(', ');
    const decks = decksOf(b.doc.hall).count;
    out.push(`${b.name}${b.id === p.activeBuildingId ? ' (open)' : ''}|${b.kind}/${BUILDING_ROLE[b.kind]}|${r1(c.x)},${r1(c.y)}${norm360(b.rotation) ? ` r${norm360(b.rotation)}` : ''}|${ex}${decks > 1 ? ` ${decks} decks` : ''}|${b.doc.items.length}${top ? ` (${top})` : ''}|${b.doc.hall.openings.length}`);
  }
  // Named elements one by one; unnamed trees and lawns as counts.
  const unnamed = new Map<string, number>();
  for (const e of p.site.elements) if (!e.name) unnamed.set(e.kind, (unnamed.get(e.kind) ?? 0) + 1);
  const els = p.site.elements.filter(e => e.name || (unnamed.get(e.kind) ?? 0) <= 2).map(e => {
    const name = e.name ? `${e.name} ` : '';
    if (e.position) return `${name}${e.kind} ${r1(e.position.x)},${r1(e.position.y)}`;
    const pts = e.polygon ?? e.path ?? [];
    if (!pts.length) return `${name}${e.kind}`;
    const bb = bounds(pts);
    return `${name}${e.kind} ${r1(bb.x0)},${r1(bb.y0)}..${r1(bb.x1)},${r1(bb.y1)}${e.width ? ` w${r1(e.width)}` : ''}`;
  });
  for (const [k, n] of unnamed) if (n > 2) els.push(`${k} x${n}`);
  if (els.length) out.push(`Outdoor: ${els.join('; ')}.`);
  if (p.site.flows.length) {
    const stop = (s: Project['site']['flows'][number]['stops'][number]) => s.label
      ?? (s.buildingId ? bs.find(x => x.id === s.buildingId)?.name : undefined)
      ?? (s.elementId ? p.site.elements.find(x => x.id === s.elementId)?.name ?? s.elementId : undefined)
      ?? (s.point ? `${r1(s.point.x)},${r1(s.point.y)}` : '?');
    out.push(`Site flows: ${[...p.site.flows].sort((a, c) => natural(a.name, c.name)).map(f => `${f.name} ${f.mover} ${f.tripsPerDay}/day ${f.stops.map(stop).join('>')}`).join('; ')}.`);
  }
  return cap(out.join('\n'), budget);
}

function centroidOfBuilding(b: Building): Vec2 {
  const w = b.doc.hall.width, d = b.doc.hall.depth;
  const r = norm360(b.rotation);
  const corners = rect(0, 0, w, d).map(pt => {
    switch (r) {
      case 90: return { x: b.origin.x + pt.y, y: b.origin.y - pt.x };
      case 180: return { x: b.origin.x - pt.x, y: b.origin.y - pt.y };
      case 270: return { x: b.origin.x - pt.y, y: b.origin.y + pt.x };
      default: return { x: b.origin.x + pt.x, y: b.origin.y + pt.y };
    }
  });
  return centroid(corners);
}

// ================================================================ suggestSpots

export interface Pose { x: number; y: number; rotation: number }
export type Pattern = 'auto' | 'single' | 'row' | 'grid' | 'wall' | 'free';

export interface SpotOpts {
  /** Item tag/label/name, zone name or id, opening name, or a plan point. */
  near?: string | Vec2;
  /** Every copy must stand in this zone (name or id). */
  zone?: string;
  /** How several copies are laid out; 'auto' follows the kind's rules. */
  pattern?: Pattern;
  /** Fixed rotation in degrees. */
  rotation?: number;
  /** How many alternatives to return (default 3). */
  limit?: number;
  /** Search grid in metres (default from the hall size). */
  step?: number;
  /** Item ids to ignore as obstacles (the item being moved). */
  exclude?: string[];
  /** Extra metres between copies. */
  gap?: number;
  /** Size override (resized assets). */
  size?: Size3;
}

export interface Suggestion {
  poses: Pose[];
  pattern: Exclude<Pattern, 'auto'>;
  /** 1..100, higher is better. */
  score: number;
  /** Zone of the first pose. */
  zone?: string;
  /** Short reasons, e.g. "near A3, in Assembly, back to wall". */
  why: string;
}

type AssetArg = string | AssetDef | (Pick<Item, 'assetId' | 'name' | 'size'> & Partial<Pick<Item, 'id'>>);

interface Obs { id: string; label: string; role: Role; fp: Vec2[]; bb: Box; cl: Vec2[]; clb: Box }
interface Area { name: string; poly: Vec2[]; bb: Box }
interface Region extends Area { kind?: ZoneKind }
interface Grid { nx: number; ny: number; cells: number[][]; mark: Uint32Array; stamp: number }
interface Ctx {
  p: Project; W: number; D: number;
  walls: Area[]; segs: { a: Vec2; b: Vec2; thickness: number }[]; hard: Region[]; openings: (Area & { kind: Opening['kind'] })[];
  obs: Obs[]; zones: Region[]; corridors: Region[];
  endIds: Set<string>;
  /** Last stations of the flows. */
  ends: Obs[];
  /** Zones (by name) holding items of each role. */
  roleZones: Map<Role, Set<string>>;
  /** Obstacles by role. */
  byRole: Map<Role, Obs[]>;
  /** Obstacles bucketed on a coarse grid by footprint and access box, so a probe only looks at its neighbours. */
  grid: Grid;
  /** Zones under each probed centre. */
  zoneAt: Map<string, { primary?: Zone; overlays: Zone[] }>;
}

const CELL = 2;
const ci = (v: number, n: number) => Math.max(0, Math.min(n - 1, Math.floor(v / CELL)));
const union = (a: Box, b: Box): Box => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) });

function buildGrid(obs: Obs[], W: number, D: number): Grid {
  const nx = Math.max(1, Math.ceil(W / CELL)), ny = Math.max(1, Math.ceil(D / CELL));
  const cells: number[][] = Array.from({ length: nx * ny }, () => []);
  obs.forEach((o, k) => {
    const bx = union(o.bb, o.clb);
    for (let j = ci(bx.y0, ny); j <= ci(bx.y1, ny); j++) for (let i = ci(bx.x0, nx); i <= ci(bx.x1, nx); i++) cells[j * nx + i].push(k);
  });
  return { nx, ny, cells, mark: new Uint32Array(obs.length), stamp: 0 };
}

/** Calls `fn` once on every obstacle whose boxes may meet `bx`; stops early when it returns true. */
function eachNear(ctx: Ctx, bx: Box, fn: (o: Obs) => boolean | void): boolean {
  const g = ctx.grid;
  g.stamp = (g.stamp + 1) >>> 0;
  if (g.stamp === 0) { g.mark.fill(0); g.stamp = 1; }
  const x0 = ci(bx.x0, g.nx), x1 = ci(bx.x1, g.nx), y0 = ci(bx.y0, g.ny), y1 = ci(bx.y1, g.ny);
  for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) {
    for (const k of g.cells[j * g.nx + i]) {
      if (g.mark[k] === g.stamp) continue;
      g.mark[k] = g.stamp;
      if (fn(ctx.obs[k])) return true;
    }
  }
  return false;
}

function zoneAt(ctx: Ctx, at: Vec2) {
  const key = `${at.x},${at.y}`;
  let z = ctx.zoneAt.get(key);
  if (!z) {
    if (ctx.zoneAt.size > 50000) ctx.zoneAt.clear();
    z = zonesOf(ctx.p, at);
    ctx.zoneAt.set(key, z);
  }
  return z;
}

function buildCtx(p: Project, exclude: Set<string>): Ctx {
  const walls = p.hall.walls.map(w => { const poly = wallRect(w.a, w.b, w.thickness); return { name: 'wall', poly, bb: bounds(poly) }; });
  const hard = p.zones.filter(z => z.kind === 'corridor' || z.kind === 'keepout' || z.hard).map(z => ({ name: z.name, poly: z.polygon, bb: bounds(z.polygon), kind: z.kind }));
  const openings = p.hall.openings.map(o => { const poly = wallRect(o.a, o.b, (OPENING_DEPTH[o.kind] ?? 1) * 2); return { name: o.name, poly, bb: bounds(poly), kind: o.kind }; });
  const obs: Obs[] = p.items.filter(i => i.elevation < OVERHEAD && !exclude.has(i.id)).map(i => {
    const fp = footprint(i), cl = accessZone(i, defaultClearance(i, p.library));
    return { id: i.id, label: tagOf(i), role: roleOf(i, p.library), fp, bb: bounds(fp), cl, clb: bounds(cl) };
  });
  const zones = p.zones.filter(z => z.polygon.length >= 3).map(z => ({ name: z.name, poly: z.polygon, bb: bounds(z.polygon), kind: z.kind }));
  const corridors = zones.filter(z => z.kind === 'corridor');
  const endIds = new Set(p.flows.map(f => f.steps[f.steps.length - 1]?.itemId).filter(Boolean) as string[]);
  const roleZones = new Map<Role, Set<string>>();
  for (const i of p.items) {
    const z = zonesOf(p, i.position).primary;
    if (!z) continue;
    const r = roleOf(i, p.library);
    if (!roleZones.has(r)) roleZones.set(r, new Set());
    roleZones.get(r)!.add(z.name);
  }
  const byRole = new Map<Role, Obs[]>();
  for (const o of obs) { const l = byRole.get(o.role); if (l) l.push(o); else byRole.set(o.role, [o]); }
  const W = p.hall.width, D = p.hall.depth;
  return {
    byRole, p, W, D, walls, segs: p.hall.walls, hard, openings, obs, zones, corridors, endIds, ends: obs.filter(o => endIds.has(o.id)), roleZones,
    grid: buildGrid(obs, W, D), zoneAt: new Map(),
  };
}

// The hall's obstacles change only when the project does: reuse them across calls on the same revision.
type CtxEntry = { zones: Project['zones']; hall: Project['hall']; library: Project['library']; flows: Project['flows']; n: number; ex: string; ctx: Ctx };
const CTX = new WeakMap<Item[], CtxEntry[]>();
function ctxFor(p: Project, exclude: Set<string>): Ctx {
  const ex = [...exclude].sort().join('|');
  const list = CTX.get(p.items) ?? [];
  const hit = list.find(e => e.ex === ex && e.n === p.items.length && e.zones === p.zones && e.hall === p.hall && e.library === p.library && e.flows === p.flows);
  if (hit) { hit.ctx.p = p; return hit.ctx; }
  const ctx = buildCtx(p, exclude);
  list.unshift({ zones: p.zones, hall: p.hall, library: p.library, flows: p.flows, n: p.items.length, ex, ctx });
  if (list.length > 4) list.pop();
  CTX.set(p.items, list);
  return ctx;
}

interface Body { fp: Vec2[]; bb: Box; cl: Vec2[]; clb: Box }
function body(pose: Pose, size: Size3, c: Clearance): Body {
  const it = { position: { x: pose.x, y: pose.y }, rotation: pose.rotation, size };
  const fp = footprint(it), cl = accessZone(it, c);
  return { fp, bb: bounds(fp), cl, clb: bounds(cl) };
}
/** Body maker with the footprint worked out once per rotation and shifted to each pose. */
function shaper(size: Size3, c: Clearance): (pose: Pose) => Body {
  const memo = new Map<number, Body>();
  const mv = (pts: Vec2[], x: number, y: number) => pts.map(q => ({ x: q.x + x, y: q.y + y }));
  const mb = (b: Box, x: number, y: number) => ({ x0: b.x0 + x, y0: b.y0 + y, x1: b.x1 + x, y1: b.y1 + y });
  return pose => {
    let s = memo.get(pose.rotation);
    if (!s) { s = body({ x: 0, y: 0, rotation: pose.rotation }, size, c); memo.set(pose.rotation, s); }
    return { fp: mv(s.fp, pose.x, pose.y), bb: mb(s.bb, pose.x, pose.y), cl: mv(s.cl, pose.x, pose.y), clb: mb(s.clb, pose.x, pose.y) };
  };
}

const clipArea = (a: Box, b: Box) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));

/** Legality against the hall alone: -1 when illegal, else the access overlap (m²) with existing equipment. */
function probe(ctx: Ctx, b: Body, inZone?: Region): number {
  const e = 1e-6;
  if (b.bb.x0 < -e || b.bb.y0 < -e || b.bb.x1 > ctx.W + e || b.bb.y1 > ctx.D + e) return -1;
  for (const w of ctx.walls) if (touch(b.bb, w.bb) && polysOverlap(b.fp, w.poly)) return -1;
  for (const o of ctx.openings) if (touch(b.bb, o.bb) && polysOverlap(b.fp, o.poly)) return -1;
  for (const z of ctx.hard) {
    if (!touch(b.clb, z.bb)) continue;
    if (polysOverlap(b.fp, z.poly) || polysOverlap(b.cl, z.poly)) return -1;
  }
  if (inZone && !b.fp.every(pt => pointInPoly(pt, inZone.poly) || onEdge(pt, inZone.poly))) return -1;
  let pen = 0;
  const hit = eachNear(ctx, union(b.bb, b.clb), o => {
    if (touch(b.bb, o.bb) && polysOverlap(b.fp, o.fp)) return true;
    if (touch(b.clb, o.bb)) { const a = clipArea(b.clb, o.bb); if (a > 0 && polysOverlap(b.cl, o.fp)) pen += a; }
    if (touch(b.bb, o.clb) && polysOverlap(b.fp, o.cl)) pen += clipArea(b.bb, o.clb);
    return false;
  });
  return hit ? -1 : pen;
}
const outside = (ctx: Ctx, b: Body) => Math.max(0, -b.clb.x0) + Math.max(0, -b.clb.y0) + Math.max(0, b.clb.x1 - ctx.W) + Math.max(0, b.clb.y1 - ctx.D);
const hitsAny = (b: Body, extra: Body[]) => extra.some(o => touch(b.bb, o.bb) && polysOverlap(b.fp, o.fp));

/** Hard legality; returns access overlap (m², soft) or -1 when illegal. Strict also refuses shared access space. */
function check(ctx: Ctx, b: Body, extra: Body[], inZone: Region | undefined, strict: boolean): number {
  const pen = probe(ctx, b, inZone);
  if (pen < 0 || hitsAny(b, extra) || (strict && pen > 0.05)) return -1;
  return pen + outside(ctx, b) * 0.5;
}
/** On the polygon's outline (within 1 mm): corners touching a zone edge still count as inside. */
function onEdge(pt: Vec2, poly: Vec2[]): boolean {
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const dx = b.x - a.x, dy = b.y - a.y, L = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / L));
    if (Math.hypot(a.x + t * dx - pt.x, a.y + t * dy - pt.y) < 1e-3) return true;
  }
  return false;
}

interface Target { name: string; bb: Box; zone?: Region }

/** Zone region by exact name (any case) or id. */
function zoneRegion(ctx: Ctx, key: string): Region | undefined {
  const q = key.trim().toLowerCase();
  const byName = ctx.zones.find(r => r.name.toLowerCase() === q);
  if (byName) return byName;
  const z = ctx.p.zones.find(x => x.id === key);
  return z ? ctx.zones.find(r => r.name === z.name) : undefined;
}
function findTarget(ctx: Ctx, near: string | Vec2 | undefined): Target | undefined {
  if (!near) return undefined;
  if (typeof near !== 'string') return { name: `${r1(near.x)},${r1(near.y)}`, bb: { x0: near.x, y0: near.y, x1: near.x, y1: near.y } };
  const q = near.trim().toLowerCase();
  const it = ctx.p.items.find(i => i.label.toLowerCase() === q || i.id === near) ?? ctx.p.items.find(i => i.name.toLowerCase() === q)
    ?? ctx.p.items.find(i => i.name.toLowerCase().includes(q));
  if (it) return { name: tagOf(it), bb: bounds(footprint(it)) };
  const z = zoneRegion(ctx, near) ?? ctx.zones.find(r => r.name.toLowerCase().includes(q));
  if (z) return { name: z.name, bb: z.bb, zone: z };
  const o = ctx.openings.find(r => r.name.toLowerCase() === q) ?? ctx.openings.find(r => r.name.toLowerCase().includes(q));
  if (o) return { name: o.name, bb: o.bb };
  // A role or kind word ("storage", "assembly"): the nearest items of that role act as the target.
  const role = (ROLES as readonly string[]).includes(q) ? q as Role : undefined;
  if (role) {
    const hits = ctx.obs.filter(x => x.role === role);
    if (hits.length) return { name: role, bb: hits.reduce((a, h) => ({ x0: Math.min(a.x0, h.bb.x0), y0: Math.min(a.y0, h.bb.y0), x1: Math.max(a.x1, h.bb.x1), y1: Math.max(a.y1, h.bb.y1) }), hits[0].bb) };
  }
  return undefined;
}

interface Scored { pose: Pose; b: Body; cost: number; why: string[] }

/** Soft cost of a pose from the rules: near roles and target, zones, openings, walls, aisles, stage. */
function costOf(ctx: Ctx, rule: PlacementRule, b: Body, pose: Pose, target: Target | undefined, pen: number): { cost: number; why: string[] } {
  let cost = pen * 4;
  const why: string[] = [];
  const centre = { x: pose.x, y: pose.y };
  if (target) {
    const g = boxGap(b.bb, target.bb);
    cost += g * 2;
    if (target.zone && pointInPoly(centre, target.zone.poly)) why.push(`in ${target.name}`);
    else why.push(g < 0.6 ? `beside ${target.name}` : `${r1(g)} m from ${target.name}`);
  }
  // Roles it belongs near.
  const weights = [1, 0.6, 0.4, 0.25];
  let nearD = Infinity, nearLabel = '';
  rule.near.forEach((role, k) => {
    let d = Infinity, label = '';
    for (const o of ctx.byRole.get(role) ?? []) { const g = boxGap(b.bb, o.bb); if (g < d) { d = g; label = o.label; } }
    if (d === Infinity) return;
    cost += (target ? 0.15 : 0.5) * (weights[k] ?? 0.2) * Math.min(d, 30);
    if (d < nearD) { nearD = d; nearLabel = label; }
  });
  if (!target && nearD < 3) why.push(`near ${nearLabel}`);
  // Keep away from roles that clash.
  for (const role of rule.awayFrom) for (const o of ctx.byRole.get(role) ?? []) {
    const g = boxGap(b.bb, o.bb);
    if (g < 4) cost += (4 - g) * 0.6;
  }
  // Zone kinds it belongs in.
  const zs = zoneAt(ctx, centre);
  const zoneName = zs.primary?.name;
  // Zones that already hold its kind (machines join the machining zone, not any work zone).
  const home = ctx.roleZones.get(rule.role);
  if (home?.size && !target && !(zoneName && home.has(zoneName))) cost += 3;
  if (rule.zones.length) {
    const inGood = [zs.primary, ...zs.overlays].some(z => z && rule.zones.includes(z.kind));
    if (!inGood) {
      let d = Infinity;
      for (const z of ctx.zones) if (z.kind && rule.zones.includes(z.kind)) d = Math.min(d, boxGap(b.bb, z.bb));
      cost += d === Infinity ? 0.5 : 2 + Math.min(d, 20) * 0.2;
    }
  }
  // Openings it belongs near.
  if (rule.openings.length) {
    let d = Infinity, name = '';
    for (const o of ctx.openings) if (rule.openings.includes(o.kind)) { const g = boxGap(b.bb, o.bb); if (g < d) { d = g; name = o.name; } }
    if (d !== Infinity) { cost += Math.min(d, 40) * 0.12; if (d < 4) why.push(`by ${name}`); }
  }
  // Orientation.
  const back = toPlan({ position: centre, rotation: pose.rotation }, 0, -1);
  const bx = back.x - pose.x, by = back.y - pose.y; // unit vector towards the back
  const wallGap = (dx: number, dy: number) => {
    let g = dx < -0.5 ? b.bb.x0 : dx > 0.5 ? ctx.W - b.bb.x1 : dy < -0.5 ? b.bb.y0 : ctx.D - b.bb.y1;
    // Room walls inside the hall count too: the back edge's midpoint to any wall running across the back direction.
    const half = (Math.abs(dx) > 0.5 ? (b.bb.x1 - b.bb.x0) : (b.bb.y1 - b.bb.y0)) / 2;
    const pt = { x: pose.x + dx * half, y: pose.y + dy * half };
    for (const w of ctx.segs) {
      const ux = w.b.x - w.a.x, uy = w.b.y - w.a.y, L = Math.hypot(ux, uy) || 1;
      if (Math.abs((ux * dx + uy * dy) / L) > 0.2) continue; // runs along the back direction, not across it
      const t = ((pt.x - w.a.x) * ux + (pt.y - w.a.y) * uy) / (L * L);
      if (t < 0 || t > 1) continue;
      const side = (pt.x - w.a.x) * dx + (pt.y - w.a.y) * dy; // wall must be behind the back edge
      if (side > 1e-6) continue;
      g = Math.min(g, Math.max(0, Math.abs((pt.x - w.a.x) * uy - (pt.y - w.a.y) * ux) / L - w.thickness / 2));
    }
    return g;
  };
  if (rule.orient === 'wall') {
    const g = wallGap(bx, by);
    cost += Math.min(g, 8) * 0.5;
    if (g < 0.6) why.push('back to wall');
  } else if (rule.orient === 'aisle' && ctx.corridors.length) {
    const front = { x: pose.x - bx * 2, y: pose.y - by * 2 };
    let d = Infinity;
    for (const z of ctx.corridors) d = Math.min(d, boxGap({ x0: front.x, y0: front.y, x1: front.x, y1: front.y }, z.bb));
    cost += Math.min(d, 10) * 0.3;
    if (d < 1.5) why.push('faces aisle');
  } else if (rule.orient === 'row') {
    let al = Infinity;
    for (const o of ctx.byRole.get(rule.role) ?? []) {
      const c = { x: (o.bb.x0 + o.bb.x1) / 2, y: (o.bb.y0 + o.bb.y1) / 2 };
      if (Math.hypot(c.x - pose.x, c.y - pose.y) > 30) continue;
      al = Math.min(al, Math.abs(c.x - pose.x), Math.abs(c.y - pose.y));
    }
    if (al !== Infinity) { cost += Math.min(al, 2); if (al < 0.2) why.push('in line'); }
  }
  // End of line: close to the last stations of the flows.
  if (rule.stage === 'end' && ctx.endIds.size) {
    let d = Infinity, label = '';
    for (const o of ctx.ends) { const g = boxGap(b.bb, o.bb); if (g < d) { d = g; label = o.label; } }
    if (d !== Infinity) { cost += Math.min(d, 30) * 0.3; if (d < 4 && !why.some(w => w.includes(label))) why.push(`after ${label}`); }
  }
  return { cost, why };
}

const scoreOf = (cost: number) => Math.max(1, Math.min(100, Math.round(100 / (1 + Math.max(0, cost) / 4))));

function resolveArg(p: Project, asset: AssetArg): { size: Size3; clearance: Clearance; rule: PlacementRule; selfId?: string } {
  if (typeof asset === 'string') {
    const def = getAsset(asset, p.library) ?? findAsset(asset, p.library);
    const rule = rules(def ?? asset, p.library);
    const size = def?.size ?? { w: 1, d: 1, h: 1 };
    return { size, clearance: maxClearance(rule.clearance, def ? defaultClearance(pseudoItem(def), p.library) : rule.clearance), rule };
  }
  if ('assetId' in asset) {
    const rule = rules(asset, p.library);
    const asItem = { ...pseudoItem(getAsset(asset.assetId, p.library) ?? { id: asset.assetId, name: asset.name, size: asset.size }), name: asset.name, size: asset.size };
    return { size: asset.size, clearance: maxClearance(rule.clearance, defaultClearance(asItem, p.library)), rule, selfId: asset.id };
  }
  const rule = rules(asset, p.library);
  return { size: asset.size, clearance: maxClearance(rule.clearance, defaultClearance(pseudoItem(asset), p.library)), rule };
}

function pseudoItem(a: Pick<AssetDef, 'id' | 'name' | 'size'>): Item {
  return { id: '__spot', assetId: a.id, label: '', name: a.name, position: { x: 0, y: 0 }, rotation: 0, elevation: 0, size: a.size, props: {}, provenance: { source: 'catalog' } };
}
const maxClearance = (a: Clearance, b: Clearance): Clearance => ({ front: Math.max(a.front, b.front), back: Math.max(a.back, b.back), left: Math.max(a.left, b.left), right: Math.max(a.right, b.right) });

/** One placement request: the hall, the asset and every grid pose already probed, shared by every pass and fallback. */
interface Run {
  p: Project; ctx: Ctx; rule: PlacementRule; clearance: Clearance; size: Size3; shape: (pose: Pose) => Body;
  opts: SpotOpts; target?: Target; inZone?: Region;
  /** Zone the caller wanted the copies in or near; a result elsewhere says so. */
  wanted?: string;
  /** Said first in every reason when the request had to be relaxed. */
  notes: string[];
  step: number; rotations: number[]; gap: number; limit: number;
  /** Probed grid poses by rotation and grid cell: body, access overlap (-1 illegal) and cost once legal. */
  memo: ({ pose: Pose; b: Body; pen: number; cost?: number; why?: string[] } | undefined)[];
  /** Grid size of the memo. */
  ni: number; nj: number;
  /** Sorted legal poses per search box and pass, reused by later passes and fallbacks. */
  lists: Map<string, Scored[]>;
}

function newRun(p: Project, asset: AssetArg, opts: SpotOpts, zone: string | undefined, base?: Run): Run | undefined {
  const arg = resolveArg(p, asset);
  const size = opts.size ?? arg.size;
  const ctx = base?.ctx ?? ctxFor(p, new Set([...(opts.exclude ?? []), ...(arg.selfId ? [arg.selfId] : [])]));
  if (ctx.W <= 0 || ctx.D <= 0) return undefined;
  const inZone = zone ? zoneRegion(ctx, zone) : undefined;
  if (zone && !inZone) return undefined;
  const target = base ? base.target : findTarget(ctx, opts.near);
  const wanted = base?.wanted ?? inZone?.name ?? (target ? target.zone?.name ?? zoneAt(ctx, { x: (target.bb.x0 + target.bb.x1) / 2, y: (target.bb.y0 + target.bb.y1) / 2 }).primary?.name : undefined);
  const step = opts.step ?? Math.max(0.25, Math.min(1, Math.sqrt(ctx.W * ctx.D) / 60));
  return {
    p, ctx, rule: arg.rule, clearance: arg.clearance, size, shape: base?.shape ?? shaper(size, arg.clearance), opts, target, inZone, wanted, notes: [],
    step, rotations: opts.rotation !== undefined ? [norm360(opts.rotation)] : [0, 90, 180, 270],
    gap: opts.gap ?? 0, limit: Math.max(1, opts.limit ?? 3),
    memo: [], ni: Math.floor(ctx.W / step) + 2, nj: Math.floor(ctx.D / step) + 2, lists: new Map(),
  };
}

/** Other zones that suit the kind, nearest the one asked for first. */
function otherZones(r: Run): Region[] {
  const want = r.inZone!;
  return r.ctx.zones
    .filter(z => z !== want && z.kind && !OVERLAY.has(z.kind) && (z.kind === want.kind || r.rule.zones.includes(z.kind)))
    .sort((a, b) => boxGap(a.bb, want.bb) - boxGap(b.bb, want.bb) || natural(a.name, b.name))
    .slice(0, 4);
}

/**
 * Legal, ranked placements for `count` copies of an asset (catalogue id or name, AssetDef, or an existing item to move).
 * Every pose stays inside the hall, off walls, doors, corridors, keep-outs and other equipment, with its access zone clear
 * of corridors. Copies are laid in a row, grid, along a wall, or freely, following the kind's rules unless `pattern` says.
 * A crowded hall relaxes the request step by step and says so in `why`: a wider search round the target, then other
 * zones of the same kind, then fewer copies ("2 of 3 fit").
 */
export function suggestSpots(p: Project, asset: AssetArg, count = 1, opts: SpotOpts = {}): Suggestion[] {
  const n = Math.max(1, Math.min(40, Math.floor(count)));
  const base = newRun(p, asset, opts, opts.zone);
  if (!base) return [];
  const out = layout(base, n);
  if (out.length) return out;
  // The zone asked for is full: the nearest zone that suits the kind.
  const alts: Run[] = [];
  if (base.inZone) {
    for (const z of otherZones(base)) {
      const r = newRun(p, asset, opts, z.name, base)!;
      r.notes.push(`no room in ${base.inZone.name}`);
      alts.push(r);
      const s = layout(r, n);
      if (s.length) return s;
    }
  }
  // Still no room for all of them: as many as fit, best first.
  for (let k = n - 1; k >= 1; k--) {
    for (const r of [base, ...alts]) {
      const s = layout(r, k);
      if (s.length) return s.map(x => ({ ...x, score: Math.max(1, Math.round(x.score * k / n)), why: `${k} of ${n} fit, ${x.why}` }));
    }
  }
  return [];
}

/** Clear access first, then shared access space; the kind's own pattern before a free grouping. */
function layout(r: Run, n: number): Suggestion[] {
  // Clear access first (a rack must not block a drill's operator), then the kind's own pattern before a free grouping.
  // A pattern the caller asked for wins over clear access: "a row of four" stays a row, sharing aisles if it must.
  const asked = !!r.opts.pattern && r.opts.pattern !== 'auto';
  const order = asked
    ? [[true, false], [false, false], [true, true], [false, true]] as const
    : [[true, false], [true, true], [false, false], [false, true]] as const;
  for (const [strict, fallback] of order) {
    if (fallback && n <= 1) continue;
    const out = spots(r, n, strict, fallback);
    if (out.length) return out;
  }
  return [];
}

function spots(r: Run, n: number, strict: boolean, fallback: boolean): Suggestion[] {
  const { p, ctx, rule, size, clearance, target, inZone, opts, step, rotations, gap, limit, memo, shape, ni, nj } = r;

  let pattern: Exclude<Pattern, 'auto'> = opts.pattern && opts.pattern !== 'auto' ? opts.pattern : 'single';
  if (n > 1 && (!opts.pattern || opts.pattern === 'auto' || opts.pattern === 'single')) {
    pattern = rule.orient === 'wall' && rule.group !== 'grid' ? 'wall'
      : rule.group === 'grid' && n >= 4 ? 'grid'
      : rule.group === 'row' || rule.group === 'grid' ? 'row' : 'free';
  }
  if (n === 1 && pattern !== 'wall') pattern = 'single';

  // Search box: around the target when there is one, else the zone or the hall.
  const box = (pad: number): Box => {
    const src = inZone?.bb ?? (target ? { x0: target.bb.x0 - pad, y0: target.bb.y0 - pad, x1: target.bb.x1 + pad, y1: target.bb.y1 + pad } : { x0: 0, y0: 0, x1: ctx.W, y1: ctx.D });
    return { x0: Math.max(0, src.x0), y0: Math.max(0, src.y0), x1: Math.min(ctx.W, src.x1), y1: Math.min(ctx.D, src.y1) };
  };

  // Every grid pose in the box, legal under this pass, cheapest first. Probes are memoised for the whole request.
  const singles = (bx: Box, extra: Body[] = []): Scored[] => {
    const lkey = extra.length ? '' : `${strict}|${bx.x0}|${bx.y0}|${bx.x1}|${bx.y1}`;
    const known = lkey ? r.lists.get(lkey) : undefined;
    if (known) return known;
    const out: Scored[] = [];
    for (let ri = 0; ri < rotations.length; ri++) {
      const rot = rotations[ri];
      const q = rot % 180 === 90;
      const hx = (q ? size.d : size.w) / 2, hy = (q ? size.w : size.d) / 2;
      const i0 = Math.ceil((bx.x0 + hx) / step - 1e-9), j0 = Math.ceil((bx.y0 + hy) / step - 1e-9);
      for (let i = i0; i * step <= bx.x1 - hx + 1e-9; i++) {
        for (let j = j0; j * step <= bx.y1 - hy + 1e-9; j++) {
          const key = (ri * ni + i) * nj + j;
          let m = memo[key];
          if (!m) {
            const pose = { x: +(i * step).toFixed(3), y: +(j * step).toFixed(3), rotation: rot };
            const b = shape(pose);
            m = { pose, b, pen: probe(ctx, b, inZone) };
            memo[key] = m;
          }
          if (m.pen < 0 || (strict && m.pen > 0.05)) continue;
          if (extra.length && hitsAny(m.b, extra)) continue;
          if (m.cost === undefined) { const c = costOf(ctx, rule, m.b, m.pose, target, m.pen + outside(ctx, m.b) * 0.5); m.cost = c.cost; m.why = c.why; }
          out.push({ pose: m.pose, b: m.b, cost: m.cost, why: m.why! });
        }
      }
    }
    out.sort((a, c) => a.cost - c.cost);
    if (lkey) r.lists.set(lkey, out);
    return out;
  };

  const results: Suggestion[] = [];
  let pad = 0, firstPad = 0;
  const diverse = (poses: Pose[]) => results.every(x => Math.hypot(x.poses[0].x - poses[0].x, x.poses[0].y - poses[0].y) >= 1.5 || x.poses[0].rotation !== poses[0].rotation && Math.hypot(x.poses[0].x - poses[0].x, x.poses[0].y - poses[0].y) >= 0.75);
  const push = (poses: Pose[], cost: number, why: string[], pat: Exclude<Pattern, 'auto'>) => {
    if (results.length >= limit || !diverse(poses)) return;
    const z = zoneAt(ctx, poses[0]).primary?.name;
    // What had to give comes first: the request as asked did not fit.
    const relaxed = [...r.notes];
    if (target && pad > firstPad) relaxed.push(`no room beside ${target.name}`);
    if (r.wanted && z && z !== r.wanted && (relaxed.length || inZone)) relaxed.push(`nearest room in ${z}`);
    const reasons = [...new Set([...relaxed, ...why.filter(Boolean).slice(0, 4)])];
    if (reasons.length === relaxed.length) reasons.push(z ? `free floor in ${z}` : 'free floor');
    if (!strict) reasons.push('shares access space');
    results.push({ poses, pattern: pat, score: scoreOf(cost / poses.length), zone: z, why: reasons.join(', ') });
  };

  const searchAll = (fn: (bx: Box) => void) => {
    // Widen the search when the neighbourhood of the target is full.
    const pads = target && !inZone ? [8, 20, Math.max(ctx.W, ctx.D)] : [0];
    firstPad = pads[0];
    for (pad of pads) {
      fn(box(pad));
      if (results.length) return;
    }
  };

  if (pattern === 'single') {
    searchAll(bx => { for (const s of singles(bx)) { push([s.pose], s.cost, s.why, 'single'); if (results.length >= limit) break; } });
    return results;
  }

  const layLine = (anchor: Pose, axis: 'x' | 'y', centred: boolean): { poses: Pose[]; bodies: Body[]; cost: number; why: string[] } | null => {
    const pitch = rowPitch({ size, clearance }, anchor.rotation, axis) + gap;
    const poses: Pose[] = [], bodies: Body[] = [];
    let cost = 0;
    const why: string[] = [];
    for (let k = 0; k < n; k++) {
      const off = (centred ? k - (n - 1) / 2 : k) * pitch;
      const pose = { x: +(anchor.x + (axis === 'x' ? off : 0)).toFixed(3), y: +(anchor.y + (axis === 'y' ? off : 0)).toFixed(3), rotation: anchor.rotation };
      const b = shape(pose);
      const pen = check(ctx, b, bodies, inZone, strict);
      if (pen < 0) return null;
      const c = costOf(ctx, rule, b, pose, target, pen);
      cost += c.cost;
      if (k === 0) why.push(...c.why);
      poses.push(pose); bodies.push(b);
    }
    return { poses, bodies, cost, why };
  };

  if (pattern === 'row' || pattern === 'grid') {
    searchAll(bx => {
      const anchors = singles(bx).slice(0, 80);
      const cands: { poses: Pose[]; cost: number; why: string[] }[] = [];
      for (const a of anchors) {
        if (pattern === 'row') {
          for (const axis of ['x', 'y'] as const) for (const centred of [false, true]) {
            const l = layLine(a.pose, axis, centred);
            if (l) cands.push({ poses: l.poses, cost: l.cost, why: [...l.why, `row of ${n}`] });
          }
        } else {
          const cols = Math.ceil(Math.sqrt(n)), rowsN = Math.ceil(n / cols);
          const px = rowPitch({ size, clearance }, a.pose.rotation, 'x') + gap, py = rowPitch({ size, clearance }, a.pose.rotation, 'y') + gap;
          const poses: Pose[] = [], bodies: Body[] = [];
          let cost = 0, ok = true;
          for (let k = 0; k < n && ok; k++) {
            const i = k % cols, j = Math.floor(k / cols);
            const pose = { x: +(a.pose.x + i * px).toFixed(3), y: +(a.pose.y + j * py).toFixed(3), rotation: a.pose.rotation };
            const b = shape(pose);
            const pen = check(ctx, b, bodies, inZone, strict);
            if (pen < 0) { ok = false; break; }
            cost += costOf(ctx, rule, b, pose, target, pen).cost;
            poses.push(pose); bodies.push(b);
          }
          if (ok) cands.push({ poses, cost, why: [...a.why, `${cols}x${rowsN} grid`] });
        }
      }
      cands.sort((x, y) => x.cost - y.cost);
      for (const c of cands) { push(c.poses, c.cost, c.why, pattern); if (results.length >= limit) break; }
    });
    if (results.length || !fallback) return results;
    pattern = 'free';
  }

  if (pattern === 'wall') {
    searchAll(bx => {
      const cands: { poses: Pose[]; cost: number; why: string[] }[] = [];
      // Back to a wall face: every axis-aligned wall (outer and room walls), front (local +y) turned away from it.
      const half = size.d / 2 + Math.max(0.05, Math.min(clearance.back, 0.3));
      const walls = p.hall.walls.length ? p.hall.walls : [
        { a: { x: 0, y: 0 }, b: { x: ctx.W, y: 0 }, thickness: 0 }, { a: { x: ctx.W, y: 0 }, b: { x: ctx.W, y: ctx.D }, thickness: 0 },
        { a: { x: 0, y: ctx.D }, b: { x: ctx.W, y: ctx.D }, thickness: 0 }, { a: { x: 0, y: 0 }, b: { x: 0, y: ctx.D }, thickness: 0 },
      ];
      const faces: { rot: number; axis: 'x' | 'y'; fixed: number; from: number; to: number }[] = [];
      for (const w of walls) {
        const off = w.thickness / 2 + half;
        if (Math.abs(w.a.y - w.b.y) < 1e-6) {
          const [from, to] = [Math.min(w.a.x, w.b.x), Math.max(w.a.x, w.b.x)];
          faces.push({ rot: 0, axis: 'x', fixed: w.a.y + off, from, to }, { rot: 180, axis: 'x', fixed: w.a.y - off, from, to });
        } else if (Math.abs(w.a.x - w.b.x) < 1e-6) {
          const [from, to] = [Math.min(w.a.y, w.b.y), Math.max(w.a.y, w.b.y)];
          faces.push({ rot: 90, axis: 'y', fixed: w.a.x + off, from, to }, { rot: 270, axis: 'y', fixed: w.a.x - off, from, to });
        }
      }
      for (const f of faces) {
        if (opts.rotation !== undefined && norm360(opts.rotation) !== f.rot) continue;
        const along = f.axis === 'x' ? [Math.max(bx.x0, f.from), Math.min(bx.x1, f.to)] : [Math.max(bx.y0, f.from), Math.min(bx.y1, f.to)];
        const perp = f.axis === 'x' ? [bx.y0, bx.y1] : [bx.x0, bx.x1];
        if (f.fixed < perp[0] - 1e-6 || f.fixed > perp[1] + 1e-6 || along[1] <= along[0]) continue;
        const ext = size.w / 2; // local w runs along the wall whichever face it is
        for (let t = along[0] + ext; t <= along[1] - ext + 1e-9; t += step) {
          const anchor = f.axis === 'x' ? { x: +t.toFixed(3), y: +f.fixed.toFixed(3), rotation: f.rot } : { x: +f.fixed.toFixed(3), y: +t.toFixed(3), rotation: f.rot };
          const l = layLine(anchor, f.axis, false);
          if (l) cands.push({ poses: l.poses, cost: l.cost, why: [...l.why, n > 1 ? `${n} along wall` : 'back to wall'] });
        }
      }
      cands.sort((x, y) => x.cost - y.cost);
      for (const c of cands) { push(c.poses, c.cost, c.why, 'wall'); if (results.length >= limit) break; }
    });
    if (results.length || n === 1 || !fallback) return results;
    pattern = 'free';
  }

  // Free: greedy, one copy at a time; alternatives start from different first spots.
  searchAll(bx => {
    const firsts = singles(bx);
    let tries = 0;
    for (const f of firsts) {
      if (tries++ > limit * 3) break;
      if (results.length >= limit) break;
      if (!diverse([f.pose])) continue;
      const poses = [f.pose], bodies = [f.b];
      let cost = f.cost;
      // Each next copy close to the group: search a small box around it and pay for distance.
      const reach = Math.max(size.w, size.d) + 3;
      for (let k = 1; k < n; k++) {
        const g = bodies.reduce((a, b) => union(a, b.bb), bodies[0].bb);
        let best: { s: Scored; c: number } | undefined;
        for (const s of singles({ x0: Math.max(0, g.x0 - reach), y0: Math.max(0, g.y0 - reach), x1: Math.min(ctx.W, g.x1 + reach), y1: Math.min(ctx.D, g.y1 + reach) }, bodies)) {
          if (best && s.cost >= best.c) break; // sorted by cost and the distance term only adds
          const c = s.cost + Math.min(...bodies.map(b => boxGap(s.b.bb, b.bb))) * 2;
          if (best && c >= best.c) continue;
          if (bodies.some(b => polysOverlap(s.b.fp, b.cl) || polysOverlap(s.b.cl, b.fp))) continue;
          best = { s, c };
        }
        if (!best) break;
        poses.push(best.s.pose); bodies.push(best.s.b); cost += best.c;
      }
      if (poses.length === n) push(poses, cost, [...f.why, n > 1 ? `${n} grouped` : ''].filter(Boolean), 'free');
    }
  });
  return results;
}

/** Whether a pose is legal for an asset: inside the hall, off walls, doors, corridors and equipment. `strict` also keeps access zones clear. */
export function isLegalSpot(p: Project, asset: AssetArg, pose: Pose, opts: Pick<SpotOpts, 'exclude' | 'size'> & { strict?: boolean } = {}): boolean {
  const arg = resolveArg(p, asset);
  const ctx = ctxFor(p, new Set([...(opts.exclude ?? []), ...(arg.selfId ? [arg.selfId] : [])]));
  return check(ctx, body(pose, opts.size ?? arg.size, arg.clearance), [], undefined, !!opts.strict) >= 0;
}

/** One line per role for the brain's system prompt: what it is for and where it goes. */
export function rulesDigest(): string {
  return ROLES.filter(r => r !== 'building' && r !== 'outdoor').map(r => `${r}: ${ROLE_FOR[r]}. ${ROLE_RULES[r].note}`).join('\n');
}

/** Movers are flows, not placeable items. Exposed so callers can skip them. */
export const isMoverAsset = (id: string) => moverOf(id) !== null;
