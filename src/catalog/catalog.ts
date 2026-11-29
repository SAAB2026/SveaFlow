import type { AssetDef, Category, Clearance } from '../core/types';

import { AIRCRAFT_SIZES, AIRCRAFT_COLORS } from '../render/models/aircraft';

const prov = { source: 'catalog' as const, note: 'Typical dimensions' };

// Generic, unbranded aircraft stages for takt-line planning.
const AIRCRAFT_NAMES: Record<keyof typeof AIRCRAFT_SIZES, string> = {
  'fighter-sections': 'Fuselage sections on cradles',
  'fighter-mated': 'Mated fuselage',
  'fighter-systems': 'Aircraft, systems install',
  'fighter-complete': 'Aircraft, complete',
  'fighter-painted': 'Aircraft, painted',
  'wing-panel': 'Wing panel on fixture',
  'fuselage-section': 'Fuselage section',
};
const cl = (front: number, back = 0.3, left = 0.3, right = left): Clearance => ({ front, back, left, right });

function a(id: string, name: string, category: Category, w: number, d: number, h: number, color: string, shape: string, clearance: Clearance): AssetDef {
  return { id, name, category, size: { w, d, h }, resizable: true, color, model: { kind: 'procedural', shape }, clearance, provenance: { ...prov } };
}

export const CATALOG: AssetDef[] = [
  a('cnc-mill', 'CNC mill', 'machine', 2.6, 1.8, 2.2, '#3b82f6', 'cnc-mill', cl(1.0, 0.5, 0.5)),
  a('lathe', 'Centre lathe', 'machine', 2.8, 1.2, 1.5, '#3b82f6', 'lathe', cl(1.0, 0.5, 0.5)),
  a('drill', 'Pillar drill', 'machine', 0.9, 0.9, 1.9, '#2563eb', 'drill', cl(0.8, 0.3, 0.4)),
  a('bandsaw', 'Band saw', 'machine', 1.6, 0.9, 1.6, '#2563eb', 'bandsaw', cl(0.8, 0.3, 0.5)),
  a('press-brake', 'Press brake', 'machine', 1.2, 1.8, 2.4, '#ea580c', 'press-brake', cl(1.2, 0.8, 0.6)),
  a('press', 'Hydraulic press 30 t', 'machine', 1.2, 0.9, 2.2, '#15803d', 'press', cl(0.9, 0.4, 0.5)),
  a('washer', 'Parts washer', 'machine', 1.2, 0.8, 1.2, '#0284c7', 'washer', cl(0.8, 0.3, 0.3)),
  a('bench', 'Workbench', 'bench', 2.4, 0.85, 0.9, '#d97706', 'bench', cl(0.8, 0.2, 0.3)),
  a('welding-table', 'Welding table', 'bench', 2.0, 1.0, 0.9, '#f97316', 'welding-table', cl(1.0, 0.5, 0.8)),
  a('assembly-table', 'Assembly table', 'bench', 2.4, 1.2, 0.9, '#16a34a', 'assembly-table', cl(0.9, 0.5, 0.6)),
  a('qc-table', 'Quality control table', 'bench', 2.2, 1.0, 0.9, '#16a34a', 'assembly-table', cl(0.9, 0.3, 0.5)),
  a('desk', 'Office desk', 'generic', 1.8, 0.9, 0.75, '#cbd5e1', 'bench', cl(0.8, 0.2, 0.3)),
  a('cabinet', 'Cabinet', 'cabinet', 0.8, 0.6, 1.9, '#dc2626', 'cabinet', cl(0.8, 0, 0.1)),
  a('trolley', 'Tool trolley', 'cabinet', 0.8, 0.65, 1.0, '#dc2626', 'trolley', cl(0.6, 0.1, 0.1)),
  a('tool-cart', 'Tool cart', 'cabinet', 1.0, 0.6, 0.95, '#ef4444', 'trolley', cl(0.6, 0.1, 0.1)),
  a('bin', 'Bin', 'storage', 1.0, 0.8, 0.9, '#64748b', 'bin', cl(0.6, 0.1, 0.2)),
  a('rack', 'Storage rack', 'storage', 2.875, 0.6, 2.4, '#94a3b8', 'rack', cl(1.2, 0.1, 0.2)),
  a('parts-rack', 'Parts rack', 'storage', 1.8, 0.6, 2.0, '#94a3b8', 'rack', cl(1.0, 0.1, 0.2)),
  a('pallet', 'EUR pallet', 'transport', 1.2, 0.8, 0.15, '#fde68a', 'pallet', cl(0.3, 0.1, 0.1)),
  a('forklift', 'Forklift', 'transport', 2.6, 1.2, 2.1, '#eab308', 'forklift', cl(1.0, 1.0, 0.5)),
  a('agv', 'AGV', 'transport', 1.4, 0.8, 0.4, '#f59e0b', 'agv', cl(0.8, 0.8, 0.4)),
  // Road vehicles and parking equipment. Side access makes a painted row of cars land on 2.5 m bays.
  a('car', 'Car', 'transport', 1.85, 4.6, 1.5, '#3f6db3', 'car', cl(0.4, 0.4, 0.65)),
  a('van', 'Van', 'transport', 2.0, 5.4, 2.3, '#d4d8de', 'van', cl(0.5, 0.5, 0.5)),
  a('ev-charger', 'EV charger', 'utility', 0.45, 0.3, 1.5, '#16a34a', 'ev-charger', cl(0.6, 0, 0.1)),
  a('pay-station', 'Pay station', 'utility', 0.7, 0.5, 1.75, '#1d4ed8', 'pay-station', cl(0.8, 0, 0.2)),
  a('boom-barrier', 'Boom barrier', 'safety', 4.2, 0.45, 1.15, '#dc2626', 'boom-barrier', cl(0.3, 0.3, 0.2)),
  a('welder', 'MIG welder', 'utility', 0.65, 0.8, 1.0, '#ea580c', 'welder', cl(0.6, 0.2, 0.2)),
  a('compressor', 'Screw compressor', 'utility', 1.35, 1.1, 1.4, '#475569', 'compressor', cl(0.8, 0.5, 0.5)),
  a('tank', 'Air receiver tank', 'utility', 1.0, 1.0, 1.8, '#64748b', 'tank', cl(0.5, 0.3, 0.3)),
  a('jig-fuselage', 'Fuselage section jig', 'jig', 6.0, 3.5, 3.2, '#7c3aed', 'jig', cl(1.5, 1.5, 1.5)),
  a('jig-wing', 'Wing panel jig', 'jig', 8.0, 2.5, 2.8, '#8b5cf6', 'jig', cl(1.5, 1.5, 1.5)),
  a('jig-small', 'Small sub-assembly jig', 'jig', 2.5, 1.5, 1.8, '#a78bfa', 'jig', cl(1.0, 1.0, 1.0)),
  a('work-platform', 'Work platform', 'jig', 3.0, 2.0, 1.2, '#6366f1', 'platform', cl(1.0, 0.5, 0.5)),
  a('robot', 'Robot arm', 'robot', 0.6, 0.6, 0.9, '#0ea5e9', 'robot', cl(1.2, 1.2, 1.2)),
  a('person', 'Operator', 'safety', 0.6, 0.6, 1.75, '#14b8a6', 'person', cl(0.3, 0.3, 0.3)),
  a('box', 'Box', 'generic', 1.0, 1.0, 1.0, '#94a3b8', 'box', cl(0, 0, 0)),
  a('zone-marker', 'Zone marker', 'generic', 2.0, 2.0, 0.05, '#0b5fff', 'zone', cl(0, 0, 0)),
  ...(Object.keys(AIRCRAFT_SIZES) as (keyof typeof AIRCRAFT_SIZES)[]).map(shape => {
    const z = AIRCRAFT_SIZES[shape];
    return a(shape, AIRCRAFT_NAMES[shape], 'product', z.w, z.d, z.h, AIRCRAFT_COLORS[shape], shape, cl(1.5, 1.5, 1.5));
  }),
];

// CAD assets: loaded only when src/catalog/cadManifest.json exists.
const cadModules = import.meta.glob('./cadManifest.json', { eager: true, import: 'default' }) as Record<string, unknown>;
const cadRaw = Object.values(cadModules)[0];
export const CAD_ASSETS: AssetDef[] = Array.isArray(cadRaw) ? (cadRaw as AssetDef[]) : [];

export function getAsset(id: string, library: AssetDef[]): AssetDef | undefined {
  return library.find(x => x.id === id) ?? CATALOG.find(x => x.id === id) ?? CAD_ASSETS.find(x => x.id === id);
}

export const isCadAsset = (a: Pick<AssetDef, 'provenance' | 'model'>) => a.provenance.source === 'cad' || a.model.kind === 'glb';

/** Groups for equipment placed in a building, in display order. */
export type PlacedGroupId = 'machines' | 'jigs' | 'products' | 'benches' | 'storage' | 'robots' | 'logistics' | 'utilities' | 'safety' | 'other' | 'cad';
export const PLACED_GROUPS: { id: PlacedGroupId; name: string }[] = [
  { id: 'machines', name: 'Machines' }, { id: 'jigs', name: 'Jigs' }, { id: 'products', name: 'Aircraft' },
  { id: 'benches', name: 'Benches' }, { id: 'storage', name: 'Storage' }, { id: 'robots', name: 'Robots' },
  { id: 'logistics', name: 'Logistics' }, { id: 'utilities', name: 'Utilities' }, { id: 'safety', name: 'Safety' }, { id: 'other', name: 'Other' }, { id: 'cad', name: 'CAD' },
];
export const PLACED_GROUP_OF: Record<Category, PlacedGroupId> = {
  machine: 'machines', jig: 'jigs', bench: 'benches', storage: 'storage', cabinet: 'storage', robot: 'robots',
  transport: 'logistics', utility: 'utilities', safety: 'safety', generic: 'other', product: 'products',
};

/** Extra search terms per asset id: synonyms and Swedish names. */
export const SEARCH_KEYWORDS: Record<string, string> = {
  'cnc-mill': 'fräs fräsmaskin cnc mill milling bearbetningscenter',
  lathe: 'svarv svarvmaskin lathe turning',
  drill: 'borr borrmaskin pelarborr drill drilling',
  bandsaw: 'bandsåg såg saw bandsaw',
  'press-brake': 'kantpress bockning pressbroms bending',
  press: 'press hydraulpress hydraulic',
  washer: 'tvätt delartvätt tvättmaskin washer cleaning',
  bench: 'arbetsbänk bänk verkstadsbänk bench workbench',
  'welding-table': 'svetsbord svets welding table',
  'assembly-table': 'monteringsbord montering assembly table',
  'qc-table': 'kontroll kvalitet mätbord quality inspection qc',
  desk: 'skrivbord kontor desk office',
  cabinet: 'verktygsskåp skåp cabinet locker',
  trolley: 'verktygsvagn vagn trolley cart',
  'tool-cart': 'verktygsvagn vagn cart trolley',
  bin: 'låda back kärl bin container',
  rack: 'lagerhylla hylla ställage rack shelf shelving',
  'parts-rack': 'detaljhylla delhylla hylla rack shelf',
  pallet: 'pall eur-pall europall pallet',
  forklift: 'truck gaffeltruck gaffel forklift lift',
  agv: 'agv autonom truck automated guided vehicle',
  car: 'bil personbil car auto vehicle parking',
  van: 'skåpbil transportbil van vehicle',
  'ev-charger': 'laddstolpe laddbox elbil laddare ev charger charging',
  'pay-station': 'betalautomat biljettautomat parkeringsautomat pay station ticket machine',
  'boom-barrier': 'bom vägbom parkeringsbom barrier boom gate',
  welder: 'svets svetsaggregat mig welder welding',
  compressor: 'kompressor tryckluft compressor air',
  tank: 'tank tryckluftstank lufttank receiver',
  'jig-fuselage': 'fixtur jigg jig flygkropp kropp fuselage fixture',
  'jig-wing': 'fixtur jigg jig vinge wing fixture',
  'jig-small': 'fixtur jigg jig delmontage sub-assembly fixture',
  'work-platform': 'arbetsplattform plattform podie steg platform stairs',
  robot: 'robot robotarm arm cobot',
  person: 'operatör person människa operator worker',
  box: 'låda kub box cube',
  'zone-marker': 'zon markering yta zone marker area',
  'fighter-sections': 'flygplan kropp sektion fuselage sections cradle aircraft',
  'fighter-mated': 'flygplan sammanfogad kropp mated fuselage aircraft',
  'fighter-systems': 'flygplan system aircraft systems',
  'fighter-complete': 'flygplan färdig aircraft complete',
  'fighter-painted': 'flygplan målad aircraft painted',
  'wing-panel': 'vinge vingpanel wing panel aircraft',
  'fuselage-section': 'flygkropp kropp sektion fuselage section',
};
