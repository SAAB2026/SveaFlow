import type { AssetDef, Building, BuildingKind, Hall, Id, Item, Project, Vec2, Zone, ZoneKind } from '../../core/types';
import { uid, type Op } from '../../core/store';
import { bounds, footprint, polysOverlap } from '../../core/geometry';
import { buildingFootprint, resolvedBuildings } from '../../core/site';
import { blockingZones, entersZone, labelPrefix, shareHeight } from '../../core/snap';
import { MAX_HALL, MIN_HALL, OPENING_SPEC } from '../../core/hallEdit';
import { getAsset } from '../../catalog/catalog';
import { KIND_COLOR, isSiteAsset } from '../../catalog/siteCatalog';
import { corridor, hall as hallOf, opening, zone as zoneOf } from '../../data/presets/kit';
import { MAX_LEVELS, clearHeight, elevationFor, levelCount, levelOf } from '../../core/levels';
import { elementBox } from './snapshot';
import { keepoutsFor } from './keepouts';
import { LIMITS, type Box, type Intents, type NewBuilding } from './protocol';

// Checks everything a script recorded against the real layout and turns what passes into store ops for one
// undo step. Nothing is trusted from the sandbox: every number, id and asset is looked up again here.

export type Reason = 'outside' | 'overlap' | 'zone' | 'tall' | 'locked' | 'asset' | 'building' | 'level' | 'missing' | 'invalid';
export const REASON_TEXT: Record<Reason, string> = {
  outside: 'outside the building', overlap: 'overlapping', zone: 'in a blocked zone', tall: 'too tall for the deck',
  locked: 'locked', asset: 'unknown asset', building: 'building not built', level: 'no such level', missing: 'not found', invalid: 'bad values',
};

export interface Built { ref: string; id: Id; name: string; kind: string; w: number; d: number; h: number; levels: number; levelHeight: number; origin: Vec2; auto: boolean }
export interface PlacedGroup { building: string; asset: string; count: number; perLevel: number[]; first: string; last: string }
export interface Rejection { what: 'place' | 'move' | 'remove' | 'zone'; reason: Reason; count: number; example: string }
export interface Plan {
  ops: Op[];
  built: Built[];
  refused: { name: string; why: string }[];
  placed: PlacedGroup[];
  moved: number;
  removed: number;
  zones: number;
  rejected: Rejection[];
  grown: { width: number; depth: number } | null;
  /** Ids taken off the plan (to drop from the selection). */
  gone: Id[];
  /** Middle of the changes in the open building, for the pilot's hand. */
  focus: Vec2 | null;
  /** The building to show on the site afterwards: the last one built, else another building that changed. */
  show: Id | null;
}

const EPS = 1e-6;
const CELL = 8;
/** Metres kept clear around a building the script asked to be put anywhere. */
const MARGIN = 6;
/** Site elements a new building may stand on. */
const SOFT = new Set(['lawn', 'fence', 'compass', 'pen']);
const KINDS = new Set<string>(['workshop', 'assembly', 'warehouse', 'office', 'paint', 'utility', 'hangar', 'composite', 'parking']);
const ZONE_KINDS = new Set<string>(['work', 'storage', 'loading', 'keepout', 'safety', 'corridor', 'room']);

const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
const turn = (d: number) => r4(((d % 360) + 360) % 360);
/** A name the program gave, trimmed to what a label can hold. */
const nameOf = (v: unknown, fallback: string) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 60) : fallback);
const finite = (...v: unknown[]) => v.every(x => typeof x === 'number' && Number.isFinite(x));
const meets = (a: Box, b: Box, gap = 0) => a.x0 < b.x1 + gap - EPS && b.x0 < a.x1 + gap - EPS && a.y0 < b.y1 + gap - EPS && b.y0 < a.y1 + gap - EPS;
const cap1 = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const at = (v: Vec2) => `${Math.round(v.x * 10) / 10},${Math.round(v.y * 10) / 10}`;

// ---------------------------------------------------------------- deck index (spatial hash per deck)

interface Body { id: Id; poly: Vec2[]; bb: Box; elevation: number; size: Item['size'] }

function deckIndex() {
  const cells = new Map<string, Set<Body>>();
  const keys = (bb: Box) => {
    const out: string[] = [];
    for (let i = Math.floor(bb.x0 / CELL); i <= Math.floor(bb.x1 / CELL); i++)
      for (let j = Math.floor(bb.y0 / CELL); j <= Math.floor(bb.y1 / CELL); j++) out.push(`${i},${j}`);
    return out;
  };
  /** Bodies on this deck that `b` would collide with (the first one only when `first`). */
  const clashes = (b: Body, first = false): Body[] => {
    const seen = new Set<Body>(), out: Body[] = [];
    for (const k of keys(b.bb)) for (const o of cells.get(k) ?? []) {
      if (o.id === b.id || seen.has(o)) continue;
      seen.add(o);
      if (meets(b.bb, o.bb) && shareHeight(b, o) && polysOverlap(b.poly, o.poly)) { out.push(o); if (first) return out; }
    }
    return out;
  };
  return {
    add(b: Body) { for (const k of keys(b.bb)) { let s = cells.get(k); if (!s) cells.set(k, (s = new Set())); s.add(b); } },
    remove(b: Body) { for (const k of keys(b.bb)) cells.get(k)?.delete(b); },
    hits: (b: Body) => clashes(b, true).length > 0,
    clashes,
  };
}
type DeckIndex = ReturnType<typeof deckIndex>;

const bodyOf = (i: Item): Body => { const poly = footprint(i); return { id: i.id, poly, bb: bounds(poly), elevation: i.elevation, size: i.size }; };

// ---------------------------------------------------------------- one building's working state

interface Doc {
  id: Id; name: string; hall: Hall; isNew: boolean;
  items: Map<Id, Item>;
  zones: Zone[];
  flows: Building['doc']['flows'];
  /** Zones nothing may stand in on any deck floor, including ones the script adds. */
  blocking: Zone[];
  decks: DeckIndex[];
  bodies: Map<Id, { body: Body; level: number }>;
  adds: Item[]; removes: Set<Id>; patches: Map<Id, Partial<Item>>; newZones: Zone[];
  labels: Map<string, number>;
}

function docOf(id: Id, name: string, hall: Hall, items: Item[], zones: Zone[], flows: Doc['flows'], isNew: boolean): Doc {
  const decks = Array.from({ length: levelCount(hall) }, deckIndex);
  const bodies = new Map<Id, { body: Body; level: number }>();
  const labels = new Map<string, number>();
  for (const i of items) {
    const level = levelOf(i, hall);
    const body = bodyOf(i);
    decks[level].add(body);
    bodies.set(i.id, { body, level });
    const m = /^([A-Za-z]+)(\d+)$/.exec(i.label);
    if (m) labels.set(m[1], Math.max(labels.get(m[1]) ?? 0, +m[2]));
  }
  return {
    id, name, hall, isNew, items: new Map(items.map(i => [i.id, i])), zones, flows, blocking: blockingZones({ zones } as Project), decks, bodies,
    adds: [], removes: new Set(), patches: new Map(), newZones: [], labels,
  };
}

/** Why an item may not stand where it is on `level`, or null when it may. */
function issue(doc: Doc, item: Item, level: number, body: Body): Reason | null {
  const { hall } = doc;
  if (body.bb.x0 < -EPS || body.bb.y0 < -EPS || body.bb.x1 > hall.width + EPS || body.bb.y1 > hall.depth + EPS) return 'outside';
  if (item.elevation - elevationFor(level, hall) + item.size.h > clearHeight(hall) + EPS) return 'tall';
  // Zones belong to the plan, so they hold on every deck for whatever stands on the deck floor.
  if (item.elevation - elevationFor(level, hall) < EPS && doc.blocking.some(z => entersZone(body.poly, z.polygon))) return 'zone';
  return doc.decks[level].hits(body) ? 'overlap' : null;
}

/** One rejected item with the fact that explains it: where it was, and the deck height or hall size when that is the cause. */
function example(doc: Doc, who: string, item: Item, level: number, why: Reason): string {
  const where = `${who} at ${at(item.position)}${doc.decks.length > 1 ? ` level ${level}` : ''}`;
  if (why === 'tall') return `${item.name} ${item.size.h} m high, ${doc.name} has ${r4(clearHeight(doc.hall))} m clear per deck`;
  if (why === 'outside') return `${where}, ${doc.name} is ${doc.hall.width} × ${doc.hall.depth} m`;
  return where;
}

// ---------------------------------------------------------------- new buildings

function newHall(nb: NewBuilding): Hall {
  const { w, d, h, levels, levelHeight } = nb;
  const big = nb.kind === 'hangar';
  const base: Hall = { ...hallOf(w, d, h, []), ...(levels > 1 ? { levels, levelHeight } : {}) };
  const gw = r4(Math.min(w - 2, big ? Math.round(w * 0.6) : nb.kind === 'parking' ? 7 : OPENING_SPEC.gate.width));
  const gh = r4(Math.min(clearHeight(base), big ? h - 2 : OPENING_SPEC.gate.height));
  return { ...base, openings: [opening('o_gate', 'gate', `Gate ${gw} × ${gh} m`, r4((w - gw) / 2), d, r4((w + gw) / 2), d, gh)] };
}

function uniqueName(name: string, taken: Set<string>): string {
  let n = 2, out = name;
  while (taken.has(out)) out = `${name} ${n++}`;
  taken.add(out);
  return out;
}

/** A free corner for a w × d building on the site, closest to the existing buildings, or null. */
function freeSpot(site: { width: number; depth: number }, taken: Box[], blocked: Box[], w: number, d: number): Vec2 | null {
  const cx = taken.reduce((s, b) => s + b.x0 + b.x1, 0) / (2 * (taken.length || 1)) || site.width / 2;
  const cy = taken.reduce((s, b) => s + b.y0 + b.y1, 0) / (2 * (taken.length || 1)) || site.depth / 2;
  let best: Vec2 | null = null, bestD = Infinity;
  // About 300 steps across the longer side, never finer than 2 m: a grown site stays quick to search.
  const step = Math.max(2, Math.ceil(Math.max(site.width, site.depth) / 300));
  for (let y = MARGIN; y + d + MARGIN <= site.depth; y += step)
    for (let x = MARGIN; x + w + MARGIN <= site.width; x += step) {
      const bb = { x0: x, y0: y, x1: x + w, y1: y + d };
      if (taken.some(t => meets(t, bb, MARGIN)) || blocked.some(t => meets(t, bb, 1))) continue;
      const dist = Math.hypot(x + w / 2 - cx, y + d / 2 - cy);
      if (dist < bestD) { bestD = dist; best = { x, y }; }
    }
  return best;
}

// ---------------------------------------------------------------- the plan

export function plan(p: Project, input: Intents): Plan {
  // The sandbox caps these too; a program that tampers with its own record still gets no more than the limits.
  const rec: Intents = {
    buildings: input.buildings.slice(0, LIMITS.buildings), places: input.places.slice(0, LIMITS.places),
    edits: input.edits.slice(0, LIMITS.edits), zones: input.zones.slice(0, LIMITS.zones), logs: [],
  };
  const all = resolvedBuildings(p);
  const docs = new Map<string, Doc>();
  const rejected = new Map<string, Rejection>();
  const reject = (what: Rejection['what'], reason: Reason, example: string) => {
    const key = `${what}:${reason}`;
    const r = rejected.get(key);
    if (r) r.count++; else rejected.set(key, { what, reason, count: 1, example });
  };
  const docFor = (ref: string): Doc | undefined => {
    const known = docs.get(ref);
    if (known) return known;
    const b = all.find(q => q.id === ref);
    if (!b) return undefined;
    const doc = docOf(b.id, b.name, b.doc.hall, b.doc.items, b.doc.zones, b.doc.flows, false);
    docs.set(ref, doc);
    return doc;
  };

  // New buildings first, so placements can land in them.
  const site = { width: p.site.width, depth: p.site.depth };
  const taken = all.map(b => bounds(buildingFootprint(b)));
  const blocked = p.site.elements.filter(e => !SOFT.has(e.kind)).flatMap(e => { const b = elementBox(e); return b ? [b] : []; });
  const names = new Set(p.buildings.map(b => b.name));
  const built: Built[] = [], refused: Plan['refused'] = [];
  for (const nb of rec.buildings) {
    const name = nameOf(nb.name, 'New building');
    const sane = finite(nb.w, nb.d, nb.h, nb.levels, nb.levelHeight) && KINDS.has(nb.kind)
      && nb.w >= MIN_HALL && nb.d >= MIN_HALL && nb.w <= MAX_HALL && nb.d <= MAX_HALL
      && Number.isInteger(nb.levels) && nb.levels >= 1 && nb.levels <= MAX_LEVELS && nb.levelHeight >= 2 && nb.levelHeight <= LIMITS.maxLevelHeight && nb.h >= 2 && nb.h <= 300;
    if (!sane) { refused.push({ name, why: 'bad size or kind' }); continue; }
    let origin: Vec2;
    const auto = nb.x === undefined || nb.y === undefined;
    if (!auto) {
      // The corner must lie on the site; the building may run past its edge and the site grows to hold it.
      if (!finite(nb.x, nb.y) || nb.x! < 0 || nb.y! < 0 || nb.x! > site.width || nb.y! > site.depth) {
        refused.push({ name, why: `corner outside the site (${site.width} × ${site.depth} m); omit x, y for a free spot` });
        continue;
      }
      origin = { x: nb.x!, y: nb.y! };
      const bb = { x0: origin.x, y0: origin.y, x1: origin.x + nb.w, y1: origin.y + nb.d };
      if (taken.some(t => meets(t, bb))) { refused.push({ name, why: `overlaps another building at ${at(origin)}` }); continue; }
    } else {
      origin = freeSpot(site, taken, blocked, nb.w, nb.d)
        ?? { x: Math.max(site.width, ...taken.map(t => t.x1)) + MARGIN, y: MARGIN };
    }
    site.width = Math.max(site.width, Math.ceil(origin.x + nb.w + MARGIN));
    site.depth = Math.max(site.depth, Math.ceil(origin.y + nb.d + MARGIN));
    taken.push({ x0: origin.x, y0: origin.y, x1: origin.x + nb.w, y1: origin.y + nb.d });
    const id = uid('b');
    const unique = uniqueName(name, names);
    const reserved = keepoutsFor(nb).map(k => zoneOf(uid('z'), k.name, 'keepout', k.box.x0, k.box.y0, k.box.x1, k.box.y1, { hard: true }));
    docs.set(nb.ref, docOf(id, unique, newHall(nb), [], reserved, [], true));
    built.push({ ref: nb.ref, id, name: unique, kind: nb.kind, w: nb.w, d: nb.d, h: nb.h, levels: nb.levels, levelHeight: nb.levelHeight, origin, auto });
  }

  // Moves and removals of existing items. Removals first, then every mover leaves its spot at once, so a set moved
  // together (a row shifted by a metre) is checked against what stays, not against its own old positions.
  let moved = 0, removed = 0;
  interface Move { doc: Doc; item: Item; from: { body: Body; level: number }; next: Item; body: Body; level: number; why: Reason | null }
  const moves: Move[] = [];
  const latest = new Map<string, Intents['edits'][number]>();
  for (const e of rec.edits) latest.set(`${e.b}|${e.id}`, e);
  for (const e of latest.values()) {
    const what = 'remove' in e ? 'remove' : 'move';
    const doc = typeof e.b === 'string' ? docFor(e.b) : undefined;
    const item = typeof e.id === 'string' ? doc?.items.get(e.id) : undefined;
    if (!doc || !item || doc.isNew) { reject(what, 'missing', String(e.id).slice(0, 60)); continue; }
    if (item.locked) { reject(what, 'locked', item.label); continue; }
    const from = doc.bodies.get(item.id)!;
    if ('remove' in e) {
      doc.decks[from.level].remove(from.body);
      doc.bodies.delete(item.id);
      doc.removes.add(item.id);
      removed++;
      continue;
    }
    if (!finite(e.x, e.y, e.z, e.r, e.level)) { reject('move', 'invalid', item.label); continue; }
    if (!Number.isInteger(e.level) || e.level < 0 || e.level >= doc.decks.length) { reject('move', 'level', item.label); continue; }
    const next: Item = { ...item, position: { x: r4(e.x), y: r4(e.y) }, rotation: turn(e.r), elevation: r4(elevationFor(e.level, doc.hall) + Math.max(0, e.z)) };
    moves.push({ doc, item, from, next, body: bodyOf(next), level: e.level, why: null });
  }
  for (const m of moves) m.doc.decks[m.from.level].remove(m.from.body);
  const byBody = new Map<Body, Move>();
  for (const m of moves) {
    m.why = issue(m.doc, m.next, m.level, m.body);
    if (!m.why) { m.doc.decks[m.level].add(m.body); byBody.set(m.body, m); }
  }
  // A mover that stays takes its old spot back; any mover that landed there stays too, and so on.
  let back = moves.filter(m => m.why);
  while (back.length) {
    const more: Move[] = [];
    for (const m of back) {
      for (const o of m.doc.decks[m.from.level].clashes(m.from.body)) {
        const other = byBody.get(o);
        if (!other) continue;
        other.why = 'overlap';
        byBody.delete(o);
        other.doc.decks[other.level].remove(other.body);
        more.push(other);
      }
      m.doc.decks[m.from.level].add(m.from.body);
    }
    back = more;
  }
  for (const m of moves) {
    if (m.why) { reject('move', m.why, example(m.doc, m.item.label, m.next, m.level, m.why)); continue; }
    m.doc.bodies.set(m.item.id, { body: m.body, level: m.level });
    m.doc.patches.set(m.item.id, { position: m.next.position, rotation: m.next.rotation, elevation: m.next.elevation });
    moved++;
  }

  // Zones, before placements so new corridors and keep-outs are kept clear.
  let zones = 0;
  for (const z of rec.zones) {
    const doc = typeof z.b === 'string' ? docFor(z.b) : undefined;
    if (!doc) { reject('zone', 'building', nameOf(z.name, String(z.kind))); continue; }
    if (!finite(z.x0, z.y0, z.x1, z.y1) || !ZONE_KINDS.has(z.kind)) { reject('zone', 'invalid', nameOf(z.name, String(z.kind))); continue; }
    const x0 = Math.max(0, z.x0), y0 = Math.max(0, z.y0), x1 = Math.min(doc.hall.width, z.x1), y1 = Math.min(doc.hall.depth, z.y1);
    if (x1 - x0 < 0.5 || y1 - y0 < 0.5) { reject('zone', 'outside', nameOf(z.name, z.kind)); continue; }
    const kind = z.kind as ZoneKind, name = nameOf(z.name, `${cap1(kind)} zone`);
    const zone = kind === 'corridor'
      ? corridor(uid('z'), name, x0, y0, x1, y1, r4(Math.min(x1 - x0, y1 - y0)))
      : zoneOf(uid('z'), name, kind, x0, y0, x1, y1, kind === 'keepout' ? { hard: true } : {});
    doc.newZones.push(zone);
    if (blockingZones({ zones: [zone] } as Project).length) doc.blocking.push(zone);
    zones++;
  }

  // Placements.
  const assets = new Map<string, AssetDef | null>();
  const assetOf = (id: string) => {
    if (!assets.has(id)) { const a = getAsset(id, p.library); assets.set(id, a && !isSiteAsset(a) ? a : null); }
    return assets.get(id)!;
  };
  for (const pl of rec.places) {
    const doc = typeof pl.b === 'string' ? docFor(pl.b) : undefined;
    if (!doc) { reject('place', 'building', String(pl.a).slice(0, 60)); continue; }
    const a = typeof pl.a === 'string' ? assetOf(pl.a) : null;
    if (!a) { reject('place', 'asset', String(pl.a).slice(0, 60)); continue; }
    if (!finite(pl.x, pl.y, pl.z, pl.r, pl.level)) { reject('place', 'invalid', a.name); continue; }
    if (!Number.isInteger(pl.level) || pl.level < 0 || pl.level >= doc.decks.length) { reject('place', 'level', `${a.name} level ${pl.level}`); continue; }
    const prefix = labelPrefix(a.category);
    const n = (doc.labels.get(prefix) ?? 0) + 1;
    const item: Item = {
      id: uid('it'), assetId: a.id, label: `${prefix}${n}`, name: nameOf(pl.name, a.name),
      position: { x: r4(pl.x), y: r4(pl.y) }, rotation: turn(pl.r), elevation: r4(elevationFor(pl.level, doc.hall) + Math.max(0, pl.z)),
      size: { ...a.size }, color: a.color, props: {}, provenance: { ...a.provenance },
    };
    const body = bodyOf(item);
    const why = issue(doc, item, pl.level, body);
    if (why) { reject('place', why, example(doc, a.name, item, pl.level, why)); continue; }
    doc.labels.set(prefix, n);
    doc.decks[pl.level].add(body);
    doc.bodies.set(item.id, { body, level: pl.level });
    doc.adds.push(item);
  }

  // Ops: the site grows first, new buildings arrive whole, other buildings are opened in turn and the open one restored.
  const ops: Op[] = [];
  const grown = site.width > p.site.width || site.depth > p.site.depth ? { ...site } : null;
  if (grown) ops.push({ t: 'setSite', site: { ...p.site, width: grown.width, depth: grown.depth } });
  for (const b of built) {
    const doc = docs.get(b.ref)!;
    ops.push({ t: 'addBuilding', building: {
      id: b.id, name: b.name, kind: b.kind as BuildingKind, origin: b.origin, rotation: 0,
      color: KIND_COLOR[b.kind as BuildingKind] ?? '#64748b',
      doc: { hall: doc.hall, zones: [...doc.zones, ...doc.newZones], items: doc.adds, flows: [] },
    } });
  }
  const edited = [...docs.values()].filter(d => !d.isNew && (d.adds.length || d.removes.size || d.patches.size || d.newZones.length))
    .sort((a, b) => (a.id === p.activeBuildingId ? -1 : b.id === p.activeBuildingId ? 1 : 0));
  for (const doc of edited) {
    if (doc.id !== p.activeBuildingId) ops.push({ t: 'enterBuilding', id: doc.id });
    if (doc.removes.size) {
      ops.push({ t: 'removeItems', ids: [...doc.removes] });
      const flows = doc.flows.map(f => ({ ...f, steps: f.steps.filter(s => !doc.removes.has(s.itemId)) }));
      if (flows.some((f, k) => f.steps.length !== doc.flows[k].steps.length)) ops.push({ t: 'setFlows', flows });
    }
    if (doc.patches.size) ops.push({ t: 'updateItems', patches: [...doc.patches].map(([id, patch]) => ({ id, patch })) });
    if (doc.adds.length) ops.push({ t: 'addItems', items: doc.adds });
    if (doc.newZones.length) ops.push({ t: 'setZones', zones: [...doc.zones, ...doc.newZones] });
  }
  if (edited.some(d => d.id !== p.activeBuildingId)) ops.push({ t: 'enterBuilding', id: p.activeBuildingId });

  // What landed, per building and asset, with counts per level.
  const placed: PlacedGroup[] = [];
  for (const doc of docs.values()) {
    const groups = new Map<string, Item[]>();
    for (const i of doc.adds) { const g = groups.get(i.assetId); if (g) g.push(i); else groups.set(i.assetId, [i]); }
    for (const [assetId, list] of groups) {
      const perLevel = Array.from({ length: doc.decks.length }, () => 0);
      for (const i of list) perLevel[levelOf(i, doc.hall)]++;
      placed.push({ building: doc.name, asset: assetOf(assetId)!.name, count: list.length, perLevel, first: list[0].label, last: list[list.length - 1].label });
    }
  }

  const active = docs.get(p.activeBuildingId);
  const spots = active ? [...active.adds.map(i => i.position), ...[...active.patches.values()].flatMap(q => (q.position ? [q.position] : []))] : [];
  const focus = spots.length
    ? { x: spots.reduce((s, v) => s + v.x, 0) / spots.length, y: spots.reduce((s, v) => s + v.y, 0) / spots.length }
    : null;
  const gone = [...docs.values()].flatMap(d => [...d.removes]);
  const show = built.at(-1)?.id ?? edited.find(d => d.id !== p.activeBuildingId)?.id ?? null;
  return { ops, built, refused, placed, moved, removed, zones, rejected: [...rejected.values()], grown, gone, focus, show };
}
