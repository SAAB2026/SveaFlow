import type { AssetDef, Category, Clearance } from '../core/types';
import { CAD_ASSETS, CATALOG, SEARCH_KEYWORDS } from '../catalog/catalog';

// Things that stand outdoors: road vehicles, aircraft, containers and airside ground equipment. The aircraft, cars
// and vans come from the equipment catalogue; trucks, containers and ground equipment are outdoor entries of their
// own. Same AssetDef shape, so the sidebar, the hand and the pilot treat them like equipment.

const prov = { source: 'catalog' as const, note: 'Typical dimensions' };
const cl = (front: number, back: number, side: number): Clearance => ({ front, back, left: side, right: side });

function a(id: string, name: string, category: Category, w: number, d: number, h: number, color: string, clearance: Clearance): AssetDef {
  return { id, name, category, size: { w, d, h }, resizable: true, color, model: { kind: 'procedural', shape: id }, clearance, provenance: { ...prov } };
}

/** Outdoor-only entries. Footprints follow the equipment convention: length along d, front towards +y. */
export const OUTDOOR_ASSETS: AssetDef[] = [
  a('truck', 'Truck', 'transport', 2.55, 16.5, 4.0, '#3b5b8c', cl(1.5, 1.5, 0.75)),
  a('container-20', 'Container 20 ft', 'storage', 2.44, 6.06, 2.59, '#2f5f8a', cl(0.3, 0.3, 0.15)),
  a('container-40', 'Container 40 ft', 'storage', 2.44, 12.19, 2.59, '#b4472f', cl(0.3, 0.3, 0.15)),
  a('aircraft-tug', 'Aircraft tug', 'transport', 2.2, 4.2, 1.6, '#e2a516', cl(1, 1, 0.75)),
  a('ground-power', 'Ground power unit', 'utility', 1.6, 2.8, 1.7, '#d7dbe0', cl(0.75, 0.75, 0.75)),
  a('fuel-bowser', 'Fuel bowser', 'transport', 2.5, 9.5, 3.2, '#c8352c', cl(1.5, 1.5, 0.75)),
];

/** The site library's group of things to park and stage, in display order. */
export const PARKED_IDS = ['fighter-complete', 'car', 'van', 'truck', 'container-40', 'aircraft-tug', 'ground-power', 'fuel-bowser'];

/** Extra search terms (Swedish and common synonyms) for the outdoor-only entries. */
export const OUTDOOR_KEYWORDS: Record<string, string> = {
  truck: 'lastbil långtradare lorry semi trailer',
  'container-20': 'container frakt shipping 20 fot',
  'container-40': 'container frakt shipping 40 fot',
  'aircraft-tug': 'flygplansdragare dragare traktor tug tow tractor pushback',
  'ground-power': 'markström elverk gpu ground power',
  'fuel-bowser': 'tankbil bränslebil tankfordon bowser fuel tanker',
};

const all = (library: AssetDef[]) => [...library, ...OUTDOOR_ASSETS, ...CATALOG, ...CAD_ASSETS];

/** Any asset an outdoor object may show: imported, outdoor-only or catalogue. */
export function outdoorAsset(id: string, library: AssetDef[] = []): AssetDef | undefined {
  return all(library).find(x => x.id === id);
}

export const isOutdoorOnly = (a: Pick<AssetDef, 'id'>) => OUTDOOR_ASSETS.some(x => x.id === a.id);

/** The site library's group of things to park and stage. */
export const parkedGroup = () => ({
  id: 'parked' as const, name: 'Parked',
  // Outdoors only whole aircraft are parked, so the row needs no stage in its name.
  items: PARKED_IDS.map(id => outdoorAsset(id)).filter((x): x is AssetDef => !!x).map(x => (x.category === 'product' ? { ...x, name: 'Aircraft' } : x)),
});

export const outdoorKeywords = (a: Pick<AssetDef, 'id'>) => OUTDOOR_KEYWORDS[a.id] ?? SEARCH_KEYWORDS[a.id] ?? '';

// Everyday words, most specific first: "aircraft tug" is a tug and "fuel truck" a bowser.
const WORDS: [RegExp, string][] = [
  [/\b(aircraft ?tugs?|tugs?|tow ?tractors?|pushback|dragare|flygplansdragare)\b/, 'aircraft-tug'],
  [/\b(gpus?|ground ?power( units?)?|power units?|markström|elverk)\b/, 'ground-power'],
  [/\b(bowsers?|fuel ?(trucks?|tankers?|bowsers?)|tankers?|tankbil(ar)?|bränslebil(ar)?)\b/, 'fuel-bowser'],
  [/\b(40 ?(ft|fot|foot)|forty ?foot|long) containers?\b/, 'container-40'],
  [/\b(containers?|shipping boxes)\b/, 'container-20'],
  [/\b(fighter ?jets?|jets?|fighters?|planes?|aeroplanes?|airplanes?|aircraft|flygplan)\b/, 'fighter-complete'],
  [/\b(trucks?|lorr(y|ies)|semis?|hgvs?|lastbil(ar)?|långtradare)\b/, 'truck'],
  [/\b(vans?|skåpbil(ar)?)\b/, 'van'],
  [/\b(cars?|automobiles?|bil|bilar)\b/, 'car'],
  [/\b(forklifts?|gaffeltruck(ar)?)\b/, 'forklift'],
];

/** Lowercase without accents, so "fräs" and "fras" match. */
export const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();

/** The asset for a name, id or everyday word ("jets", "40 ft containers", "lastbilar"), or undefined. */
export function findOutdoorAsset(query: string, library: AssetDef[] = []): AssetDef | undefined {
  const q = query.toLowerCase().trim();
  if (!q) return undefined;
  const pool = all(library);
  const f = fold(q);
  const exact = pool.find(x => x.id.toLowerCase() === q || fold(x.name) === f);
  if (exact) return exact;
  const word = WORDS.find(([re]) => re.test(q));
  if (word) return outdoorAsset(word[1], library);
  const words = f.split(/[\s,]+/).filter(w => w.length > 2).map(w => w.replace(/s$/, ''));
  if (!words.length) return undefined;
  return pool.find(x => {
    const hay = fold(`${x.name} ${x.id} ${outdoorKeywords(x)}`);
    return words.every(w => hay.includes(w));
  });
}

/** How an object behaves outdoors: where it belongs by default and which surfaces it may stand on. */
export type OutdoorKind = 'aircraft' | 'car' | 'truck' | 'airside' | 'cargo' | 'other';

export function kindOf(a: Pick<AssetDef, 'id' | 'category' | 'size'>): OutdoorKind {
  if (a.category === 'product' && a.size.w > 5) return 'aircraft';
  if (a.id === 'car' || a.id === 'van') return 'car';
  if (a.id === 'truck') return 'truck';
  if (a.id === 'aircraft-tug' || a.id === 'ground-power' || a.id === 'fuel-bowser' || a.id === 'forklift') return 'airside';
  if (a.id.startsWith('container') || a.id === 'pallet') return 'cargo';
  return 'other';
}

/** Gaps between neighbours (metres): side by side, nose to tail, and the aisle after every `pair` rows (0: none). */
export interface Spacing { side: number; end: number; aisle: number; pair: number }

const SPACING: Record<Exclude<OutdoorKind, 'other'>, Spacing> = {
  aircraft: { side: 6, end: 8, aisle: 0, pair: 0 },
  car: { side: 0.65, end: 0.4, aisle: 6, pair: 2 },
  truck: { side: 1.5, end: 2, aisle: 0, pair: 0 },
  airside: { side: 1.5, end: 2, aisle: 0, pair: 0 },
  cargo: { side: 0.3, end: 0.6, aisle: 8, pair: 2 },
};

export function spacingOf(a: Pick<AssetDef, 'id' | 'category' | 'size' | 'clearance'>, gap?: number): Spacing {
  const k = kindOf(a);
  const base = k === 'other'
    ? { side: Math.max(0.5, a.clearance.left + a.clearance.right), end: Math.max(0.5, a.clearance.front + a.clearance.back), aisle: 0, pair: 0 }
    : SPACING[k];
  return gap === undefined ? base : { ...base, side: Math.max(0, gap), end: Math.max(0, gap) };
}
