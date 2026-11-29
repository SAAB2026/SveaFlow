import type { AssetDef, Project, SiteElement, SiteObject, Vec2 } from '../core/types';
import type { ExecResult } from '../jarvis/core/execute';
import { useStore } from '../core/store';
import { footprint, pointInPoly } from '../core/geometry';
import { buildingFootprint, resolvedBuildings } from '../core/site';
import { findOutdoorAsset, fold as plain, kindOf, spacingOf } from './assets';
import { checker, type Checker } from './checks';
import { makeBatch, makeObject, objectFootprint, objectsOf } from './objects';
import {
  apronSlots, areaKindOf, areaName, areaSize, baySlots, dockSlots, findAreas, gridSlots, homeKinds, nearSlots, pathSlots, take,
  type Area, type Slot,
} from './layout';

// The pilot's hand outdoors: N of one thing in an area of the site (by name or kind), at the docks, along a taxiway,
// or on open ground near something. One call is one undo step, and the result says what fit where and why the rest
// did not. Runways stay clear unless the request names one.

export interface OutdoorRequest {
  /** Catalogue name, id or everyday word ("jets", "cars", "40 ft containers"), or the asset itself. */
  asset: string | AssetDef;
  /** How many; omitted: 1, or as many as fit with arrange "fill". */
  count?: number;
  /** Site element name ("Crew parking", "Taxiway A") or kind ("apron", "parking", "yard", "dock", "taxiway", "road"). */
  area?: string;
  /** auto | row | grid | fill. Rows and grids pack the area the same way; row keeps one line. */
  arrange?: string;
  /** Building, site element or outdoor tag to stand near (open ground round it, or that area when it is one). */
  near?: string;
  /** Site point (x east, y south, metres) to centre on. */
  at?: Vec2;
  /** Degrees CCW for every object; omitted: facing the aisle, stand or road. */
  rotation?: number;
  /** Gap between neighbours in metres. */
  spacing?: number;
}

export const MAX_OUTDOOR = 5000;
const RESULT_MAX = 800;
const REACH = [25, 80, 200, 500];
/** A home area counts as near a target when its edge is within this many metres of the target's centre. */
const NEAR_AREA = 120;

const fold = (s: string) => plain(s).replace(/^the\s+/, '');
/** "cars", "aircraft", "containers 40 ft": the noun takes the s, a size after it stays. */
const plural = (n: number, w: string) => (n === 1 || /(s|aircraft)$/.test(w) ? w : w.replace(/^(.*?[a-z])( \d.*)?$/, '$1s$2'));
const short = (a: AssetDef) => a.name.replace(/,.*$/, '');
const round = (v: number) => Math.round(v);
const clip = (s: string) => (s.length > RESULT_MAX ? `${s.slice(0, RESULT_MAX - 1)}…` : s);
const fail = (line: string, text: string): ExecResult => ({ ok: false, line, text, result: clip(text) });

/** Outline (or point) of what `near` names: a building, a site element or an outdoor object tag. */
function targetOf(p: Project, name: string): { pts: Vec2[]; label: string; area?: Area; building?: boolean } | null {
  const q = fold(name);
  if (!q) return null;
  const b = resolvedBuildings(p).find(x => fold(x.name) === q) ?? resolvedBuildings(p).find(x => fold(x.name).includes(q));
  if (b) return { pts: buildingFootprint(b), label: b.name, building: true };
  const { areas, byName } = findAreas(p, name);
  const el = byName ? areas[0]?.el : undefined;
  if (el) {
    const area = areas[0];
    if (el.polygon && (area.kind === 'apron' || area.kind === 'parking' || area.kind === 'yard' || area.kind === 'lawn')) return { pts: el.polygon, label: area.name, area };
    return { pts: el.polygon ?? el.path ?? (el.position ? [el.position] : []), label: area.name };
  }
  const other = p.site.elements.find(e => e.name && fold(e.name) === q);
  if (other) return { pts: other.polygon ?? other.path ?? (other.position ? [other.position] : []), label: other.name! };
  const o = objectsOf(p.site).find(x => x.label && fold(x.label) === q);
  return o ? { pts: objectFootprint(o), label: o.label! } : null;
}

const centreOf = (pts: Vec2[]): Vec2 => pts.reduce((s, q) => ({ x: s.x + q.x / pts.length, y: s.y + q.y / pts.length }), { x: 0, y: 0 });

interface Fill { slots: Slot[]; where: string; room: number }

/** Spots in one area, in fill order, plus how many the area could hold in all. */
function fillArea(p: Project, area: Area, a: AssetDef, req: OutdoorRequest, count: number, near?: Vec2): Fill {
  const el = area.el;
  const spacing = spacingOf(a, req.spacing);
  const asked = { allow: [el.id], taxiways: kindOf(a) === 'aircraft' || kindOf(a) === 'airside' };
  const run = (slots: Slot[], extra?: (c: Checker) => void) => {
    const all = checker(p, asked), part = checker(p, asked);
    extra?.(all);
    extra?.(part);
    return { slots: take(slots, a, count, part), room: take(slots, a, MAX_OUTDOOR, all).length };
  };
  const row = req.arrange === 'row';
  if (area.kind === 'dock') {
    const docks = p.site.elements.filter(e => e.kind === 'dock');
    const slots = dockSlots(p, a, docks);
    if (near) slots.sort((s, t) => Math.hypot(s.position.x - near.x, s.position.y - near.y) - Math.hypot(t.position.x - near.x, t.position.y - near.y));
    const r = run(slots);
    return { ...r, where: docks.length ? 'at the docks' : 'at the building gates' };
  }
  if (el.path && el.path.length > 1) {
    return { ...run(pathSlots(el.path, row ? a.size.w : el.width ?? 10, a, spacing)), where: `along ${area.name}` };
  }
  if (!el.polygon || el.polygon.length < 3) return { slots: [], room: 0, where: `on ${area.name}` };
  const poly = el.polygon;
  const opts = { spacing, rotation: req.rotation, near, rows: row ? 1 : undefined };
  const bays = area.kind === 'parking' && req.rotation === undefined ? baySlots(poly, a) : [];
  if (bays.length) return { ...run(bays), where: `in ${area.name}` };
  if (area.kind === 'apron' && kindOf(a) === 'aircraft') {
    const { slots, lane } = apronSlots(p, poly, a, opts);
    // The taxilane across the front of the stands stays open.
    const band = lane ? footprint({ position: centreOf(lane), rotation: (Math.atan2(lane[1].x - lane[0].x, lane[1].y - lane[0].y) * 180) / Math.PI, size: { w: 24, d: Math.hypot(lane[1].x - lane[0].x, lane[1].y - lane[0].y) + 12, h: 1 } }) : null;
    return { ...run(slots, c => { if (band) c.take(band); }), where: `on ${area.name}` };
  }
  const grid = gridSlots(poly, a, opts);
  return { ...run(grid), where: `${area.kind === 'apron' || area.kind === 'lawn' ? 'on' : 'in'} ${area.name}` };
}

function areasFor(p: Project, a: AssetDef, req: OutdoorRequest, nearPt?: Vec2, nearBuilding = false): { areas: Area[]; byName: boolean } | string {
  if (req.area && !/^(site|outside|outdoors?|ground|open ground|anywhere|free)$/.test(fold(req.area))) {
    const found = findAreas(p, req.area);
    if (found.areas.length) return found;
    if (areaKindOf(req.area) === 'dock') return { areas: [{ el: { id: 'docks', kind: 'dock' } as SiteElement, kind: 'dock', name: 'Docks' }], byName: false };
    const names = p.site.elements.filter(e => e.name && ['apron', 'parking', 'yard', 'lawn', 'taxiway', 'road', 'dock'].includes(e.kind)).map(e => e.name);
    return `No area called "${req.area}". Areas: ${names.length ? names.slice(0, 12).join(', ') : 'none; place near a building instead'}.`;
  }
  if (req.area || req.at) return { areas: [], byName: false };
  const homes = homeKinds(a);
  const pool: Area[] = [];
  for (const k of homes) {
    const of = findAreas(p, k).areas.filter(x => x.kind === k);
    if (k === 'dock' && (of.length || p.buildings.some(b => b.doc.hall.openings.some(o => o.kind === 'gate')))) {
      pool.push({ el: { id: 'docks', kind: 'dock' } as SiteElement, kind: 'dock', name: 'Docks' });
      continue;
    }
    const d = (x: Area) => (nearPt && x.el.polygon ? Math.hypot(centreOf(x.el.polygon).x - nearPt.x, centreOf(x.el.polygon).y - nearPt.y) : -areaSize(x));
    pool.push(...of.sort((s, t) => d(s) - d(t)));
  }
  // Near something, the closest home area comes first whatever its kind (the yard in front of a hangar before the apron).
  const gap = (x: Area) => (x.el.polygon && nearPt ? Math.hypot(centreOf(x.el.polygon).x - nearPt.x, centreOf(x.el.polygon).y - nearPt.y) : 0);
  if (!nearPt) return { areas: pool, byName: false };
  // Near something, only home areas close to it count (docks only beside a building), closest first; else open ground.
  const close = pool.filter(x => (x.kind === 'dock' ? nearBuilding : !!x.el.polygon && gap(x) - Math.max(...x.el.polygon.map(q => Math.hypot(q.x - centreOf(x.el.polygon!).x, q.y - centreOf(x.el.polygon!).y))) < NEAR_AREA));
  return { areas: close.sort((s, t) => (s.kind === 'dock' ? -1 : t.kind === 'dock' ? 1 : gap(s) - gap(t))), byName: false };
}

/** Place outdoor objects for the pilot. Never throws; one undo step when anything was placed. */
export function placeOutdoor(req: OutdoorRequest): ExecResult {
  const st = useStore.getState();
  const p = st.project;
  const a = typeof req.asset === 'string' ? findOutdoorAsset(req.asset, p.library) : req.asset;
  if (!a) return fail('Not in the catalogue.', `No catalogue item matches "${String(req.asset)}".`);
  const fill = req.arrange === 'fill';
  const count = req.count === undefined || !Number.isFinite(req.count) ? (fill ? MAX_OUTDOOR : 1) : Math.max(1, Math.min(MAX_OUTDOOR, Math.round(req.count)));

  let near: ReturnType<typeof targetOf> = null;
  if (req.near) {
    near = targetOf(p, req.near);
    if (!near || !near.pts.length) return fail('Target not found.', `Nothing called "${req.near}" on the site.`);
  }
  const nearPt = req.at ?? (near ? centreOf(near.pts) : undefined);
  const plan = near?.area && !req.area ? { areas: [near.area], byName: true } : areasFor(p, a, req, nearPt, !!near?.building);
  if (typeof plan === 'string') return fail('No such area.', plan);

  const placed: Slot[] = [];
  const parts: string[] = [];
  let room = 0;
  for (const area of plan.areas) {
    if (placed.length >= count) break;
    const f = fillArea({ ...p, site: { ...p.site, objects: [...objectsOf(p.site), ...placed.map(s => makeObject(a, s.position, s.rotation))] } }, area, a, req, count - placed.length, near?.area ? undefined : nearPt);
    room += f.room;
    if (f.slots.length) { placed.push(...f.slots); parts.push(`${f.slots.length} ${f.where}`); }
    if (plan.byName) break;
  }
  // Open ground (never instead of an area asked for): round the point or target, else beside the home area that
  // filled up, else round the site centre, widening until enough fit.
  if (placed.length < count && !plan.byName && !req.area) {
    const home = plan.areas.find(x => x.el.polygon)?.el.polygon;
    const target = req.at ? [req.at] : near && !near.area ? near.pts : home ?? [{ x: p.site.width / 2, y: p.site.depth / 2 }];
    const spacing = spacingOf(a, req.spacing);
    for (const reach of REACH) {
      const check = checker({ ...p, site: { ...p.site, objects: [...objectsOf(p.site), ...placed.map(s => makeObject(a, s.position, s.rotation))] } }, { openGround: true });
      const got = take(nearSlots(target, a, spacing, reach, req.rotation), a, count - placed.length, check);
      if (got.length >= count - placed.length || reach === REACH[REACH.length - 1]) {
        if (got.length) { placed.push(...got); parts.push(`${got.length} on open ground ${req.at ? `near ${round(req.at.x)},${round(req.at.y)}` : near && !near.area ? `near ${near.label}` : home ? `beside ${plan.areas.find(x => x.el.polygon)!.name}` : 'mid-site'}`); }
        break;
      }
    }
  }

  const name = short(a);
  if (!placed.length) {
    const where = plan.areas.length ? `in ${plan.areas.map(x => x.name).slice(0, 3).join(', ')}` : near ? `near ${near.label}` : 'on the site';
    return fail('No room there.', `No room for a ${name.toLowerCase()} (${a.size.w} x ${a.size.d} m) ${where}: roads, runway strip, buildings and other objects are kept clear. Try another area or near another building.`);
  }
  const objs: SiteObject[] = objectsOf(p.site);
  const made = makeBatch(a, placed, objs);
  const tags = made.map(o => o.label);
  st.apply({ t: 'setSite', site: { ...p.site, objects: [...objs, ...made] } }, `Place ${made.length > 1 ? `${made.length} × ` : ''}${a.name}`);

  const n = made.length;
  const what = `${n} ${plural(n, name.toLowerCase())}`;
  const partial = n < count && !(fill && req.count === undefined);
  const line = partial ? `${n} of ${count} placed.` : `${n === 1 ? `${name} placed` : `${what} placed`}.`;
  const range = n > 1 ? `${tags[0]}-${tags[n - 1]}` : tags[0];
  const c = centreOf(made.map(o => o.position));
  const where = parts.length === 1 ? ` ${parts[0].replace(/^\d+ /, '')}` : `: ${parts.join(', ')}`;
  const text = partial
    ? `${n} of ${count} ${plural(count, name.toLowerCase())}${where}. Area full.`
    : `${what}${where}.${room > n ? ` Room for ${room - n} more.` : ''}`;
  // The model also gets the tags, where they stand and why the rest did not fit, for the next step.
  const why = partial ? ` ${count - n} did not fit: roads, runway strip, buildings and objects are kept clear.` : '';
  const result = `${text} Tags ${range}, around site ${round(c.x)},${round(c.y)}.${why}`;
  return { ok: true, line, text, result: clip(result), edit: true, ...(partial ? { partial: true } : {}) };
}

/** Whether a place request is meant for the open site rather than a building. */
export function wantsOutdoor(input: { building?: unknown; area?: unknown; near?: unknown }, p: Project): boolean {
  const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  if (/^(site|outside|outdoors?|open ground|the site)$/i.test(s(input.building))) return true;
  if (s(input.area)) return true;
  const near = s(input.near);
  if (!near || resolvedBuildings(p).some(b => fold(b.name) === fold(near))) return false;
  return findAreas(p, near).byName || !!areaKindOf(near);
}

/** One line on what stands outdoors, for the pilot's view of the site ("Outdoors: 12 aircraft on Flight line, 40 cars in Crew parking"). */
export function outdoorSummary(p: Project): string {
  const objs = objectsOf(p.site);
  if (!objs.length) return '';
  const polys = p.site.elements.filter(e => e.polygon && e.polygon.length > 2);
  const groups = new Map<string, number>();
  for (const o of objs) {
    const a = findOutdoorAsset(o.assetId, p.library);
    const where = polys.find(e => pointInPoly(o.position, e.polygon!));
    const key = `${a ? short(a).toLowerCase() : o.assetId}|${where ? areaName(where) : 'open ground'}`;
    groups.set(key, (groups.get(key) ?? 0) + 1);
  }
  const list = [...groups].map(([k, n]) => { const [w, at] = k.split('|'); return `${n} ${plural(n, w)} ${at === 'open ground' ? 'on open ground' : `on ${at}`}`; });
  return `Outdoors: ${list.slice(0, 8).join(', ')}${list.length > 8 ? ', …' : ''}.`;
}
