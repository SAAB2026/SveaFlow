import type { AssetDef, Project, SiteElement, SiteElementKind, Vec2 } from '../core/types';
import { bounds, footprint, pointInPoly, polygonArea } from '../core/geometry';
import { buildingFootprint, resolvedBuildings, toSite } from '../core/site';
import { JET, apronOf, taxiwayOf, type Taxiway } from '../render/airfield/airfieldGeom';
import { parkingBays } from '../render/site/util';
import { kindOf, type Spacing } from './assets';
import type { Checker } from './checks';

// Where outdoor objects go: named areas of the site and the spots inside them, in the order they fill.
// Parking lots use their painted bays, aprons their aircraft stands, yards and lawns a grid with aisles,
// taxiways and roads a column along the centreline, trucks the loading docks, and open ground spots close to a target.

export interface Slot { position: Vec2; rotation: number }

export type AreaKind = Extract<SiteElementKind, 'apron' | 'parking' | 'yard' | 'lawn' | 'taxiway' | 'road' | 'runway' | 'dock'>;
export interface Area { el: SiteElement; kind: AreaKind; name: string }

const AREA_KINDS: AreaKind[] = ['apron', 'parking', 'yard', 'lawn', 'taxiway', 'road', 'runway', 'dock'];
const KIND_WORDS: [RegExp, AreaKind][] = [
  [/\b(aprons?|ramps?|flight ?line|stands?|plattan?)\b/, 'apron'],
  [/\b(parking|car ?parks?|lots?|parkering(en)?|p-plats(er)?)\b/, 'parking'],
  [/\b(yards?|gård(en)?|upplag)\b/, 'yard'],
  [/\b(lawns?|grass|gräs(et)?|gräsmatta)\b/, 'lawn'],
  [/\b(taxiways?|taxi ?lanes?|taxibana)\b/, 'taxiway'],
  [/\b(roads?|streets?|väg(en)?|gata)\b/, 'road'],
  [/\b(runways?|landningsbana)\b/, 'runway'],
  [/\b(docks?|loading ?bays?|lastkaj(er)?|kaj)\b/, 'dock'],
];
const NAMES: Record<AreaKind, string> = {
  apron: 'Apron', parking: 'Parking', yard: 'Yard', lawn: 'Lawn', taxiway: 'Taxiway', road: 'Road', runway: 'Runway', dock: 'Dock',
};

const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/^the\s+/, '').trim();
const isArea = (e: SiteElement): e is SiteElement & { kind: AreaKind } => (AREA_KINDS as string[]).includes(e.kind)
  && (!!e.polygon?.length || !!e.path?.length || !!e.position);

export const areaName = (e: SiteElement) => e.name ?? NAMES[e.kind as AreaKind] ?? e.kind;
const asArea = (e: SiteElement & { kind: AreaKind }): Area => ({ el: e, kind: e.kind, name: areaName(e) });

/** Site areas for a name ("Crew parking") or a kind ("apron", "parking lots"); named matches win. */
export function findAreas(p: Project, query: string): { areas: Area[]; byName: boolean } {
  const q = fold(query);
  const all = p.site.elements.filter(isArea).map(asArea);
  if (!q) return { areas: [], byName: false };
  const exact = all.filter(a => a.el.name && fold(a.el.name) === q);
  if (exact.length) return { areas: exact, byName: true };
  const kind = KIND_WORDS.find(([re]) => re.test(q));
  // A bare kind ("apron", "the parking lots") means every area of that kind, even when one is named "Hangar apron".
  if (kind && !q.replace(kind[0], '').replace(/(the|all|any|areas?|lots?)/g, '').trim()) return { areas: all.filter(a => a.kind === kind[1]), byName: false };
  const part = all.filter(a => a.el.name && (fold(a.el.name).includes(q) || (q.length > 4 && q.includes(fold(a.el.name)))));
  if (part.length) return { areas: part, byName: true };
  return { areas: kind ? all.filter(a => a.kind === kind[1]) : [], byName: false };
}

export const areaKindOf = (query: string): AreaKind | undefined => KIND_WORDS.find(([re]) => re.test(fold(query)))?.[1];

/** Area kinds an asset belongs in when no place is given, best first. */
export function homeKinds(a: Pick<AssetDef, 'id' | 'category' | 'size'>): AreaKind[] {
  switch (kindOf(a)) {
    case 'aircraft': return ['apron'];
    case 'car': return ['parking'];
    case 'truck': return ['dock', 'yard', 'parking'];
    case 'cargo': return ['yard'];
    case 'airside': return ['apron', 'yard'];
    default: return ['yard', 'lawn'];
  }
}

export const areaSize = (a: Area) => (a.el.polygon ? polygonArea(a.el.polygon) : 0);

// ---- vector helpers ----

const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
const add = (a: Vec2, b: Vec2, s = 1): Vec2 => ({ x: a.x + b.x * s, y: a.y + b.y * s });
const dot = (a: Vec2, b: Vec2) => a.x * b.x + a.y * b.y;
const unit = (a: Vec2): Vec2 => { const l = Math.hypot(a.x, a.y) || 1; return { x: a.x / l, y: a.y / l }; };
/** Rotation (degrees CCW) that points an object's front along `f`. */
export const facing = (f: Vec2) => +(((Math.atan2(f.x, f.y) * 180) / Math.PI + 360) % 360).toFixed(3);
const frontOf = (rot: number): Vec2 => { const t = (rot * Math.PI) / 180; return { x: Math.sin(t), y: Math.cos(t) }; };

/** Width of the object's footprint measured along a direction. */
function extent(size: AssetDef['size'], rot: number, dir: Vec2): number {
  const poly = footprint({ position: { x: 0, y: 0 }, rotation: rot, size });
  const s = poly.map(q => dot(q, dir));
  return Math.max(...s) - Math.min(...s);
}

/** The area's frame: an edge as the start line (u along it, v into the area) and the area's extent in it. */
function frameOf(poly: Vec2[], edge: number) {
  const a = poly[edge], b = poly[(edge + 1) % poly.length];
  const u = unit(sub(b, a));
  let v = { x: -u.y, y: u.x };
  const c = poly.reduce((s, q) => ({ x: s.x + q.x / poly.length, y: s.y + q.y / poly.length }), { x: 0, y: 0 });
  if (dot(sub(c, a), v) < 0) v = { x: -v.x, y: -v.y };
  const us = poly.map(q => dot(sub(q, a), u)), vs = poly.map(q => dot(sub(q, a), v));
  return { o: a, u, v, u0: Math.min(...us), u1: Math.max(...us), v0: Math.min(...vs), v1: Math.max(...vs) };
}

const longestEdge = (poly: Vec2[]) => {
  let best = 0, len = -1;
  poly.forEach((q, i) => { const l = Math.hypot(poly[(i + 1) % poly.length].x - q.x, poly[(i + 1) % poly.length].y - q.y); if (l > len) { len = l; best = i; } });
  return best;
};

/** Edge facing the nearest taxiway (longest edge when there is none). */
function taxiEdge(poly: Vec2[], taxis: Taxiway[]): number {
  if (!taxis.length) return longestEdge(poly);
  let best = 0, score = Infinity;
  poly.forEach((q, i) => {
    const r = poly[(i + 1) % poly.length], L = Math.hypot(r.x - q.x, r.y - q.y);
    if (L < 5) return;
    const mid = { x: (q.x + r.x) / 2, y: (q.y + r.y) / 2 };
    const s = Math.min(...taxis.map(t => t.path.project(mid).d)) - L * 0.05;
    if (s < score) { score = s; best = i; }
  });
  return best;
}

const insidePoly = (fp: Vec2[], poly: Vec2[]) => fp.every(q => pointInPoly(q, poly));
const taxiwaysOf = (p: Project) => p.site.elements.filter(e => e.kind === 'taxiway').map(taxiwayOf).filter((t): t is Taxiway => !!t);

export interface GridOpts {
  spacing: Spacing;
  /** Fixed rotation for every spot; otherwise the asset faces across the rows (or along them for cargo). */
  rotation?: number;
  edge?: number;
  /** Fill order: closest to this point first. */
  near?: Vec2;
  /** Most rows to lay (a single row for "in a row"). */
  rows?: number;
}

/** Rows parallel to the start edge, packed from it, with an aisle after every `pair` rows (back to back, noses out). */
export function gridSlots(poly: Vec2[], a: AssetDef, o: GridOpts): Slot[] {
  const F = frameOf(poly, o.edge ?? longestEdge(poly));
  const along = kindOf(a) === 'cargo';
  const base = o.rotation ?? facing(along ? F.u : F.v);
  const front = frontOf(base);
  const lengthAlongU = Math.abs(dot(front, F.u)) > 0.7;
  const extU = extent(a.size, base, F.u), extV = extent(a.size, base, F.v);
  const { side, end, aisle, pair } = o.spacing;
  const gapU = lengthAlongU ? end : side, gapV = lengthAlongU ? side : end;
  const pitchU = extU + gapU, pitchV = extV + gapV;
  const margin = 0.3;
  const spanU = F.u1 - F.u0 - 2 * margin;
  const n = Math.floor((spanU + gapU) / pitchU);
  if (n < 1) return [];
  const startU = F.u0 + margin + (spanU - (n * pitchU - gapU)) / 2 + extU / 2;
  const out: Slot[] = [];
  for (let k = 0; k < (o.rows ?? Infinity); k++) {
    const v = F.v0 + margin + extV / 2 + k * pitchV + (pair ? Math.floor(k / pair) * aisle : 0);
    if (v + extV / 2 > F.v1 - margin + 1e-6) break;
    // In a pair the first row faces back towards the aisle before it, the second forward to the next one.
    const rot = o.rotation === undefined && pair && !lengthAlongU && k % pair === 0 ? (base + 180) % 360 : base;
    for (let i = 0; i < n; i++) {
      const position = add(add(F.o, F.u, startU + i * pitchU), F.v, v);
      if (insidePoly(footprint({ position, rotation: rot, size: a.size }), poly)) out.push({ position, rotation: rot });
    }
  }
  if (o.near) { const q = o.near; out.sort((s, t) => Math.hypot(s.position.x - q.x, s.position.y - q.y) - Math.hypot(t.position.x - q.x, t.position.y - q.y)); }
  return out;
}

/** Painted bays of a parking lot, filled from one end with both rows together. Empty when the asset does not fit a bay. */
export function baySlots(poly: Vec2[], a: AssetDef): Slot[] {
  if (a.size.w > 2.5 || a.size.d > 5.6) return [];
  const { bays } = parkingBays(poly);
  const b = bounds(poly), horiz = b.x1 - b.x0 >= b.y1 - b.y0;
  return bays
    .map(bay => ({ position: { x: bay.x, y: bay.y }, rotation: facing({ x: Math.cos(bay.yaw), y: -Math.sin(bay.yaw) }), s: horiz ? bay.x : bay.y }))
    .sort((s, t) => s.s - t.s || s.position.x + s.position.y - t.position.x - t.position.y)
    .map(({ position, rotation }) => ({ position, rotation }));
}

/** Painted aircraft stands of an apron (nose in at the stop bar), centre outwards, and its taxilane. */
export function standSlots(p: Project, poly: Vec2[], a: AssetDef, rotation?: number): { slots: Slot[]; lane: Vec2[] | null } {
  const ap = apronOf(poly, taxiwaysOf(p));
  const mid = ap.stands.length ? ap.stands.reduce((s, st) => add(s, st.c, 1 / ap.stands.length), { x: 0, y: 0 }) : null;
  const slots = ap.stands
    .map(st => ({ position: add(st.c, st.heading, (JET.d - a.size.d) / 2), rotation: rotation ?? facing(st.heading), d: mid ? Math.hypot(st.c.x - mid.x, st.c.y - mid.y) : 0 }))
    .sort((s, t) => s.d - t.d)
    .map(({ position, rotation: r }) => ({ position, rotation: r }));
  return { slots, lane: ap.lane };
}

/** Aircraft stands of an apron, centre outwards, then the rest of the apron behind the taxilane as a grid. */
export function apronSlots(p: Project, poly: Vec2[], a: AssetDef, o: GridOpts): { slots: Slot[]; lane: Vec2[] | null } {
  const taxis = taxiwaysOf(p);
  const { slots: stands, lane } = standSlots(p, poly, a, o.rotation);
  const edge = taxiEdge(poly, taxis);
  const F = frameOf(poly, edge);
  const grid = gridSlots(poly, a, { ...o, edge, rotation: o.rotation ?? facing(F.v) });
  return { slots: [...stands, ...grid], lane };
}

/** A column (or several, side by side) along a road or taxiway centreline, heading along it. */
export function pathSlots(path: Vec2[], width: number, a: AssetDef, spacing: Spacing): Slot[] {
  const lanes = Math.max(1, Math.floor((width + spacing.side) / (a.size.w + spacing.side)));
  const pitch = a.size.d + spacing.end;
  const out: Slot[] = [];
  for (let i = 1; i < path.length; i++) {
    const s = path[i - 1], e = path[i], L = Math.hypot(e.x - s.x, e.y - s.y);
    if (L < pitch) continue;
    const u = unit(sub(e, s)), n = { x: -u.y, y: u.x };
    const count = Math.floor(L / pitch);
    const start = (L - count * pitch) / 2 + pitch / 2;
    for (let k = 0; k < count; k++) {
      for (let j = 0; j < lanes; j++) {
        const off = (j - (lanes - 1) / 2) * (a.size.w + spacing.side);
        out.push({ position: add(add(s, u, start + k * pitch), n, off), rotation: facing(u) });
      }
    }
  }
  return out;
}

/** Trucks backed onto loading docks, or onto the outside gates of buildings when the site has no docks. */
export function dockSlots(p: Project, a: AssetDef, docks: SiteElement[]): Slot[] {
  const blds = resolvedBuildings(p);
  const out: Slot[] = [];
  const back = (at: Vec2, out_: Vec2) => out.push({ position: add(at, out_, a.size.d / 2 + 0.3), rotation: facing(out_) });
  if (docks.length) {
    for (const dk of docks) {
      if (!dk.position) continue;
      let best: { q: Vec2; n: Vec2; d: number } | null = null;
      for (const b of blds) {
        const fp = buildingFootprint(b);
        fp.forEach((q, i) => {
          const r = fp[(i + 1) % fp.length], u = unit(sub(r, q));
          const t = Math.max(0, Math.min(Math.hypot(r.x - q.x, r.y - q.y), dot(sub(dk.position!, q), u)));
          const foot = add(q, u, t), d = Math.hypot(dk.position!.x - foot.x, dk.position!.y - foot.y);
          if (!best || d < best.d) best = { q: foot, n: unit(sub(dk.position!, foot)), d };
        });
      }
      const hit = best as { q: Vec2; n: Vec2; d: number } | null;
      if (hit && hit.d < 30 && hit.d > 1e-3) back(add(hit.q, hit.n, 0), hit.n);
    }
    return out;
  }
  for (const b of blds) {
    const { width: w, depth: d } = b.doc.hall;
    const centre = toSite(b, { x: w / 2, y: d / 2 });
    for (const g of b.doc.hall.openings) {
      if (g.kind !== 'gate') continue;
      const A = toSite(b, g.a), B = toSite(b, g.b), m = { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2 };
      const u = unit(sub(B, A));
      let n = { x: -u.y, y: u.x };
      if (dot(sub(m, centre), n) < 0) n = { x: -n.x, y: -n.y };
      const span = Math.hypot(B.x - A.x, B.y - A.y);
      const fit = Math.max(1, Math.min(4, Math.floor((span + 1.5) / (a.size.w + 1.5))));
      for (let k = 0; k < fit; k++) back(add(m, u, (k - (fit - 1) / 2) * (a.size.w + 1.5)), n);
    }
  }
  return out;
}

/** Open ground round a target outline (or point), nearest first, within `reach` metres. */
export function nearSlots(target: Vec2[], a: AssetDef, spacing: Spacing, reach: number, rotation?: number): Slot[] {
  const poly = target.length > 2 ? target : null;
  const edge = poly ? longestEdge(poly) : 0;
  const u = poly ? unit(sub(poly[(edge + 1) % poly.length], poly[edge])) : { x: 1, y: 0 };
  const v = { x: -u.y, y: u.x };
  const rot = rotation ?? facing(v);
  const extU = extent(a.size, rot, u) + spacing.side, extV = extent(a.size, rot, v) + spacing.end;
  const c = target.reduce((s, q) => add(s, q, 1 / target.length), { x: 0, y: 0 });
  const r = Math.max(...target.map(q => Math.hypot(q.x - c.x, q.y - c.y))) + reach;
  const ni = Math.ceil(r / extU), nj = Math.ceil(r / extV);
  const gap = (q: Vec2) => {
    if (poly && pointInPoly(q, poly)) return 0;
    let best = Infinity;
    const pts = poly ?? target;
    for (let i = 0; i < pts.length; i++) {
      const s = pts[i], e = pts[(i + 1) % pts.length];
      const dx = e.x - s.x, dy = e.y - s.y, l2 = dx * dx + dy * dy;
      const t = l2 > 0 && pts.length > 1 ? Math.max(0, Math.min(1, ((q.x - s.x) * dx + (q.y - s.y) * dy) / l2)) : 0;
      best = Math.min(best, Math.hypot(q.x - s.x - t * dx, q.y - s.y - t * dy));
    }
    return best;
  };
  const out: (Slot & { g: number })[] = [];
  for (let i = -ni; i <= ni; i++) for (let j = -nj; j <= nj; j++) {
    const position = add(add(c, u, i * extU), v, j * extV);
    const g = gap(position);
    if (g <= reach && !(poly && g === 0)) out.push({ position, rotation: rot, g });
  }
  return out.sort((s, t) => s.g - t.g).map(({ position, rotation: rr }) => ({ position, rotation: rr }));
}

/** Book spots in order until `count` are taken; returns the accepted ones. */
export function take(slots: Slot[], a: AssetDef, count: number, check: Checker): Slot[] {
  const got: Slot[] = [];
  for (const s of slots) {
    if (got.length >= count) break;
    const fp = footprint({ position: s.position, rotation: s.rotation, size: a.size });
    if (check.issue(fp)) continue;
    check.take(fp);
    got.push(s);
  }
  return got;
}
