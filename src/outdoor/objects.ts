import type { AssetDef, Site, SiteObject, Vec2 } from '../core/types';
import { footprint, pointInPoly } from '../core/geometry';
import { kindOf } from './assets';

// Outdoor objects as data: making them, naming them, reading them back from files, and where they stand.

export const objectsOf = (site: Pick<Site, 'objects'>): SiteObject[] => site.objects ?? [];

const PREFIX: Record<ReturnType<typeof kindOf>, string> = { aircraft: 'AC', car: 'P', truck: 'T', airside: 'GE', cargo: 'K', other: 'X' };

/** Tag prefix for an asset placed outdoors ("AC" aircraft, "P" cars and vans, "T" trucks, "GE" ground equipment, "K" containers). */
export const prefixFor = (a: Pick<AssetDef, 'id' | 'category' | 'size'>) => PREFIX[kindOf(a)];

/** Next free tags with a prefix, e.g. AC4, AC5 after AC1-AC3. */
export function nextTags(objects: Pick<SiteObject, 'label'>[], prefix: string, n: number): string[] {
  const re = new RegExp(`^${prefix}(\\d+)$`);
  let top = 0;
  for (const o of objects) { const m = o.label ? re.exec(o.label) : null; if (m) top = Math.max(top, +m[1]); }
  return Array.from({ length: n }, (_, i) => `${prefix}${top + i + 1}`);
}

const r4 = (v: number) => +v.toFixed(4);
const norm = (deg: number) => r4(((deg % 360) + 360) % 360);
let seq = 0;
const newId = () => `so_${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** A new object showing `a` at `position`, turned `rotation` degrees. */
export function makeObject(a: AssetDef, position: Vec2, rotation: number, label?: string): SiteObject {
  return {
    id: newId(), assetId: a.id, position: { x: r4(position.x), y: r4(position.y) }, rotation: norm(rotation),
    size: { ...a.size }, color: a.color, ...(label ? { label } : {}),
  };
}

export const objectFootprint = (o: Pick<SiteObject, 'position' | 'rotation' | 'size'>, pad = 0) => footprint(o, pad);

/** Whether any object stands (centre) inside the polygon: decorative fill leaves such areas to the planner. */
export const holdsObjects = (site: Pick<Site, 'objects'>, poly: Vec2[]) => objectsOf(site).some(o => pointInPoly(o.position, poly));

/** Discs that landscaping and decorative props keep clear of, one per object. */
export const objectKeepOut = (site: Pick<Site, 'objects'>): { pts: Vec2[]; r: number }[] =>
  objectsOf(site).map(o => ({ pts: [o.position], r: Math.hypot(o.size.w, o.size.d) / 2 + 0.5 }));

/** The object whose footprint holds the point (padded by r), if any. */
export const objectAt = (site: Pick<Site, 'objects'>, p: Vec2, r = 0) => objectsOf(site).find(o => pointInPoly(p, footprint(o, r)));

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Outdoor objects from an untrusted file: complete ones are kept, anything else is dropped. */
export function cleanObjects(raw: unknown): SiteObject[] {
  if (!Array.isArray(raw)) return [];
  const out: SiteObject[] = [];
  for (const o of raw) {
    if (!isObj(o) || typeof o.id !== 'string' || typeof o.assetId !== 'string' || !isObj(o.position) || !isObj(o.size)) continue;
    const { x, y } = o.position, { w, d, h } = o.size;
    if (!num(x) || !num(y) || !num(w) || !num(d) || !num(h) || w <= 0 || d <= 0 || h <= 0) continue;
    out.push({
      id: o.id, assetId: o.assetId, position: { x, y }, rotation: num(o.rotation) ? o.rotation : 0, size: { w, d, h },
      ...(typeof o.label === 'string' ? { label: o.label } : {}),
      ...(typeof o.color === 'string' && /^#[0-9a-f]{3,8}$/i.test(o.color) ? { color: o.color } : {}),
    });
  }
  return out;
}
