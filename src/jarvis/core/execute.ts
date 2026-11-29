import type { AssetDef, Building, BuildingKind, Comment, Flow, Id, Item, Project, Vec2, Zone, ZoneKind } from '../../core/types';
import { applyOp, useStore, type Op } from '../../core/store';
import { getAsset } from '../../catalog/catalog';
import { bounds, footprint, polygonArea, polysOverlap, rect } from '../../core/geometry';
import { useJarvis, type PlanPoint } from '../contract';
import { jumpPlaces, type AppCommand, type ExportKind } from '../../ai/commands';
import { knownAssets, norm, resolveAsset, resolveTarget } from '../../ai/parse';
import { rank, score, type Place } from '../../nav/place';
import { activeBuilding, buildingFootprint, enterBuilding, resolvedBuildings, toSite } from '../../core/site';
import { carryRiders, groupAction, removeAction, rotateAction, rotateBuildingOps, swapAction } from '../../core/actions';
import { MAX_HALL, MIN_HALL, resizeHall, resizeOps, openingOnWall, openingClash, addOpening, removeOpening, nextName, type Side as WallSide } from '../../core/hallEdit';
import { corridorWidth, findConflicts } from '../../analysis/checks';
import { allStatuses, type Reason } from '../../analysis/status';
import { spokenName, words } from './text';
import { goTo } from '../../nav/goTo';
import { classify } from './classify';
import { resolveDeixis } from './deixis';
import { liveRefs, remember } from './context';
import {
  LEAD_MS, MAX_DECKS, baySpots, plan as planLayout, dropItems, fullLine, inBuilding, makeBuilding, placeElsewhere, relaxedLine, runAct, runApp, runLayout, runNudge,
  settle, siteBlocker, siteOpsFor, siteSpot, siteTarget, wait, type Made, type Outcome, type SiteSpot,
} from './act';
import { assetGrounded } from './grounded';
import { layoutScore } from '../../analysis/score';
import type { PlanProposal } from '../../ai/planner';
import { MAX_COUNT, arrangeItems, hallSide, packFloor, type Anchor, type Arrange, type Floor, type Pack, type Side } from './arrange';
import { assetByWord, decksOf, findBuilding, kindOfWords, matchItems, type Where } from '../ontology';

// Runs one brain tool call (JARVIS_TOOLS) against the live layout and reports what happened, both as a short
// spoken line and as a compact account for the model of what changed, what failed and why.

export interface ToolCall { id?: string; name: string; input: Record<string, unknown> }
export interface ExecResult {
  ok: boolean;
  /** Spoken confirmation, a few words. */
  line: string;
  /** What happened, with the reason when it failed (for the panel). */
  text: string;
  /**
   * For the model: what changed (tags, counts, building, deck, rounded positions), what failed and why, and the one
   * fact that helps the next step. execute() sets it on every result, at most RESULT_MAX characters.
   */
  result?: string;
  /** Only part of the work was done (fewer placed than asked, some items stayed, some names not found). */
  partial?: boolean;
  /** The layout changed (placed, moved, turned or removed something). */
  edit?: boolean;
  /** Moved through history (undo or redo): the turn must not be folded into one step. */
  history?: boolean;
}

export const RESULT_MAX = 800;
/** Most copies one call places. */
export const MAX_BULK = 5000;

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
/** A finite number, also when it arrives as a numeric string ("500"); undefined otherwise. */
const num = (v: unknown) => { const n = typeof v === 'string' && v.trim() ? Number(v) : v; return typeof n === 'number' && Number.isFinite(n) ? n : undefined; };
/** A name or text from the brain, one line, at most `max` characters (names land in labels and spoken lines). */
const label = (v: unknown, max = 60) => str(v).replace(/\s+/g, ' ').slice(0, max).trim();
const int = (v: unknown) => { const n = num(v); return n === undefined ? undefined : Math.round(n); };
const pointOf = (v: unknown): Vec2 | undefined => {
  const o = v as { x?: unknown; y?: unknown } | undefined;
  return o && num(o.x) !== undefined && num(o.y) !== undefined ? { x: num(o.x)!, y: num(o.y)! } : undefined;
};
const tagOf = (it: Pick<Item, 'label' | 'name'>) => it.label || it.name;
const view = () => { const s = useStore.getState(); return { view: s.view, theme: s.theme }; };
const result = (o: Outcome, edit = false): ExecResult => ({ ok: o.ok, line: o.line, text: o.ok ? o.line : o.detail ?? o.line, edit: o.ok && edit });
const fail = (line: string, detail?: string): ExecResult => result(settle({ ok: false, line, detail }));
const cap1 = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const r1 = (v: number) => (Math.round(v * 10) / 10).toFixed(1).replace(/\.0$/, '').replace(/^-0$/, '0');
const xy = (v: Vec2) => `${r1(v.x)},${r1(v.y)}`;
const J = () => useJarvis.getState();
const COUNT = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];
const countWord = (n: number) => COUNT[n] ?? String(n);
const plural = (s: string) => (/(aircraft|craft|sheep)$/i.test(s) ? s : /(s|x|z|ch|sh)$/i.test(s) ? `${s}es` : `${s}s`);
const shortName = (name: string) => spokenName(name).split(',')[0].split(/\s+/).filter(Boolean).slice(0, 2).join(' ').toLowerCase().replace(/\bcnc\b/, 'CNC').replace(/\beur\b/, 'EUR').replace(/\bagv\b/, 'AGV');
const deckWord = (n: number) => (n === 1 ? 'one deck' : `${n} decks`);
const KINDS: BuildingKind[] = ['workshop', 'assembly', 'warehouse', 'office', 'paint', 'utility', 'hangar', 'composite', 'parking'];
type Dir = 'north' | 'south' | 'east' | 'west';
const dirOf = (v: unknown): Dir | undefined => { const s = str(v); return s === 'north' || s === 'south' || s === 'east' || s === 'west' ? s : undefined; };

/** A name from the brain, with pointing words resolved ("this", "here"). */
function named(phrase: string): { text: string; point?: PlanPoint } {
  const d = resolveDeixis(phrase, liveRefs());
  return { text: d.text, point: d.point };
}

function findItem(phrase: string, p: Pick<Project, 'items' | 'zones' | 'hall'>): Item | undefined {
  const q = phrase.trim().toLowerCase();
  if (!q) return undefined;
  const exact = p.items.find(i => i.label.toLowerCase() === q) ?? p.items.find(i => i.name.toLowerCase() === q);
  if (exact) return exact;
  const t = resolveTarget(phrase, p as Project);
  if (t?.kind === 'item') return p.items.find(i => i.id === t.id);
  // "M4 band saw" or "the band saw": the first word as a tag, or a name that fits one item only.
  const first = q.split(/\s+/)[0];
  const byTag = p.items.find(i => i.label.toLowerCase() === first);
  if (byTag) return byTag;
  const hits = p.items.filter(i => norm(i.name).includes(norm(q)));
  return hits.length === 1 ? hits[0] : undefined;
}

/** Items a plain name fits equally ("workbench" with four benches): the brain must say which. Empty for tags and unique names. */
function namesMany(phrase: string, p: Pick<Project, 'items'>): Item[] {
  const q = norm(phrase).trim().replace(/^(the|a|an)\s+/, '');
  if (!q) return [];
  const words = q.split(/\s+/);
  if (p.items.some(i => words.includes(i.label.toLowerCase()))) return [];
  const exact = p.items.filter(i => norm(i.name).trim() === q);
  if (exact.length) return exact.length > 1 ? exact : [];
  const hits = p.items.filter(i => norm(i.name).includes(q));
  return hits.length > 1 ? hits : [];
}

/** "Workbench names 4 items (A1, A2, A3, A4): name one tag." */
const whichOne = (phrase: string, many: Item[]) =>
  `"${cut(phrase, 40)}" names ${many.length} items (${many.slice(0, 6).map(tagOf).join(', ')}${many.length > 6 ? ', ...' : ''}): name one tag, or use bulk for all of them.`;

function findZone(phrase: string, p: Pick<Project, 'zones'>): Zone | undefined {
  const q = norm(phrase);
  if (!q) return undefined;
  return p.zones.find(z => norm(z.name) === q)
    ?? p.zones.find(z => norm(spokenName(z.name)) === q)
    ?? p.zones.find(z => norm(z.name).includes(q) || q.includes(norm(spokenName(z.name))));
}

function anchorOf(phrase: string, p: Project): Anchor | null | undefined {
  if (!phrase) return undefined;
  const n = named(phrase);
  if (n.point) return { kind: 'point', at: n.point };
  const it = findItem(n.text, p);
  if (it) return { kind: 'item', item: it };
  const z = findZone(n.text, p);
  if (z) return { kind: 'zone', zone: z };
  const t = resolveTarget(n.text, p);
  if (t?.kind === 'zone') { const zz = p.zones.find(x => x.id === t.id); if (zz) return { kind: 'zone', zone: zz }; }
  if (t?.kind === 'opening') { const o = p.hall.openings.find(x => x.id === t.id); if (o) return { kind: 'point', at: { x: (o.a.x + o.b.x) / 2, y: (o.a.y + o.b.y) / 2 } }; }
  return null;
}

const openOf = (p: Project): Building | undefined => resolvedBuildings(p).find(b => b.id === p.activeBuildingId);
const buildingList = (p: Project) => p.buildings.map(b => b.name).join(', ');
/** A building's content as a project, so item and zone lookups work in any building. */
const sceneOf = (p: Project, b: Building): Project => (b.id === p.activeBuildingId ? p : { ...p, hall: b.doc.hall, zones: b.doc.zones, items: b.doc.items, flows: b.doc.flows });
const centreOf = (pts: Vec2[]): Vec2 => { const b = bounds(pts); return { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 }; };
const itemsCentre = (items: Item[]): PlanPoint | null => (items.length ? centreOf(items.map(i => i.position)) : null);

async function runCommand(phrase: string): Promise<ExecResult> {
  const s = useStore.getState();
  const d = classify(phrase, s.project, { ...view(), smart: false, refs: liveRefs() });
  if (d.route !== 'reflex') return { ok: false, line: 'Command not understood.', text: `Not understood: ${phrase}. Use the structured tools instead.` };
  const lines: string[] = [], texts: string[] = [];
  let ok = true;
  for (const a of d.acts) {
    const o = await runAct(a);
    lines.push(o.line);
    texts.push(o.ok ? o.line : o.detail ?? o.line);
    if (!o.ok) ok = false;
  }
  const edit = d.acts.some(a => a.kind === 'nudge' || (a.kind === 'layout' && a.intent.kind !== 'checkCorridor'));
  const history = d.acts.some(a => a.kind === 'history' || (a.kind === 'app' && (a.cmd.kind === 'undo' || a.cmd.kind === 'redo')));
  return { ok, line: lines.join(' '), text: texts.join(' '), edit, history };
}

/**
 * Apply ops as one undo step after the hand starts moving. The ops were worked out on the layout as it was: when
 * something else changed it meanwhile, nothing is applied and the result is false.
 */
async function commitOps(ops: Op[], name: string, at: PlanPoint | null, gesture: 'point' | 'place' = 'point'): Promise<boolean> {
  const base = useStore.getState().project;
  J().set({ gesture, target: at });
  await wait(LEAD_MS);
  if (useStore.getState().project !== base) { J().set({ gesture: 'shake' }); return false; }
  useStore.getState().apply(ops, name);
  J().set({ gesture: 'nod' });
  return true;
}

/** The layout changed under a call: nothing was applied. */
const changedUnder = () => fail('The layout changed.', 'The layout changed while this ran, so nothing was applied. Look again and repeat the call.');

async function applyStep(ops: Op[], name: string, at: PlanPoint | null, line: string, gesture: 'point' | 'place' = 'point'): Promise<ExecResult> {
  if (!await commitOps(ops, name, at, gesture)) return changedUnder();
  return { ok: true, line, text: line, edit: true };
}

// ---------------------------------------------------------------- placing

function assetFor(name: string, p: Project): AssetDef | undefined {
  const exact = knownAssets(p).find(a => norm(a.name) === norm(name)) ?? assetByWord(name, p.library);
  if (exact) return exact;
  const a = resolveAsset(name, p);
  return a && assetGrounded(name, a.id, p) ? a : undefined;
}

async function runPlace(input: Record<string, unknown>): Promise<ExecResult> {
  const p = useStore.getState().project;
  const asked = str(input.asset);
  const asset = assetFor(asked, p);
  if (!asset) return fail('Not in the catalogue.', `No catalogue item matches "${asked}".`);
  const bname = str(input.building);
  const target = bname ? findBuilding(p, named(bname).text) : openOf(p);
  if (!target) return fail('No such building.', `No building called "${bname}". Buildings: ${buildingList(p)}. Make one with the building tool.`);
  const decks = decksOf(target.doc.hall);
  const level = int(input.level);
  if (level !== undefined && (level < 1 || level > decks.count)) return fail('No such deck.', `${target.name} has ${deckWord(decks.count)}.`);
  const rows = int(input.rows);
  const raw = num(input.count);
  const fill = str(input.arrange) === 'fill';
  if (raw !== undefined && Math.round(raw) < 1) return fail('Nothing to place.', `count ${raw} places nothing: give 1 or more, or arrange fill without count for as many as fit.`);
  const want = raw === undefined ? (fill ? Infinity : 1) : Math.round(raw);
  const count = Math.min(MAX_BULK, want);
  const at = pointOf(input.at);
  const W = target.doc.hall.width, D = target.doc.hall.depth;
  if (at && !str(input.near) && (at.x < 0 || at.y < 0 || at.x > W || at.y > D)) {
    return fail('That spot is outside.', `at ${xy(at)} is outside ${target.name}, ${r1(W)} x ${r1(D)} m: plan x 0-${r1(W)}, y 0-${r1(D)}.`);
  }
  const few = count <= MAX_COUNT && target.id === p.activeBuildingId && decks.count === 1 && level === undefined && rows === undefined;
  const r = await (few ? placeFew(input, p, asset, count) : placeMany(input, p, asset, count, target, level, rows, want));
  // One because count was left out: say so, so "fill it" or "all of them" gets a second call with arrange fill.
  return r.ok && raw === undefined && !fill ? { ...r, text: `${r.text} count was omitted, so one; for as many as fit use arrange fill.` } : r;
}

/** A handful in the open building: the arranger's ranked spots, dropped one by one by the pilot's hand. */
async function placeFew(input: Record<string, unknown>, p: Project, asset: AssetDef, count: number): Promise<ExecResult> {
  const arrange = (str(input.arrange) || undefined) as Arrange | undefined;
  const side = (str(input.side) || undefined) as Side | undefined;
  const near = str(input.near);
  let anchor = anchorOf(near, p);
  if (anchor === null) return fail('Target not found.', `Nothing called "${near}" in this layout.`);
  const at = pointOf(input.at);
  if (!anchor && at) anchor = { kind: 'point', at };

  const spec = { asset, count, arrange, anchor: anchor ?? undefined, side, rotation: num(input.rotation), spacing: num(input.spacing), within: arrange === 'fill' };
  let res = arrangeItems(p, spec);
  // A dense hall: the nearest legal alternative instead of a refusal, and the reply says where they went.
  let moved = '';
  if (!res.items.length) {
    const alt = placeElsewhere(p, spec);
    if (!alt && count === 1) {
      // One item: the planner's own search before refusing, as the Ask bar would place it.
      const target = anchor?.kind === 'item' ? { kind: 'item' as const, id: anchor.item.id, name: tagOf(anchor.item) }
        : anchor?.kind === 'zone' ? { kind: 'zone' as const, id: anchor.zone.id, name: anchor.zone.name } : undefined;
      const o = await runLayout({ kind: 'place', assetId: asset.id, assetName: asset.name, target, within: arrange === 'fill' && target?.kind === 'zone', keepCorridor: true }, anchor?.kind === 'point' ? anchor.at : undefined);
      if (o.ok) return { ok: true, line: o.line, text: `${o.line} Placed by the wider search: the arranged spots were full.`, edit: true };
    }
    if (!alt) return fail('No room there.', `${res.short ?? 'No free floor for it.'} Try another zone or side, or check free floor with inspect.`);
    res = alt.res;
    moved = alt.where;
  }
  const nm = shortName(asset.name);
  const n = res.items.length;
  await dropItems(res.items, `Pilot: place ${n > 1 ? `${n} ` : ''}${n > 1 ? plural(nm) : nm}`);
  J().set({ gesture: 'nod' });
  const what = n === 1 ? cap1(nm) : `${countWord(n)} ${plural(nm)}`;
  const tags = n > 1 ? `${res.items[0].label}-${res.items[n - 1].label}` : res.items[0].label;
  if (moved) {
    const where = moved === 'near' ? `${what} placed nearby` : `${what} placed in ${moved}`;
    const line = `${fullLine(spec)} ${where}${n < count ? `, ${n} of ${count}` : ''}.`;
    return { ok: true, line, text: `${line} ${tags}, ${res.how}.`, edit: true, partial: n < count };
  }
  const relaxed = relaxedLine(res, n, count, num(input.count) !== undefined, what, fullLine(spec));
  if (relaxed) return { ok: true, line: relaxed, text: `${relaxed} ${tags}, ${res.how}. ${res.short ?? ''}`.trim(), edit: true, partial: n < count };
  const line = `${what} placed.`;
  const sc = res.score !== undefined && res.scoreBefore !== undefined ? ` Score ${res.scoreBefore} to ${res.score}.` : '';
  return { ok: true, line, text: `${line} ${tags}, ${res.how}.${sc}`, edit: true };
}

/** "Each deck holds 43" or "Decks hold 40, 43, 43": what the decks had room for before placing. */
function roomText(fills: { deck: number; room: number }[], decks: number): string {
  if (!fills.length) return '';
  if (fills.length === 1) return `${decks > 1 ? `Deck ${fills[0].deck + 1}` : 'It'} had room for ${fills[0].room}.`;
  return new Set(fills.map(f => f.room)).size === 1 ? `Each deck holds ${fills[0].room}.` : `Decks hold ${fills.map(f => f.room).join(', ')}.`;
}

/** Many at once, in any building and over its decks: rows packed by packFloor, applied as one step without a hand per item. */
async function placeMany(input: Record<string, unknown>, p: Project, asset: AssetDef, count: number, target: Building, level: number | undefined, rows: number | undefined, asked = count): Promise<ExecResult> {
  const open = target.id === p.activeBuildingId;
  const scene = sceneOf(p, target);
  const floor: Floor = open ? p : { ...target.doc, library: p.library };
  const near = str(input.near);
  const anchor = anchorOf(near, scene);
  if (anchor === null) return fail('Target not found.', `Nothing called "${near}" in ${target.name}.`);
  const arrange = str(input.arrange);
  const pattern: Pack = arrange === 'row' || arrange === 'column' || arrange === 'grid' || arrange === 'wall' || arrange === 'around' ? arrange : 'fill';
  const side = (str(input.side) || undefined) as Side | undefined;
  let region: Vec2[] | undefined, from = pointOf(input.at), inner: number | undefined, room: string | undefined;
  if (anchor?.kind === 'zone') {
    from = centreOf(anchor.zone.polygon);
    if (pattern === 'fill' || pattern === 'grid') { region = anchor.zone.polygon; if (anchor.zone.kind === 'room') room = anchor.zone.id; }
    else { const b = bounds(anchor.zone.polygon); inner = Math.hypot(b.x1 - b.x0, b.y1 - b.y0) / 2; }
  } else if (anchor?.kind === 'item') { from = { ...anchor.item.position }; inner = Math.hypot(anchor.item.size.w, anchor.item.size.d) / 2; }
  else if (anchor?.kind === 'point') from = anchor.at;
  if (side && side !== 'centre' && pattern !== 'wall') { const hs = hallSide(side, target.doc.hall); region ??= hs.region; from ??= hs.corner; }
  const W = target.doc.hall.width, D = target.doc.hall.depth;
  const wall = dirOf(side) ?? (from ? (['north', 'south', 'west', 'east'] as Dir[]).sort((a, b) => edgeGap(a, from!, W, D) - edgeGap(b, from!, W, D))[0] : 'north');
  // A garage fills from the top deck down: the roof is what the site shows, so a load under capacity still reads as full.
  const topDown = target.kind === 'parking' && !level ? Array.from({ length: decksOf(target.doc.hall).count }, (_, k) => decksOf(target.doc.hall).count - 1 - k) : undefined;
  const res = packFloor(floor, {
    asset, count, pattern, region, room, decks: level ? [level - 1] : topDown, rotation: num(input.rotation), spacing: num(input.spacing),
    rows, side: wall, from, inner, spots: pattern === 'fill' ? baySpots(target, asset) : undefined,
  });
  const n = res.items.length;
  const deckTxt = level ? ` deck ${level}` : '';
  if (!n) {
    const why = /too big/.test(res.short ?? '') || target.doc.zones.some(z => z.hard || z.kind === 'corridor')
      ? ` A building sized for them: building create with fit_asset and fit_count.` : ' Check free floor with inspect.';
    return fail('No room there.', `No ${asset.name} fit in ${target.name}${deckTxt}${region ? ' there' : ''}: ${res.short ?? 'no free floor'}.${why}`);
  }
  const s = useStore.getState();
  const inside = s.view === 'plan' || s.view === 'orbit' || s.view === 'walk';
  const nm = shortName(asset.name);
  if (!await commitOps(inBuilding(p, target.id, [{ t: 'addItems', items: res.items }], !inside), `Pilot: place ${n} ${n === 1 ? nm : plural(nm)}`, open || inside ? itemsCentre(res.items) : null, 'place')) return changedUnder();
  const st = useStore.getState();
  if (st.project.activeBuildingId === target.id) {
    st.select(res.items.map(i => i.id));
    const last = res.items[n - 1];
    remember({ kind: 'item', id: last.id, label: tagOf(last), at: { ...last.position } });
  } else st.select([`b:${target.id}`]);
  if (!open) st.set({ focus: { kind: inside ? 'hall' : 'building', id: target.id, t: Date.now() } });

  const used = res.decks.filter(d => d.placed > 0).sort((a, b) => a.deck - b.deck);
  const onDecks = decksOf(target.doc.hall).count > 1
    ? ` on ${used.length === 1 ? `deck ${used[0].deck + 1}` : `decks ${used[0].deck + 1}-${used[used.length - 1].deck + 1}`} (${used.map(d => d.placed).join('+')})` : '';
  const finite = asked !== Infinity;
  // "As many as fit" stops at one call's cap while there is room for more: that is short too.
  const spots = res.decks.reduce((t, d) => t + d.room, 0);
  const short = finite ? n < asked : n === MAX_BULK && spots > n;
  const tags = n > 1 ? `${res.items[0].label}-${res.items[n - 1].label}` : res.items[0].label;
  // Fewer than asked: the room ran out, or one call's cap was reached with room to spare.
  const why = !short ? '' : !finite ? ` One call places at most ${MAX_BULK}; the decks used have room for ${spots - n} more: place again with arrange fill.`
    : n === count && asked > count
    ? ` One call places at most ${MAX_BULK}: place the other ${asked - n} with another call.`
    : ` ${asked - n} did not fit: ${target.name}${deckTxt} ${res.short ?? 'full'}.`;
  const text = `${n}${short && finite ? ` of ${asked}` : finite || short ? '' : ' (as many as fit)'} ${asset.name} placed in ${target.name}${onDecks}, ${res.how}, ${tags}.${why} ${roomText([...res.decks].sort((a, b) => a.deck - b.deck), decksOf(target.doc.hall).count)}${!open && inside ? ` Now inside ${target.name}.` : ''}`;
  const line = !short || !finite ? `${n <= 12 ? countWord(n) : n} ${n === 1 ? nm : plural(nm)} placed.` : asked > MAX_BULK && n < count ? `${n} placed, ${target.name} full.` : `Placed ${n} of ${asked}.`;
  return { ok: true, line, text: text.trim(), edit: true, partial: short };
}

const edgeGap = (side: Dir, at: Vec2, W: number, D: number) => (side === 'north' ? at.y : side === 'south' ? D - at.y : side === 'west' ? at.x : W - at.x);

// ---------------------------------------------------------------- moving and editing

const SIDE_POINT = (side: string, p: Project): PlanPoint | undefined => {
  const W = p.hall.width, D = p.hall.depth;
  if (!side) return undefined;
  return { x: side.includes('east') ? W - 1.5 : side.includes('west') ? 1.5 : W / 2, y: side.includes('south') ? D - 1.5 : side.includes('north') ? 1.5 : D / 2 };
};

/** "F1-F500" or "A7 - A10" written out as every tag in the range. */
function expandTags(text: string): string {
  return text.replace(/\b([A-Za-z]+)(\d+)\s*[-–]\s*(?:\1)?(\d+)\b/g, (m, pre: string, a: string, b: string) => {
    const lo = +a, hi = +b;
    return hi > lo && hi - lo < MAX_BULK ? Array.from({ length: hi - lo + 1 }, (_, k) => `${pre}${lo + k}`).join(' ') : m;
  });
}

/** Several items named at once ("them", "A7 A8 A9", "F1-F40"), or none when the phrase names one thing. */
function groupOf(phrase: string, p: Project): Item[] {
  const byTag = new Map(p.items.map(i => [i.label.toLowerCase(), i]));
  const words = expandTags(phrase).split(/[\s,]+/).filter(w => w && !/^(and|&)$/i.test(w));
  if (words.length < 2) return [];
  const items = words.map(w => byTag.get(w.toLowerCase()));
  return items.every((i): i is Item => !!i) ? [...new Set(items)] : [];
}

/** Several items moved and turned as one rigid set: checked against everything else, never against each other. */
async function moveGroup(group: Item[], input: Record<string, unknown>, p: Project): Promise<ExecResult> {
  const items = group.filter(i => !i.locked);
  if (!items.length) return fail('They are locked.', 'Every named item is locked; unlock them first.');
  const ids = new Set(items.map(i => i.id));
  const centre = centreOf(items.flatMap(i => footprint(i)));
  let dx = num(input.dx) ?? 0, dy = num(input.dy) ?? 0;
  const to = str(input.to);
  if (!dx && !dy && (to || str(input.side))) {
    const n = to ? named(to) : { text: '', point: SIDE_POINT(str(input.side), p) };
    const anchor = n.point ? undefined : anchorOf(n.text, { ...p, items: p.items.filter(i => !ids.has(i.id)) });
    const goal = n.point ?? (anchor?.kind === 'item' ? anchor.item.position : anchor?.kind === 'zone' ? centreOf(anchor.zone.polygon) : anchor?.kind === 'point' ? anchor.at : undefined);
    if (!goal) return fail('Target not found.', `Nothing called "${to}" in this layout.`);
    dx = goal.x - centre.x; dy = goal.y - centre.y;
  }
  const rot = num(input.rotation) ?? 0;
  if (!dx && !dy && !rot) return fail('No destination given.', 'Give dx/dy, to or side, or rotation.');
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  const ops: Op[] = [];
  let q = p;
  if (dx || dy) {
    ops.push({ t: 'updateItems', patches: carryRiders(p, items.map(i => ({ id: i.id, patch: { position: { x: r3(i.position.x + dx), y: r3(i.position.y + dy) } } }))) });
    q = ops.reduce(applyOp, p);
  }
  if (rot) {
    const a = rotateAction(q, [...ids], rot);
    if (a) { ops.push(...a.ops); q = a.ops.reduce(applyOp, q); }
  }
  // Only what the set runs into counts: new errors of a moved item with the hall, a zone or an item that stays.
  const had = new Set(findConflicts(p).filter(c => c.severity === 'error').map(c => c.id));
  const hit = findConflicts(q).find(c => c.severity === 'error' && !had.has(c.id) && c.ids.some(id => ids.has(id)) && (c.ids.length < 2 || !c.ids.every(id => ids.has(id))));
  const tags = items.length > 2 ? `${items.length} items` : items.map(tagOf).join(' and ');
  if (hit) {
    const who = (id: string) => { const it = p.items.find(i => i.id === id); return it ? tagOf(it) : 'something'; };
    const [a, b] = [hit.ids.find(id => ids.has(id)), hit.ids.find(id => !ids.has(id))];
    J().set({ target: { x: hit.at.x, y: hit.at.y } });
    const clash = b ? `${who(a!)} would hit ${who(b)} (${hit.message.toLowerCase()})` : `${who(a!)}: ${hit.message.toLowerCase()}`;
    return fail('Blocked there.', `${clash} at ${xy(hit.at)}. Try another distance or direction.`);
  }
  if (!await commitOps(ops, `Pilot: move ${tags}`, centreOf(items.map(i => i.position)), 'place')) return changedUnder();
  useStore.getState().select([...ids]);
  const last = items[items.length - 1];
  remember({ kind: 'item', id: last.id, label: tagOf(last), at: { ...last.position } });
  const locked = group.length - items.length;
  const what = `${dx || dy ? `moved ${r1(dx)},${r1(dy)} m` : ''}${(dx || dy) && rot ? ' and ' : ''}${rot ? `turned ${((Math.round(rot) % 360) + 360) % 360}°` : ''}`;
  const note = statusNote(p, useStore.getState().project, [...ids]);
  return { ok: true, line: `${cap1(tags)} moved.`, text: `${cap1(tags)} ${what} as one set.${locked ? ` ${locked} locked stayed.` : ''}${note}`, edit: true, partial: locked > 0 };
}

const STATUS_WORD: Record<Reason, string> = { overlap: 'overlap', outside: 'outside the walls', corridor: 'corridor', access: 'access', door: 'doorway' };

/** Items around a move that are not Ready afterwards, so a fix that fell short says so: " Still tight: M4 (access)." */
function statusNote(before: Project, after: Project, moved: Id[]): string {
  const ids = new Set(moved);
  const spots = [...before.items, ...after.items].filter(i => ids.has(i.id)).map(i => i.position);
  if (!spots.length) return '';
  const near = after.items.filter(i => spots.some(q => Math.hypot(i.position.x - q.x, i.position.y - q.y) <= 5));
  const was = allStatuses(before), now = allStatuses(after);
  const still: string[] = [], fresh: string[] = [];
  for (const it of near) {
    const s = now.get(it.id);
    if (!s || s.status === 'ok') continue;
    const what = `${tagOf(it)} ${s.status} (${s.reasons.map(r => STATUS_WORD[r]).join(', ')})`;
    ((was.get(it.id)?.status ?? 'ok') === 'ok' ? fresh : still).push(what);
  }
  const list = (xs: string[]) => `${xs.slice(0, 4).join(', ')}${xs.length > 4 ? ` and ${xs.length - 4} more` : ''}`;
  return `${still.length ? ` Still not ready: ${list(still)}.` : ''}${fresh.length ? ` Now not ready: ${list(fresh)}.` : ''}`;
}

async function runMove(input: Record<string, unknown>): Promise<ExecResult> {
  const p = useStore.getState().project;
  const who = named(str(input.target)).text;
  const group = groupOf(who, p);
  if (group.length > 1) return moveGroup(group, input, p);
  const many = namesMany(who, p);
  if (many.length) return fail('Which one?', whichOne(who, many));
  const item = findItem(who, p);
  if (!item) return fail('Item not found.', `Nothing called "${str(input.target)}" in the open building ${openOf(p)?.name ?? ''}.`);
  const dx = num(input.dx) ?? 0, dy = num(input.dy) ?? 0;
  const to = str(input.to);
  const sidePt = SIDE_POINT(str(input.side), p);
  const rot = num(input.rotation);
  const lines: string[] = [];
  let did = false;
  if (dx || dy) {
    const o = await runNudge(item.id, dx, dy);
    if (!o.ok) return result(o);
    lines.push(o.line); did = true;
  } else if (to || sidePt) {
    const n = to ? named(to) : { text: '', point: sidePt };
    const cur = useStore.getState().project;
    const others = { ...cur, items: cur.items.filter(i => i.id !== item.id) };
    const target = n.point ? undefined : resolveTarget(n.text, others) ?? (findZone(n.text, cur) ? { kind: 'zone' as const, id: findZone(n.text, cur)!.id, name: n.text } : undefined);
    if (!n.point && !target) return fail('Target not found.', `Nothing called "${to}" in this layout.`);
    const o = await runLayout({ kind: 'move', itemId: item.id, target }, n.point);
    if (!o.ok) return result(o);
    lines.push(o.line); did = true;
  }
  if (rot) {
    const o = await runLayout({ kind: 'rotate', itemId: item.id, angle: rot });
    if (!o.ok) return did ? { ok: false, line: o.line, text: o.detail ?? o.line, edit: true } : result(o);
    lines.push(o.line); did = true;
  }
  if (!did) return fail('No destination given.', 'Give dx/dy, to or side, or rotation.');
  const line = [...new Set(lines)].join(' ');
  return { ok: true, line, text: `${line}${statusNote(p, useStore.getState().project, [item.id])}`, edit: true };
}

/** Items named by tags, ranges or names; names that fit several items are left out and listed in `unclear`. */
function itemsOf(names: string[], p: Project): { items: Item[]; missing: string[]; unclear: string[] } {
  const items: Item[] = [], missing: string[] = [], unclear: string[] = [];
  for (const raw of names) {
    const text = named(raw).text;
    const group = groupOf(text, p);
    const many = group.length > 1 ? [] : namesMany(text, p);
    if (many.length) { unclear.push(whichOne(raw, many)); continue; }
    const found = group.length > 1 ? group : [findItem(text, p)].filter((i): i is Item => !!i);
    if (!found.length) missing.push(raw);
    for (const it of found) if (!items.includes(it)) items.push(it);
  }
  return { items, missing, unclear };
}

/** Why named items were not used: not in the layout, or a name that fits several. */
const notUsed = (missing: string[], unclear: string[]) =>
  `${missing.length ? `Nothing called ${missing.join(', ')} in this layout.` : ''}${unclear.length ? ` ${unclear.join(' ')}` : ''}`.trim();

const listOf = (v: unknown) => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);

async function runEdit(input: Record<string, unknown>): Promise<ExecResult> {
  const action = str(input.action);
  const p = useStore.getState().project;
  const names = listOf(input.targets);
  if (action === 'tidy') {
    const z = names.length === 1 ? findZone(names[0], p) : undefined;
    const { items } = itemsOf(names, p);
    if (!z && !items.length && names.length) return fail('Not found.', `Nothing called ${names.join(', ')}.`);
    return result(await runLayout({ kind: 'tidy', itemIds: items.length ? items.map(i => i.id) : undefined, zoneId: z?.id }), true);
  }
  const { items, missing, unclear } = itemsOf(names, p);
  if (!items.length) return fail(unclear.length ? 'Which one?' : 'Item not found.', notUsed(missing, unclear) || 'Nothing called that in this layout.');
  const tags = items.length > 2 ? `${countWord(items.length)} items` : items.map(tagOf).join(' and ');
  const at = itemsCentre(items);
  const note = missing.length || unclear.length ? ` ${notUsed(missing, unclear)}` : '';
  const done = (r: ExecResult): ExecResult => (note ? { ...r, text: r.text + note, partial: r.ok } : r);
  switch (action) {
    case 'rotate': {
      const angle = num(input.angle) ?? 90;
      const lines: string[] = [];
      for (const it of items) {
        const o = await runLayout({ kind: 'rotate', itemId: it.id, angle });
        if (!o.ok) return result({ ...o, line: /locked/i.test(o.line) ? `${tagOf(it)} is locked.` : `${tagOf(it)} cannot turn: blocked.` });
        lines.push(o.line);
      }
      return done({ ok: true, line: items.length > 1 ? `${tags} turned.` : lines[0], text: lines.join(' '), edit: true });
    }
    case 'duplicate': return done(result(await runLayout({ kind: 'duplicate', itemIds: items.map(i => i.id) }), true));
    case 'align': {
      if (items.length < 2) return fail('Name two or more.');
      return done(result(await runLayout({ kind: 'align', itemIds: items.map(i => i.id) }), true));
    }
    case 'lock': case 'unlock': {
      const locked = action === 'lock';
      const patches = items.map(i => ({ id: i.id, patch: { locked } }));
      return done(await applyStep([{ t: 'updateItems', patches }], `Pilot: ${action} ${tags}`, at, `${tags} ${locked ? 'locked' : 'unlocked'}.`));
    }
    case 'swap': {
      const asset = assetFor(str(input.asset), p);
      if (!asset) return fail('Not in the catalogue.', `No catalogue item matches "${str(input.asset)}".`);
      const a = swapAction(p, items.map(i => i.id), asset.id);
      if (!a) return fail('Nothing to swap.', 'Already that model, or locked.');
      return done(await applyStep(a.ops, `Pilot: swap ${tags}`, at, `${tags} now ${shortName(asset.name)}.`));
    }
    case 'group': case 'ungroup': {
      const a = groupAction(p, items.map(i => i.id), action === 'ungroup');
      if (!a) return fail(action === 'group' ? 'Name two or more.' : 'Not grouped.');
      return done(await applyStep(a.ops, `Pilot: ${action} ${tags}`, at, action === 'group' ? 'Grouped.' : 'Ungrouped.'));
    }
    case 'rename': {
      const name = label(input.name);
      if (!name || items.length !== 1) return fail('Say the new name.');
      return done(await applyStep([{ t: 'updateItems', patches: [{ id: items[0].id, patch: { name } }] }], `Pilot: rename ${tags}`, at, `${tagOf(items[0])} renamed.`));
    }
    default: return fail('Unknown edit.', `No edit called ${action}.`);
  }
}

/** Removals the brain may make by name in one request; larger or filtered removals go through bulk. */
export const MAX_REMOVALS = 8;

async function runRemove(input: Record<string, unknown>): Promise<ExecResult> {
  const p = useStore.getState().project;
  const names = listOf(input.targets);
  const legacy = str(input.target);
  if (legacy) names.push(legacy);
  if (names.length > MAX_REMOVALS) return fail('Name each item to remove.', `At most ${MAX_REMOVALS} by name; bulk remove takes a filter.`);
  const { items, missing, unclear } = itemsOf(names, p);
  if (!items.length) return fail(unclear.length ? 'Which one?' : 'Item not found.', notUsed(missing, unclear) || 'Nothing called that in this layout.');
  if (items.length > MAX_REMOVALS) return fail('Name each item to remove.', `That names ${items.length}; at most ${MAX_REMOVALS} by name, bulk remove takes a filter.`);
  const a = removeAction(p, items.map(i => i.id));
  if (!a) return fail('Item is locked.', 'Locked items stay; unlock them first.');
  const tags = items.length > 2 ? `${countWord(items.length)} items` : items.map(tagOf).join(' and ');
  const r = await applyStep(a.ops, `Pilot: remove ${tags}`, itemsCentre(items), `${tags} removed.`);
  return r.ok && (missing.length || unclear.length) ? { ...r, text: `${r.text} ${notUsed(missing, unclear)}`, partial: true } : r;
}

/** "Clear the hall": every unlocked floor item (or those in one zone) in one step, so one undo brings all back. */
async function runClear(input: Record<string, unknown>): Promise<ExecResult> {
  const p = useStore.getState().project;
  const zname = str(input.zone);
  const z = zname ? findZone(zname, p) : undefined;
  if (zname && !z) return fail('Zone not found.', `No zone called "${zname}".`);
  const inZone = (it: Item) => {
    if (!z) return true;
    const b = bounds(z.polygon);
    return it.position.x >= b.x0 && it.position.x <= b.x1 && it.position.y >= b.y0 && it.position.y <= b.y1;
  };
  const items = p.items.filter(i => !i.locked && inZone(i));
  if (!items.length) return fail('Nothing to clear.');
  const a = removeAction(p, items.map(i => i.id));
  if (!a) return fail('Nothing to clear.');
  const line = z ? `${spokenName(z.name)} cleared. Undo restores it.` : 'Hall cleared. Undo restores it.';
  return applyStep(a.ops, z ? `Pilot: clear ${z.name}` : 'Pilot: clear hall', itemsCentre(items), line);
}

async function runUndo(input: Record<string, unknown>): Promise<ExecResult> {
  const redo = input.redo === true;
  const st = useStore.getState();
  const want = Math.round(num(input.steps) ?? 1);
  if (want < 1) return fail(redo ? 'Nothing redone.' : 'Nothing undone.', `steps ${want}: give 1 or more.`);
  const have = redo ? st.future.length : st.past.length;
  if (!have) return { ...fail(redo ? 'Nothing to redo.' : 'Nothing to undo.'), history: true };
  const n = Math.min(want, have, 50);
  const labels = (redo ? st.futureLabels.slice(0, n) : st.pastLabels.slice(-n).reverse()).map(l => l.replace(/^Pilot: /, ''));
  J().set({ gesture: 'point' });
  for (let k = 0; k < n; k++) (redo ? useStore.getState().redo : useStore.getState().undo)();
  J().set({ gesture: 'nod' });
  const verb = redo ? 'Redid' : 'Undid';
  const line = n === 1 ? (redo ? 'Redone.' : 'Undone.') : `${verb} ${countWord(n).toLowerCase()} changes.`;
  const fewer = n >= want ? '' : n < have ? ` At most 50 per call; ${have - n} more can be ${redo ? 'redone' : 'undone'}.` : ` Only ${n} available.`;
  return { ok: true, line, text: `${verb} ${labels.join('; ')}.${fewer}`, history: true, ...(n < want ? { partial: true } : {}) };
}

// ---------------------------------------------------------------- app controls

const VIEWS: Record<string, 'plan' | 'orbit' | 'walk' | 'front'> = { plan: 'plan', '2d': 'plan', top: 'plan', '3d': 'orbit', orbit: 'orbit', walk: 'walk', front: 'front' };
const LENS: Record<string, 'flow' | 'safety' | 'blueprint' | 'status' | 'normal'> = { traffic: 'flow', flow: 'flow', heat: 'flow', safety: 'safety', blueprint: 'blueprint', status: 'status', normal: 'normal', off: 'normal' };
const EXPORTS: Record<string, ExportKind> = { step: 'step', plan_pdf: 'planPdf', pdf: 'planPdf', site_pdf: 'sitePdf', svg: 'siteSvg', glb: 'glb', png: 'planPng', image: 'planPng', csv: 'csv', json: 'json', link: 'link' };

function placeByName(q: string, p: Project, kinds?: Place['kind'][]): Place | undefined {
  const places = jumpPlaces(p).filter(x => !kinds || kinds.includes(x.kind));
  const top = rank(q, places, 1)[0];
  return top && score(q, top) >= 240 ? top : undefined;
}

function appCommand(input: Record<string, unknown>, p: Project): AppCommand | string {
  const action = str(input.action);
  const value = str(input.value).toLowerCase();
  switch (action) {
    case 'view': return VIEWS[value] ? { kind: 'view', view: VIEWS[value] } : `No view called ${value}.`;
    case 'lens': return LENS[value] ? { kind: 'lens', lens: LENS[value] } : `No lens called ${value}.`;
    case 'simulate': {
      const d = num(input.demand);
      const demand = d === undefined ? undefined : (Math.max(1, Math.min(3, Math.round(d))) as 1 | 2 | 3);
      return { kind: 'sim', run: 'play', demand, extraShift: (num(input.shifts) ?? 1) >= 2 || undefined };
    }
    case 'stop_simulation': return { kind: 'sim', run: 'stop' };
    case 'time': {
      const h = num(input.hour), m = num(input.month);
      return { kind: 'env', overlay: 'sun', hour: h === undefined ? undefined : Math.max(0, Math.min(23, Math.floor(h))), minute: h === undefined ? undefined : Math.round((h % 1) * 60), month: m === undefined ? undefined : Math.max(0, Math.min(11, Math.round(m) - 1)) };
    }
    case 'overlay': return ['sun', 'wind', 'solar', 'climate'].includes(value) ? { kind: 'env', overlay: value as 'sun' } : `No overlay called ${value}.`;
    case 'overlay_off': return { kind: 'env', overlay: null };
    case 'theme': return { kind: 'theme', theme: value === 'light' ? 'light' : 'dark' };
    case 'xray': return { kind: 'xray' };
    case 'flows': return { kind: 'flows', on: true };
    case 'hide_flows': return { kind: 'flows', on: false };
    case 'export': return EXPORTS[value] ? { kind: 'export', what: EXPORTS[value] } : `No export called ${value}.`;
    case 'save_version': return { kind: 'version', act: 'save' };
    case 'compare_versions': return { kind: 'version', act: 'compare' };
    case 'versions': return { kind: 'version', act: 'open' };
    case 'preset': return { kind: 'presets', id: value || undefined };
    case 'presets': return { kind: 'presets' };
    case 'present': return { kind: 'present' };
    case 'new_building': return { kind: 'newBuilding' };
    case 'import_drawing': return { kind: 'importDrawing' };
    case 'site': case 'globe': {
      const pl = jumpPlaces(p).find(x => x.kind === action);
      return pl ? { kind: 'goto', place: pl } : `No ${action} in this project.`;
    }
    case 'enter': {
      const pl = placeByName(value, p, ['building']) ?? placeByName(value, p);
      return pl ? { kind: 'goto', place: pl } : `No building called ${value}. Buildings: ${buildingList(p)}.`;
    }
    default: return `No control called ${action}.`;
  }
}

async function runAppTool(input: Record<string, unknown>): Promise<ExecResult> {
  const p = useStore.getState().project;
  const cmd = appCommand(input, p);
  if (typeof cmd === 'string') return fail(cmd);
  const o = runApp(cmd);
  return { ...result(o), history: cmd.kind === 'undo' || cmd.kind === 'redo' };
}

// ---------------------------------------------------------------- zones, hall, flows, notes

const ZONE_COLOR: Record<ZoneKind, string> = {
  work: '#dbeafe', corridor: '#fef08a', keepout: '#fecaca', storage: '#e2e8f0', loading: '#fef9c3', room: '#f1f5f9', safety: '#fdba74',
};
const zid = () => `z_${Math.random().toString(36).slice(2, 9)}`;

async function runZone(input: Record<string, unknown>): Promise<ExecResult> {
  const p = useStore.getState().project;
  const action = str(input.action);
  const name = label(input.name);
  if (action === 'rename' || action === 'remove') {
    const z = findZone(name, p);
    if (!z) return fail('Zone not found.', `No zone called "${name}". Zones: ${p.zones.map(x => x.name).join(', ') || 'none'}.`);
    const c = bounds(z.polygon);
    const at = { x: (c.x0 + c.x1) / 2, y: (c.y0 + c.y1) / 2 };
    if (action === 'remove') return applyStep([{ t: 'setZones', zones: p.zones.filter(x => x.id !== z.id) }], `Pilot: remove ${z.name}`, at, 'Zone removed.');
    const nn = label(input.new_name);
    if (!nn) return fail('Say the new name.');
    return applyStep([{ t: 'setZones', zones: p.zones.map(x => (x.id === z.id ? { ...x, name: nn } : x)) }], `Pilot: rename ${z.name}`, at, 'Zone renamed.');
  }
  let kind = (str(input.kind) || 'work') as ZoneKind;
  const W = p.hall.width, D = p.hall.depth;
  let w = num(input.w), d = num(input.d);
  let c: Vec2;
  const anchor = anchorOf(str(input.near), p);
  if (anchor === null) return fail('Target not found.', `Nothing called "${str(input.near)}".`);
  const at = pointOf(input.at);
  const side = str(input.side);
  if (anchor && anchor.kind !== 'point') {
    // Around an item or zone: its outline plus a metre, unless a size was given.
    const b = bounds(anchor.kind === 'item' ? footprint(anchor.item) : anchor.zone.polygon);
    c = { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 };
    w ??= b.x1 - b.x0 + 2; d ??= b.y1 - b.y0 + 2;
  } else if (anchor?.kind === 'point') c = anchor.at;
  else if (at) c = at;
  else {
    w ??= Math.min(8, W * 0.3); d ??= Math.min(6, D * 0.3);
    c = { x: side.includes('east') ? W - w / 2 : side.includes('west') ? w / 2 : W / 2, y: side.includes('south') ? D - d / 2 : side.includes('north') ? d / 2 : D / 2 };
  }
  w = Math.max(1, Math.min(W, w ?? 4)); d = Math.max(1, Math.min(D, d ?? 4));
  const x0 = Math.max(0, Math.min(W - w, c.x - w / 2)), y0 = Math.max(0, Math.min(D - d, c.y - d / 2));
  const poly = rect(x0, y0, x0 + w, y0 + d);
  // A keep-out over equipment would flag that equipment as a conflict: mark it as a safety area instead.
  const covers = kind === 'keepout' && p.items.some(i => i.position.x > x0 && i.position.x < x0 + w! && i.position.y > y0 && i.position.y < y0 + d!);
  if (covers) kind = 'safety';
  const zone: Zone = { id: zid(), name: name || `${cap1(kind)} zone`, kind, polygon: poly, color: ZONE_COLOR[kind] ?? '#dbeafe', ...(kind === 'keepout' ? { hard: true } : {}), ...(kind === 'corridor' ? { hard: true, minClearWidth: Math.min(w, d) } : {}) };
  return applyStep([{ t: 'setZones', zones: [...p.zones, zone] }], `Pilot: add ${zone.name}`, { x: x0 + w / 2, y: y0 + d / 2 }, covers ? 'Safety zone added.' : 'Zone added.');
}

const WALL: Record<string, WallSide> = { north: 'n', south: 's', east: 'e', west: 'w' };

async function runHall(input: Record<string, unknown>): Promise<ExecResult> {
  const p = useStore.getState().project;
  const action = str(input.action);
  const side = WALL[str(input.side)];
  const hall = p.hall;
  if (action === 'resize') {
    const m = num(input.metres);
    if (!side || !m) return fail('Say a wall and metres.');
    const across = side === 'e' || side === 'w';
    const size = (across ? hall.width : hall.depth) + m;
    if (size < MIN_HALL || size > MAX_HALL) {
      const lo = MIN_HALL - (across ? hall.width : hall.depth), hi = MAX_HALL - (across ? hall.width : hall.depth);
      return fail('Cannot resize that.', `That makes the hall ${r1(size)} m ${across ? 'wide' : 'deep'}; halls are ${MIN_HALL}-${MAX_HALL} m, so metres must be ${r1(lo)} to ${r1(hi)} here.`);
    }
    const ops = resizeOps(p, side, m);
    if (!ops.length) return fail('Cannot resize that.');
    return applyStep(ops, `Pilot: resize hall`, null, m > 0 ? 'Hall extended.' : 'Hall shortened.');
  }
  if (action === 'add_door' || action === 'add_gate') {
    if (!side) return fail('Say which wall.');
    const along = side === 'n' || side === 's' ? hall.width : hall.depth;
    const want = Math.max(1, Math.min(along - 1, num(input.at) ?? along / 2));
    const kind = action === 'add_gate' ? 'gate' : 'door';
    const name = label(input.name) || nextName(hall.openings.map(x => x.name), kind === 'gate' ? 'Gate' : 'Door');
    // The asked spot first, then the nearest clear stretch of the same wall.
    const tries = [0];
    for (let d = 0.5; d < along; d += 0.5) tries.push(d, -d);
    for (const d of tries) {
      const t = want + d;
      if (t < 1 || t > along - 1) continue;
      const pt = side === 'n' ? { x: t, y: 0 } : side === 's' ? { x: t, y: hall.depth } : side === 'w' ? { x: 0, y: t } : { x: hall.width, y: t };
      const o = openingOnWall(hall, pt, kind === 'gate' ? 4 : 1.2, kind);
      if (!o) continue;
      const op = { ...o, name };
      if (openingClash(hall, op)) continue;
      return applyStep([{ t: 'setHall', hall: addOpening(hall, op) }], `Pilot: add ${kind}`, pt, kind === 'gate' ? 'Gate added.' : 'Door added.');
    }
    return fail('No clear wall there.');
  }
  if (action === 'remove_opening') {
    const q = norm(str(input.name));
    const o = hall.openings.find(x => norm(x.name) === q) ?? hall.openings.find(x => norm(x.name).includes(q));
    if (!o) return fail('Opening not found.', `Openings: ${hall.openings.map(x => x.name).join(', ') || 'none'}.`);
    return applyStep([{ t: 'setHall', hall: removeOpening(hall, o.id) }], `Pilot: remove ${o.name}`, { x: (o.a.x + o.b.x) / 2, y: (o.a.y + o.b.y) / 2 }, 'Opening removed.');
  }
  return fail('Unknown hall edit.');
}

const FLOW_COLORS = ['#0b5fff', '#e11d48', '#16a34a', '#f59e0b', '#7c3aed', '#0891b2'];

async function runFlow(input: Record<string, unknown>): Promise<ExecResult> {
  const p = useStore.getState().project;
  const action = str(input.action);
  const name = label(input.name);
  const flowNamed = (q: string) => p.flows.find(f => norm(f.name) === norm(q)) ?? p.flows.find(f => norm(f.name).includes(norm(q)));
  if (action === 'optimise') {
    const f = name ? flowNamed(name) : undefined;
    if (name && !f) return fail('Flow not found.');
    // Shorter travel never at the cost of the layout: only proposals that keep the score or raise it.
    const before = layoutScore(p).score;
    const holds = (pr: PlanProposal) => layoutScore(pr.ops.reduce(applyOp, useStore.getState().project)).score >= before;
    const options = planLayout({ kind: 'optimiseFlow', flowId: f?.id }, p).proposals.filter(pr => pr.feasible && pr.ops.length);
    if (options.length && !options.some(holds)) {
      const best = Math.max(...options.map(pr => layoutScore(pr.ops.reduce(applyOp, p)).score));
      return fail('Kept the layout.', `Shortening ${f ? f.name : 'the flows'} would lower the layout score from ${before} to ${best}; nothing moved. Move single stations with move instead.`);
    }
    return result(await runLayout({ kind: 'optimiseFlow', flowId: f?.id }, undefined, holds), true);
  }
  if (action === 'remove') {
    const f = flowNamed(name);
    if (!f) return fail('Flow not found.', `Flows: ${p.flows.map(x => x.name).join(', ') || 'none'}.`);
    return applyStep([{ t: 'setFlows', flows: p.flows.filter(x => x.id !== f.id) }], `Pilot: remove flow ${f.name}`, null, 'Flow removed.');
  }
  // A flow links stations of one building: the named one, else the open one.
  const bname = str(input.building);
  const b = bname ? findBuilding(p, named(bname).text) : openOf(p);
  if (!b) return fail('No such building.', `No building called "${bname}". Buildings: ${buildingList(p)}.`);
  const scene = sceneOf(p, b);
  const { items, missing } = itemsOf(listOf(input.steps), scene);
  if (items.length < 2) return fail('Name two or more stations.', `${missing.length ? `Not found in ${b.name}: ${missing.join(', ')}.` : ''} Steps are item tags in ${b.name}.`.trim());
  const flow: Flow = {
    id: `f_${Math.random().toString(36).slice(2, 9)}`, name: name || `Flow ${scene.flows.length + 1}`, color: FLOW_COLORS[scene.flows.length % FLOW_COLORS.length],
    batchesPerDay: Math.max(1, Math.min(200, Math.round(num(input.batches) ?? 4))),
    steps: items.map(i => ({ itemId: i.id, op: spokenName(i.name), minutes: i.props.cycleMin ?? 10 })),
  };
  const open = b.id === p.activeBuildingId;
  const r = await applyStep(inBuilding(p, b.id, [{ t: 'setFlows', flows: [...scene.flows, flow] }]), `Pilot: add flow ${flow.name}`, open ? itemsCentre(items) : null, 'Flow added.');
  if (r.ok && open) useStore.getState().set({ showFlow: true, animateFlow: true });
  const note = missing.length ? ` Not found: ${missing.join(', ')}.` : '';
  return r.ok ? { ...r, text: `Flow ${flow.name} added in ${b.name}: ${items.map(tagOf).join(' > ')}.${note}`, ...(note ? { partial: true } : {}) } : r;
}

async function runNote(input: Record<string, unknown>): Promise<ExecResult> {
  const p = useStore.getState().project;
  const text = label(input.text, 280);
  if (!text) return fail('Say the note.');
  const anchor = anchorOf(str(input.near), p);
  const at: Vec2 = anchor?.kind === 'item' ? { ...anchor.item.position } : anchor?.kind === 'zone' ? centreOf(anchor.zone.polygon) : anchor?.kind === 'point' ? anchor.at : { x: p.hall.width / 2, y: p.hall.depth / 2 };
  const c: Comment = { id: `${p.activeBuildingId}:c_${Math.random().toString(36).slice(2, 9)}`, position: at, z: 0, text, createdAt: Date.now() };
  return applyStep([{ t: 'setComments', comments: [...p.comments, c] }], 'Pilot: note', at, 'Note pinned.');
}

// ---------------------------------------------------------------- focus

const middle = (pts: { x: number; y: number }[]): PlanPoint => ({ x: pts.reduce((a, q) => a + q.x, 0) / pts.length, y: pts.reduce((a, q) => a + q.y, 0) / pts.length });

/** Where a jump place sits in its building's plan, before flying there. */
function placePoint(place: Place, p: Project): { at: PlanPoint | null; item?: Item } {
  if (place.kind !== 'item' && place.kind !== 'room') return { at: null };
  const bid = place.buildingId ?? p.activeBuildingId;
  const doc = bid === p.activeBuildingId ? p : resolvedBuildings(p).find(b => b.id === bid)?.doc;
  if (!doc) return { at: null };
  if (place.kind === 'item') { const it = doc.items.find(i => i.id === place.id); return { at: it ? { ...it.position } : null, item: it }; }
  const z = doc.zones.find(x => x.id === place.id);
  return { at: z ? middle(z.polygon) : null };
}

async function runFocus(input: Record<string, unknown>): Promise<ExecResult> {
  const s = useStore.getState();
  const p = s.project;
  const phrase = named(str(input.target)).text;
  if (!phrase) return fail('Nothing to show.');
  const places = jumpPlaces(p);
  const direct = findItem(phrase, p);
  const t = direct ? { kind: 'item' as const, id: direct.id } : resolveTarget(phrase, p);
  let place = t && (t.kind === 'item' || t.kind === 'zone')
    ? places.find(x => x.id === t.id && (x.buildingId ?? p.activeBuildingId) === p.activeBuildingId)
    : undefined;
  if (!place) {
    const top = rank(phrase, places, 1)[0];
    if (top && score(phrase, top) >= 300) place = top;
  }
  const jarvis = useJarvis.getState();
  if (place) {
    const { at, item } = placePoint(place, p);
    jarvis.set({ gesture: 'point', target: at });
    goTo(place);
    if (item) remember({ kind: 'item', id: item.id, label: tagOf(item), at: at ?? undefined });
    const name = place.tag || words(spokenName(place.label), 4).replace(/\.$/, '');
    return { ok: true, line: `${name}.`, text: `Showing ${place.label}${at ? ` at ${xy(at)}` : ''}.` };
  }
  if (t?.kind === 'zone') {
    // Corridors and keep-out areas are not jump places: frame them directly.
    const z = p.zones.find(x => x.id === t.id);
    if (!z) return fail('Not found.');
    jarvis.set({ gesture: 'point', target: middle(z.polygon) });
    s.set({ view: s.view === 'plan' || s.view === 'orbit' ? s.view : 'orbit', focus: { kind: 'zone', id: z.id, t: Date.now() }, placing: null, hover: null });
    return { ok: true, line: words(spokenName(z.name), 4), text: `Showing ${z.name}.` };
  }
  if (t?.kind === 'opening') {
    const o = p.hall.openings.find(x => x.id === t.id);
    if (o) {
      jarvis.set({ gesture: 'point', target: { x: (o.a.x + o.b.x) / 2, y: (o.a.y + o.b.y) / 2 } });
      return { ok: true, line: words(spokenName(o.name), 4), text: `Pointing at ${o.name}.` };
    }
  }
  return fail('Not found.', `Nothing called "${str(input.target)}".`);
}

// ---------------------------------------------------------------- buildings

const siteSize = (b: Building) => {
  const q = ((b.rotation % 180) + 180) % 180 === 90;
  return q ? `${r1(b.doc.hall.depth)} x ${r1(b.doc.hall.width)}` : `${r1(b.doc.hall.width)} x ${r1(b.doc.hall.depth)}`;
};
const siteCentre = (b: Building) => xy(centreOf(buildingFootprint(b)));
const deckNote = (b: Building) => { const d = decksOf(b.doc.hall); return d.count > 1 ? `, ${d.count} decks ${r1(d.height)} m apart` : ''; };

/** The building a tool names, else the selected one on the site, else the open one. */
function buildingNamed(p: Project, phrase: string): Building | undefined {
  if (phrase) return findBuilding(p, named(phrase).text);
  const sel = useStore.getState().selection.find(id => id.startsWith('b:'));
  return resolvedBuildings(p).find(b => b.id === sel?.slice(2)) ?? openOf(p);
}

/** Show a building on the site, selected, unless the user is working inside it. */
function showOnSite(id: Id) {
  const s = useStore.getState();
  if (s.view !== 'site' && s.view !== 'world') s.set({ view: 'site' });
  s.set({ focus: { kind: 'building', id, t: Date.now() } });
  s.select([`b:${id}`]);
}

async function runBuilding(input: Record<string, unknown>): Promise<ExecResult> {
  const p = useStore.getState().project;
  const action = str(input.action) || 'create';
  if (action === 'create') return createBuilding(input, p);
  if (action === 'remove' && !str(input.name) && !useStore.getState().selection.some(id => id.startsWith('b:'))) {
    return fail('Say which building.', `Removing needs the building's name. Buildings: ${buildingList(p)}.`);
  }
  const b = buildingNamed(p, str(input.name));
  if (!b) return fail('No such building.', `No building called "${str(input.name)}". Buildings: ${buildingList(p)}.`);
  const centre = centreOf(buildingFootprint(b));
  switch (action) {
    case 'enter': {
      const pl = jumpPlaces(p).find(x => x.kind === 'building' && x.id === b.id);
      if (!pl) return fail('Cannot open it.');
      runApp({ kind: 'goto', place: pl });
      return { ok: true, line: `${words(b.name, 4)}`, text: `Inside ${b.name}: ${r1(b.doc.hall.width)} x ${r1(b.doc.hall.depth)} m${deckNote(b)}, ${b.doc.items.length} items.` };
    }
    case 'rename': {
      const nn = label(input.new_name);
      if (!nn) return fail('Say the new name.');
      if (p.buildings.some(x => x.id !== b.id && x.name.toLowerCase() === nn.toLowerCase())) return fail('Name taken.', `Another building is called ${nn}.`);
      return applyStep([{ t: 'updateBuilding', id: b.id, patch: { name: nn } }], `Pilot: rename ${b.name}`, null, `${b.name} is now ${nn}.`);
    }
    case 'remove': {
      if (p.buildings.length <= 1) return fail('A site needs one building.');
      const r = await applyStep([{ t: 'removeBuilding', id: b.id }], `Pilot: remove ${b.name}`, null, `${b.name} removed. Undo restores it.`);
      return { ...r, text: `${b.name} removed with its ${b.doc.items.length} items. Undo restores it.` };
    }
    case 'rotate': {
      const angle = num(input.angle) ?? 90;
      const turns = ((Math.round(angle / 90) % 4) + 4) % 4;
      if (!turns) return fail('Turn by 90, 180 or 270 degrees.');
      let ops: Op[] = [];
      let q = p;
      for (let k = 0; k < turns; k++) {
        const step = rotateBuildingOps(q, b.id, 90);
        if (!step) break;
        ops = [...ops, ...step];
        q = step.reduce(applyOp, q);
      }
      if (ops.length < turns) {
        // No room to turn in place: the nearest free spot at the new heading.
        const spot = siteSpot(p, b.doc.hall.width, b.doc.hall.depth, { at: centre, exclude: b.id, rotation: b.rotation + turns * 90 });
        ops = [...siteOpsFor(p, spot), { t: 'updateBuilding', id: b.id, patch: { origin: spot.origin, rotation: spot.rotation } }];
      }
      if (!await commitOps(ops, `Pilot: turn ${b.name}`, null)) return changedUnder();
      showOnSite(b.id);
      const after = resolvedBuildings(useStore.getState().project).find(x => x.id === b.id)!;
      return { ok: true, line: `${b.name} turned.`, text: `${b.name} turned to ${after.rotation}°, centre ${siteCentre(after)}, ${siteSize(after)} m on site.`, edit: true };
    }
    case 'move': return moveBuilding(input, p, b);
    case 'resize': return resizeBuilding(input, p, b);
    default: return fail('Unknown building action.', `No building action called ${action}.`);
  }
}

async function createBuilding(input: Record<string, unknown>, p: Project): Promise<ExecResult> {
  const name = label(input.name);
  const fitName = str(input.fit_asset);
  let fit: { asset: AssetDef; count: number } | undefined;
  if (fitName) {
    const asset = assetFor(fitName, p);
    if (!asset) return fail('Not in the catalogue.', `No catalogue item matches "${fitName}".`);
    fit = { asset, count: Math.max(1, Math.min(MAX_BULK, int(input.fit_count) ?? 1)) };
  }
  const asked = str(input.kind) as BuildingKind;
  const kind: BuildingKind = KINDS.includes(asked) ? asked : kindOfWords(name) ?? (fit?.asset.category === 'product' ? 'hangar' : 'utility');
  const near = str(input.near);
  const target = near ? siteTarget(p, named(near).text) : undefined;
  if (near && !target) return fail('Not found on the site.', `Nothing called "${near}" on the site. Buildings: ${buildingList(p)}.`);
  const dir = dirOf(input.side), at = pointOf(input.at), rotation = num(input.angle);
  const levels = int(input.levels);
  const w = num(input.w), d = num(input.d);
  let made = makeBuilding(p, { kind, name, w, d, levels, furnished: input.furnished === true, fit });
  let spot: SiteSpot | undefined;
  if (kind === 'parking' && fit && levels === undefined && w === undefined && d === undefined) {
    // A garage sized for a load: the fewest decks whose footprint stays near the size of the site's biggest building
    // (and fits without growing the site when it can), so 20 jets get one or two full decks, not four with one on the roof.
    const biggest = Math.max(1200, ...resolvedBuildings(p).map(b => b.doc.hall.width * b.doc.hall.depth));
    let first: { made: Made; spot: SiteSpot } | undefined;
    for (let L = 1; L <= MAX_DECKS; L++) {
      const m = makeBuilding(p, { kind, name, levels: L, fit });
      const h = m.building.doc.hall;
      if (h.width * h.depth > 1.5 * biggest && L < MAX_DECKS) continue;
      const sp = siteSpot(p, h.width, h.depth, { target, dir, at, rotation });
      first ??= { made: m, spot: sp };
      if (!sp.grown) { first = { made: m, spot: sp }; break; }
    }
    if (first) { made = first.made; spot = first.spot; }
  }
  spot ??= siteSpot(p, made.building.doc.hall.width, made.building.doc.hall.depth, { target, dir, at, rotation });
  const b: Building = { ...made.building, origin: spot.origin, rotation: spot.rotation };
  if (!await commitOps([...siteOpsFor(p, spot), { t: 'addBuilding', building: b }], `Pilot: add ${b.name}`, null)) return changedUnder();
  showOnSite(b.id);
  const rel = target ? `${dir ? ` ${dir} of` : ' next to'} ${target.name} (${r1(target.gap(spot.box))} m)` : dir ? ` on the ${dir} side` : '';
  const holds = made.holds && fit ? ` Holds ${made.holds.reduce((s, n) => s + n, 0)} ${fit.asset.name}${made.holds.length > 1 ? ` (${made.holds.join('+')} per deck)` : ''}${made.holds.reduce((s, n) => s + n, 0) < fit.count ? `, short of ${fit.count}` : ''}.` : '';
  const grown = spot.grown ? ` No room inside the site: it grew to ${spot.grown.width} x ${spot.grown.depth} m.` : '';
  const furnished = b.doc.items.length ? `, ${b.doc.items.length} items` : ', empty';
  return {
    ok: true, line: `${b.name} built.`, edit: true, partial: !!(made.holds && fit && made.holds.reduce((s, n) => s + n, 0) < fit.count),
    text: `${b.name} created: ${b.kind}, ${siteSize(b)} m${deckNote(b)}${furnished}, centre ${siteCentre(b)}${rel}.${holds}${grown}`,
  };
}

async function moveBuilding(input: Record<string, unknown>, p: Project, b: Building): Promise<ExecResult> {
  const dx = num(input.dx) ?? 0, dy = num(input.dy) ?? 0;
  const near = str(input.near);
  const dir = dirOf(input.side), at = pointOf(input.at);
  let ops: Op[];
  let note = '';
  if (dx || dy) {
    const origin = { x: b.origin.x + dx, y: b.origin.y + dy };
    const box = bounds(buildingFootprint({ ...b, origin }));
    const blocker = siteBlocker(p, box, b.id);
    if (blocker) return fail('Blocked there.', `${b.name} would stand on ${blocker}. Move it next to something instead, or by a different distance.`);
    ops = [{ t: 'updateBuilding', id: b.id, patch: { origin } }];
  } else {
    const target = near ? siteTarget(p, named(near).text, b.id) : undefined;
    if (near && !target) return fail('Not found on the site.', `Nothing called "${near}" on the site.`);
    if (!target && !dir && !at) return fail('Say where.', 'Give near, side, at, or dx/dy.');
    const spot = siteSpot(p, b.doc.hall.width, b.doc.hall.depth, { target, dir, at, exclude: b.id, rotation: b.rotation });
    ops = [...siteOpsFor(p, spot), { t: 'updateBuilding', id: b.id, patch: { origin: spot.origin, rotation: spot.rotation } }];
    if (target) note = `${dir ? ` ${dir} of` : ' next to'} ${target.name} (${r1(target.gap(spot.box))} m)`;
    if (spot.grown) note += `; the site grew to ${spot.grown.width} x ${spot.grown.depth} m`;
  }
  if (!await commitOps(ops, `Pilot: move ${b.name}`, null)) return changedUnder();
  showOnSite(b.id);
  const after = resolvedBuildings(useStore.getState().project).find(x => x.id === b.id)!;
  return { ok: true, line: `${b.name} moved.`, text: `${b.name} moved to centre ${siteCentre(after)}${note}.`, edit: true };
}

async function resizeBuilding(input: Record<string, unknown>, p: Project, b: Building): Promise<ExecResult> {
  const hall = b.doc.hall;
  const w = num(input.w) ?? hall.width, d = num(input.d) ?? hall.depth;
  const levels = int(input.levels);
  if (w === hall.width && d === hall.depth && levels === undefined) return fail('Say the new size.', 'Give w, d (metres) or levels.');
  const clamp = (v: number) => Math.max(6, Math.min(600, Math.round(v * 2) / 2));
  let next = resizeHall(resizeHall(hall, 'e', clamp(w) - hall.width), 's', clamp(d) - hall.depth);
  if (levels !== undefined) {
    const n = Math.max(1, Math.min(12, levels));
    const lh = decksOf(hall).height;
    next = n > 1 ? { ...next, levels: n, levelHeight: lh, height: +(n * lh).toFixed(3) } : { ...next, levels: undefined, levelHeight: undefined };
  }
  const resized: Building = { ...b, doc: { ...b.doc, hall: next } };
  const outside = b.doc.items.filter(i => { const fb = bounds(footprint(i)); return fb.x1 > next.width + 1e-3 || fb.y1 > next.depth + 1e-3; }).length;
  const lost = levels !== undefined ? b.doc.items.filter(i => decksOf(hall).of(i) >= decksOf(next).count).length : 0;
  let ops: Op[] = inBuilding(p, b.id, [{ t: 'setHall', hall: next }]);
  let note = '';
  const blocker = siteBlocker(p, bounds(buildingFootprint(resized)), b.id);
  if (blocker) {
    // It no longer fits where it stands: the nearest free spot for the new size.
    const spot = siteSpot(p, next.width, next.depth, { at: centreOf(buildingFootprint(b)), exclude: b.id, rotation: b.rotation });
    ops = [...ops, ...siteOpsFor(p, spot), { t: 'updateBuilding', id: b.id, patch: { origin: spot.origin, rotation: spot.rotation } }];
    note = ` It ran into ${blocker}, so it moved to a free spot${spot.grown ? `; the site grew to ${spot.grown.width} x ${spot.grown.depth} m` : ''}.`;
  }
  if (!await commitOps(ops, `Pilot: resize ${b.name}`, null)) return changedUnder();
  const after = resolvedBuildings(useStore.getState().project).find(x => x.id === b.id)!;
  const warn = `${outside ? ` ${outside} items now stand outside its walls.` : ''}${lost ? ` ${lost} items stood on removed decks.` : ''}`;
  return { ok: true, line: `${b.name} resized.`, text: `${b.name} now ${r1(next.width)} x ${r1(next.depth)} m${deckNote(after)}, centre ${siteCentre(after)}.${note}${warn}`, edit: true };
}

// ---------------------------------------------------------------- many items by filter

const COLOURS: Record<string, string> = {
  red: '#dc2626', orange: '#f97316', yellow: '#eab308', green: '#16a34a', teal: '#0d9488', blue: '#2563eb', purple: '#7c3aed',
  pink: '#db2777', brown: '#92400e', grey: '#94a3b8', gray: '#94a3b8', black: '#1f2937', white: '#f8fafc', silver: '#cbd5e1',
};
const colourOf = (v: string) => (/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(v) ? v : COLOURS[v.toLowerCase()]);

/** The brain's filter, with pointing words resolved. Empty when it names nothing. */
function whereOf(v: unknown): Where {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const a = o.area as Record<string, unknown> | undefined;
  const area = a && [a.x0, a.y0, a.x1, a.y1].every(x => num(x) !== undefined) ? { x0: num(a.x0)!, y0: num(a.y0)!, x1: num(a.x1)!, y1: num(a.y1)! } : undefined;
  const tags = listOf(o.tags).flatMap(t => named(t).text.split(/[\s,]+/)).filter(Boolean);
  return {
    asset: str(o.asset) || undefined, building: str(o.building) ? named(str(o.building)).text : undefined, level: int(o.level),
    zone: str(o.zone) || undefined, tags: tags.length ? tags : undefined, area,
  };
}

const named0 = (w: Where) => !w.asset && !w.building && w.level === undefined && !w.zone && !w.tags && !w.area;

/** "jets on deck 2 in Garage": the filter in words. */
function whatOf(w: Where): string {
  const every = !w.asset || /^(all|any|everything|every ?thing|all items|items?|things|equipment|stuff)$/i.test(w.asset.trim());
  const parts = [!every ? w.asset! : w.tags ? w.tags.join(', ') : 'items'];
  if (w.zone) parts.push(`in ${w.zone}`);
  if (w.level !== undefined) parts.push(`on deck ${w.level}`);
  if (w.area) parts.push(`in ${r1(w.area.x0)},${r1(w.area.y0)}..${r1(w.area.x1)},${r1(w.area.y1)}`);
  return parts.join(' ');
}

/** Where else a filter that found nothing would find something. */
function elsewhere(p: Project, w: Where): string {
  if (w.building) return '';
  const all = matchItems(p, { ...w, building: 'all', level: undefined, zone: undefined }).groups.filter(g => g.items.length && g.building.id !== p.activeBuildingId);
  return all.length ? ` Found in ${all.map(g => `${g.building.name} (${g.items.length})`).join(', ')}.` : '';
}

async function runBulk(input: Record<string, unknown>): Promise<ExecResult> {
  const p = useStore.getState().project;
  const action = str(input.action);
  let where = whereOf(input.where);
  if (named0(where)) {
    const sel = useStore.getState().selection.map(id => p.items.find(i => i.id === id)).filter((i): i is Item => !!i);
    if (!sel.length) return fail('Say which items.', 'Give a filter in where (asset, building, level, zone, tags or area), or select items first.');
    where = { tags: sel.map(i => i.label) };
  }
  const m = matchItems(p, where);
  if (m.problem) return fail('Not found.', m.problem);
  const groups = m.groups.filter(g => g.items.length);
  const n = groups.reduce((s, g) => s + g.items.length, 0);
  const what = whatOf(where);
  if (!n) return fail('Nothing matches.', `No ${what} in ${m.groups.map(g => g.building.name).join(', ') || 'the open building'}.${elsewhere(p, where)}`);
  const inOpen = groups.find(g => g.building.id === p.activeBuildingId)?.items ?? [];
  const where1 = groups.map(g => `${g.building.name}${groups.length > 1 ? ` ${g.items.length}` : ''}`).join(', ');
  const at = itemsCentre(inOpen);

  if (action === 'select') {
    const s = useStore.getState();
    s.select(inOpen.map(i => i.id));
    J().set({ gesture: 'point', target: at });
    const away = groups.filter(g => g.building.id !== p.activeBuildingId);
    if (!inOpen.length && away.length === 1 && (s.view === 'site' || s.view === 'world')) s.select([`b:${away[0].building.id}`]);
    const note = away.length ? ` ${away.map(g => `${g.items.length} in ${g.building.name}`).join(', ')} not selectable from here: enter that building.` : '';
    return { ok: true, line: `${n <= 12 ? countWord(n) : n} selected.`, text: `Selected ${inOpen.length} ${what} in ${openOf(p)?.name ?? 'the open building'}.${note}` };
  }

  const ops: Op[] = [];
  let changed = 0, kept = 0;
  const why: string[] = [];
  for (const g of groups) {
    const q = g.building.id === p.activeBuildingId ? p : enterBuilding(p, g.building.id);
    const free = action === 'lock' || action === 'unlock' ? g.items : g.items.filter(i => !i.locked);
    kept += g.items.length - free.length;
    let local: Op[] = [];
    switch (action) {
      case 'remove': {
        const a = removeAction(q, free.map(i => i.id));
        if (a) { local = a.ops; changed += a.items.length; }
        break;
      }
      case 'lock': case 'unlock': {
        const patches = free.map(i => ({ id: i.id, patch: { locked: action === 'lock' } }));
        local = [{ t: 'updateItems', patches }];
        changed += patches.length;
        break;
      }
      case 'recolour': {
        const c = colourOf(str(input.color));
        if (!c) return fail('Say a colour.', 'A colour name (red, blue, green...) or #hex.');
        local = [{ t: 'updateItems', patches: free.map(i => ({ id: i.id, patch: { color: c } })) }];
        changed += free.length;
        break;
      }
      case 'rotate': {
        const angle = num(input.angle) ?? 90;
        const patches = carryRiders(q, free.map(i => ({ id: i.id, patch: { rotation: ((Math.round(i.rotation + angle) % 360) + 360) % 360 } })));
        local = [{ t: 'updateItems', patches }];
        changed += free.length;
        break;
      }
      case 'move': {
        const r = moveOps(q, g.building, free, input, p);
        if (typeof r === 'string') return fail('Cannot move them.', r);
        local = r.ops; changed += r.moved; kept += r.stayed;
        if (r.why) why.push(r.why);
        break;
      }
      default: return fail('Unknown bulk action.', `No bulk action called ${action}.`);
    }
    if (local.length) ops.push(...inBuilding(p, g.building.id, local));
  }
  if (!changed) return fail('Nothing changed.', `${kept ? `${kept} matching items are locked or could not go there.` : 'Nothing to do.'}${why.length ? ` ${why.join(' ')}` : ''}`);
  const verb: Record<string, string> = { remove: 'removed', lock: 'locked', unlock: 'unlocked', recolour: 'recoloured', rotate: 'turned', move: 'moved' };
  if (!await commitOps(ops, `Pilot: ${action} ${changed} ${what}`, at, action === 'move' ? 'place' : 'point')) return changedUnder();
  const live = new Set(useStore.getState().project.items.map(i => i.id));
  if (action !== 'remove') useStore.getState().select(inOpen.map(i => i.id).filter(id => live.has(id)));
  const keptTxt = kept ? ` ${kept} stayed${action === 'move' ? '' : ' (locked)'}.` : '';
  return {
    ok: true, edit: true, partial: kept > 0, line: `${changed <= 12 ? countWord(changed) : changed} ${verb[action]}.`,
    text: `${changed} ${what} ${verb[action]} in ${where1}.${keptTxt}${why.length ? ` ${why.join(' ')}` : ''}${action === 'remove' ? ' Undo restores them.' : ''}`,
  };
}

/** A bulk move: a shift by dx/dy where each item lands clear, or a re-pack into another zone, deck or building. */
function moveOps(q: Project, from: Building, items: Item[], input: Record<string, unknown>, p: Project): { ops: Op[]; moved: number; stayed: number; why?: string } | string {
  const dx = num(input.dx) ?? 0, dy = num(input.dy) ?? 0;
  const to = str(input.to), level = int(input.level);
  if (dx || dy) {
    const moving = new Set(items.map(i => i.id));
    const decks = decksOf(q.hall);
    const hard = q.zones.filter(z => z.kind === 'corridor' || z.kind === 'keepout' || z.hard).map(z => ({ poly: z.polygon, bb: bounds(z.polygon) }));
    const others = q.items.filter(i => !moving.has(i.id)).map(i => ({ deck: decks.of(i), fp: footprint(i), bb: bounds(footprint(i)) }));
    const hit = (a: ReturnType<typeof bounds>, b: ReturnType<typeof bounds>) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
    const patches: { id: Id; patch: Partial<Item> }[] = [];
    let wall = 0, clash = 0;
    for (const it of items) {
      const position = { x: Math.round((it.position.x + dx) * 1000) / 1000, y: Math.round((it.position.y + dy) * 1000) / 1000 };
      const fp = footprint({ ...it, position }), bb = bounds(fp), k = decks.of(it);
      if (bb.x0 < 0 || bb.y0 < 0 || bb.x1 > q.hall.width || bb.y1 > q.hall.depth || hard.some(h => hit(bb, h.bb) && polysOverlap(fp, h.poly))) { wall++; continue; }
      if (others.some(o => o.deck === k && hit(bb, o.bb) && polysOverlap(fp, o.fp))) { clash++; continue; }
      patches.push({ id: it.id, patch: { position } });
    }
    const stayed = items.length - patches.length;
    const why = stayed ? `${wall ? `${wall} would leave the hall or enter a kept-clear zone` : ''}${wall && clash ? '; ' : ''}${clash ? `${clash} would overlap others` : ''}.` : undefined;
    return { ops: patches.length ? [{ t: 'updateItems', patches: carryRiders(q, patches) }] : [], moved: patches.length, stayed, why };
  }
  if (!to && level === undefined) return 'Give dx/dy, to (a zone or building) or level.';
  const dest = to ? findBuilding(p, named(to).text) : undefined;
  const zone = !dest && to ? findZone(to, q) : undefined;
  if (to && !dest && !zone) return `No zone or building called "${to}". Buildings: ${buildingList(p)}.`;
  const target = dest ?? from;
  const same = target.id === from.id;
  const tq = same ? q : enterBuilding(p, target.id);
  const tdecks = decksOf(tq.hall);
  if (level !== undefined && (level < 1 || level > tdecks.count)) return `${target.name} has ${deckWord(tdecks.count)}.`;
  const moving = new Set(items.map(i => i.id));
  let floor: Floor = { hall: tq.hall, zones: tq.zones, items: tq.items.filter(i => !moving.has(i.id)), library: p.library };
  const placed: { src: Item; at: Item }[] = [];
  const byAsset = new Map<Id, Item[]>();
  for (const it of items) { const list = byAsset.get(it.assetId); if (list) list.push(it); else byAsset.set(it.assetId, [it]); }
  for (const list of byAsset.values()) {
    const asset = getAsset(list[0].assetId, p.library);
    if (!asset) continue;
    const r = packFloor(floor, { asset: { ...asset, size: { ...list[0].size } }, count: list.length, region: zone?.polygon, room: zone?.kind === 'room' ? zone.id : undefined, decks: level ? [level - 1] : undefined, spots: baySpots(target, asset) });
    r.items.forEach((at, k) => placed.push({ src: list[k], at }));
    floor = { ...floor, items: [...floor.items, ...r.items] };
  }
  if (!placed.length) return `No room for them in ${zone ? zone.name : target.name}${level ? ` deck ${level}` : ''}.`;
  const stayed = items.length - placed.length;
  const why = stayed ? `${stayed} found no room in ${zone ? zone.name : target.name}.` : undefined;
  if (same) {
    const patches = placed.map(({ src, at }) => ({ id: src.id, patch: { position: at.position, rotation: at.rotation, elevation: at.elevation } }));
    return { ops: [{ t: 'updateItems', patches }], moved: placed.length, stayed, why };
  }
  const gone = removeAction(q, placed.map(x => x.src.id));
  const arrivals = placed.map(({ src, at }) => ({ ...src, id: at.id, label: at.label, position: at.position, rotation: at.rotation, elevation: at.elevation, groupId: undefined }));
  return { ops: [...(gone?.ops ?? []), ...inBuilding(q, target.id, [{ t: 'addItems', items: arrivals }])], moved: placed.length, stayed, why };
}

// ---------------------------------------------------------------- looking (read-only)

/** Per building: count, per deck, and the commonest kinds. */
function countsText(p: Project, w: Where): string {
  const groups = matchItems(p, w);
  if (groups.problem) return groups.problem;
  const out = groups.groups.map(({ building: b, items }) => {
    const decks = decksOf(b.doc.hall);
    const kinds = new Map<string, number>();
    for (const it of items) kinds.set(it.name, (kinds.get(it.name) ?? 0) + 1);
    const top = [...kinds].sort((a, c) => c[1] - a[1]).slice(0, 6).map(([k, n]) => `${k} ${n}`).join(', ');
    const per = decks.count > 1 ? ` (${Array.from({ length: decks.count }, (_, k) => `deck ${k + 1}: ${items.filter(i => decks.of(i) === k).length}`).join(', ')})` : '';
    return `${b.name}: ${items.length}${per}${top ? `; ${top}` : ''}.`;
  });
  if (!w.building && p.buildings.length > 1) {
    const all = matchItems(p, { ...w, building: 'all' }).groups.filter(g => g.items.length);
    out.push(`Site: ${all.reduce((s, g) => s + g.items.length, 0)} (${all.map(g => `${g.building.name} ${g.items.length}`).join(', ') || 'none'}).`);
  }
  return `Counts of ${whatOf(w)}. ${out.join(' ')}`;
}

function itemsText(p: Project, w: Where): string {
  const m = matchItems(p, w);
  if (m.problem) return m.problem;
  return m.groups.map(({ building: b, items }) => {
    const decks = decksOf(b.doc.hall);
    const rows = items.slice(0, 30).map(i => `${tagOf(i)} ${i.name} ${xy(i.position)}${decks.count > 1 ? ` d${decks.of(i) + 1}` : ''}${i.rotation ? ` r${Math.round(i.rotation)}` : ''}${i.locked ? ' locked' : ''}`);
    return `${b.name}, ${items.length} ${whatOf(w)}: ${rows.join('; ') || 'none'}${items.length > 30 ? `; +${items.length - 30} more` : ''}.`;
  }).join(' ');
}

/** Floor per deck: area, kept-clear zones, what stands there, what is left; with an asset, how many more fit. */
function freeText(p: Project, w: Where, asset?: AssetDef): string {
  const b = w.building ? findBuilding(p, w.building) : openOf(p);
  if (!b) return `No building called "${w.building}". Buildings: ${buildingList(p)}.`;
  const doc = b.doc, decks = decksOf(doc.hall);
  const zone = w.zone ? findZone(w.zone, doc) : undefined;
  if (w.zone && !zone) return `No zone called "${w.zone}" in ${b.name}.`;
  const area = zone ? polygonArea(zone.polygon) : doc.hall.width * doc.hall.depth;
  const clear = zone ? 0 : doc.zones.filter(z => z.kind === 'corridor' || z.kind === 'keepout' || z.hard).reduce((s, z) => s + polygonArea(z.polygon), 0);
  const list = w.level ? [w.level - 1] : Array.from({ length: decks.count }, (_, k) => k);
  const zb = zone ? bounds(zone.polygon) : null;
  const inZone = (i: Item) => !zb || (zb.x0 <= i.position.x && i.position.x <= zb.x1 && zb.y0 <= i.position.y && i.position.y <= zb.y1);
  const rows = list.map(k => {
    const used = doc.items.filter(i => decks.of(i) === k && i.elevation - decks.floor(k) < 2.1 && inZone(i)).reduce((s, i) => s + i.size.w * i.size.d, 0);
    const free = Math.max(0, area - clear - used);
    return `${decks.count > 1 ? `deck ${k + 1}: ` : ''}${Math.round(free)} of ${Math.round(area)} m² free (${Math.round((free / area) * 100)}%)`;
  });
  let more = '';
  if (asset) {
    const r = packFloor({ ...doc, library: p.library }, { asset, count: Infinity, decks: list, region: zone?.polygon, room: zone?.kind === 'room' ? zone.id : undefined, spots: baySpots(b, asset) });
    const total = r.decks.reduce((s, d) => s + d.room, 0);
    more = ` Room for ${total} more ${asset.name}${r.decks.length > 1 ? ` (${r.decks.map(d => d.room).join('+')} by deck)` : ''}${total ? `, ${r.how}` : `: ${r.short}`}.`;
  }
  return `${b.name}${zone ? ` ${zone.name}` : ''} ${r1(doc.hall.width)} x ${r1(doc.hall.depth)} m${deckNote(b)}${clear ? `, ${Math.round(clear)} m² kept clear (aisles, keep-outs)` : ''}: ${rows.join('; ')}.${more}`;
}

/** An item, zone, building or site element as a site box, for distances. */
function siteBox(p: Project, phrase: string): { name: string; box: ReturnType<typeof bounds> } | undefined {
  const text = named(phrase).text;
  const open = activeBuilding(p);
  const it = findItem(text, p);
  if (it && open) return { name: tagOf(it), box: bounds(footprint(it).map(v => toSite(open, v))) };
  const z = findZone(text, p);
  if (z && open) return { name: z.name, box: bounds(z.polygon.map(v => toSite(open, v))) };
  const t = siteTarget(p, text);
  return t ? { name: t.name, box: t.box } : undefined;
}

function distanceText(p: Project, a: string, b: string): string {
  const A = siteBox(p, a), B = siteBox(p, b);
  if (!A || !B) return `Not found: ${[!A ? a : '', !B ? b : ''].filter(Boolean).join(', ')}.`;
  const ca = { x: (A.box.x0 + A.box.x1) / 2, y: (A.box.y0 + A.box.y1) / 2 }, cb = { x: (B.box.x0 + B.box.x1) / 2, y: (B.box.y0 + B.box.y1) / 2 };
  const gx = Math.max(0, B.box.x0 - A.box.x1, A.box.x0 - B.box.x1), gy = Math.max(0, B.box.y0 - A.box.y1, A.box.y0 - B.box.y1);
  return `${A.name} to ${B.name}: ${r1(Math.hypot(ca.x - cb.x, ca.y - cb.y))} m centre to centre, ${r1(Math.hypot(gx, gy))} m clear between them${gx && gy ? '' : gx ? ' (east-west)' : gy ? ' (north-south)' : ', touching or overlapping'}.`;
}

function widthsText(p: Project, w: Where): string {
  const b = w.building ? findBuilding(p, w.building) : openOf(p);
  if (!b) return `No building called "${w.building}".`;
  const scene = sceneOf(p, b);
  const cs = scene.zones.filter(z => z.kind === 'corridor');
  if (!cs.length) return `${b.name} has no corridors. Gaps between two things: inspect distance.`;
  const seen = new Map<string, number>();
  const rows = cs.map(z => {
    const c = corridorWidth(scene, z);
    const k = (seen.get(z.name) ?? 0) + 1;
    seen.set(z.name, k);
    return `${z.name}${cs.filter(x => x.name === z.name).length > 1 ? ` ${k}` : ''} ${r1(c.min)} m clear${c.required ? `, needs ${r1(c.required)}` : ''}${c.ok ? '' : ' TOO NARROW'}`;
  });
  return `${b.name} corridors: ${rows.join('; ')}.`;
}

function bboxText(p: Project, w: Where): string {
  const m = matchItems(p, w);
  if (m.problem) return m.problem;
  return m.groups.filter(g => g.items.length).map(({ building: b, items }) => {
    const bb = bounds(items.flatMap(i => footprint(i)));
    return `${b.name}, ${items.length} ${whatOf(w)}: x ${r1(bb.x0)}-${r1(bb.x1)}, y ${r1(bb.y0)}-${r1(bb.y1)} (${r1(bb.x1 - bb.x0)} x ${r1(bb.y1 - bb.y0)} m), centre ${r1((bb.x0 + bb.x1) / 2)},${r1((bb.y0 + bb.y1) / 2)}.`;
  }).join(' ') || `No ${whatOf(w)}.${elsewhere(p, w)}`;
}

async function runInspect(input: Record<string, unknown>): Promise<ExecResult> {
  const p = useStore.getState().project;
  const what = str(input.what) || 'counts';
  const w = whereOf(input.where);
  const assetName = str(input.asset);
  const asset = assetName ? assetFor(assetName, p) : undefined;
  if (assetName && !asset) return fail('Not in the catalogue.', `No catalogue item matches "${assetName}".`);
  let text: string;
  switch (what) {
    case 'counts': text = countsText(p, w); break;
    case 'items': text = itemsText(p, w); break;
    case 'free': text = freeText(p, w, asset); break;
    case 'capacity': if (!asset) return fail('Say what to fit.', 'capacity needs asset.'); text = freeText(p, w, asset); break;
    case 'distance': {
      const a = str(input.from), b = str(input.to);
      if (!a || !b) return fail('Say from and to.');
      text = distanceText(p, a, b);
      break;
    }
    case 'widths': text = widthsText(p, w); break;
    case 'bbox': text = bboxText(p, w); break;
    default: return fail('Unknown inspection.', `No inspect called ${what}.`);
  }
  const ok = !/^(No building|No zone|Not found)/.test(text);
  return { ok, line: words(text, 8), text, result: cut(text, RESULT_MAX) };
}

// ---------------------------------------------------------------- script

type ScriptModule = { runScript: (input: { code: string; why: string }) => Promise<ExecResult> };
/** The sandboxed script tool, loaded on first use; a build without it reports so instead of failing. */
const SCRIPT = Object.values(import.meta.glob<ScriptModule>('../script/index.ts'))[0];

async function runScriptTool(input: Record<string, unknown>): Promise<ExecResult> {
  if (!SCRIPT) return fail('Scripts unavailable.', 'This build has no script runtime; use the other tools.');
  let mod: ScriptModule;
  try { mod = await SCRIPT(); } catch (e) {
    return fail('Scripts unavailable.', `The script runtime did not load (${e instanceof Error ? e.message : String(e)}); use the other tools.`);
  }
  return mod.runScript({ code: typeof input.code === 'string' ? input.code : '', why: str(input.why) || 'Script' });
}

// ---------------------------------------------------------------- what changed, for the model

const deckTag = (decks: ReturnType<typeof decksOf>, it: Item) => (decks.count > 1 ? ` d${decks.of(it) + 1}` : '');
const range = (items: Item[]) => (items.length > 2 ? `${tagOf(items[0])}-${tagOf(items[items.length - 1])}` : items.map(tagOf).join(', '));

/** Item changes in one building: added, removed, moved, turned and edited, compact. */
function itemChanges(before: Item[], after: Item[], decks: ReturnType<typeof decksOf>): string[] {
  if (before === after) return [];
  const old = new Map(before.map(i => [i.id, i]));
  const now = new Set(after.map(i => i.id));
  const added: Item[] = [], moved: [Item, Item][] = [], turned: [Item, Item][] = [];
  let recoloured = 0, locked = 0, unlocked = 0, swapped = 0, renamed = 0;
  for (const it of after) {
    const o = old.get(it.id);
    if (!o) { added.push(it); continue; }
    if (o === it) continue;
    if (o.position.x !== it.position.x || o.position.y !== it.position.y || o.elevation !== it.elevation) moved.push([o, it]);
    if (o.rotation !== it.rotation) turned.push([o, it]);
    if (o.color !== it.color && o.assetId === it.assetId) recoloured++;
    if (!!o.locked !== !!it.locked) { if (it.locked) locked++; else unlocked++; }
    if (o.assetId !== it.assetId) swapped++;
    else if (o.name !== it.name) renamed++;
  }
  const removed = before.filter(i => !now.has(i.id));
  const out: string[] = [];
  if (added.length) {
    const kinds = new Map<string, Item[]>();
    for (const it of added) kinds.set(it.name, [...(kinds.get(it.name) ?? []), it]);
    for (const [name, list] of kinds) {
      if (list.length <= 4) out.push(`+${list.map(i => `${tagOf(i)} ${name} ${xy(i.position)}${deckTag(decks, i)} r${Math.round(i.rotation)}`).join(', ')}`);
      else {
        const bb = bounds(list.map(i => i.position));
        out.push(`+${list.length} ${name} ${range(list)} in ${r1(bb.x0)},${r1(bb.y0)}..${r1(bb.x1)},${r1(bb.y1)}`);
      }
    }
  }
  if (removed.length) out.push(removed.length <= 6 ? `-${removed.map(tagOf).join(', ')}` : `-${removed.length} items (${range(removed)})`);
  if (moved.length) {
    if (moved.length <= 4) out.push(`moved ${moved.map(([o, n]) => `${tagOf(n)} ${xy(o.position)}->${xy(n.position)}${decks.count > 1 && decks.of(o) !== decks.of(n) ? ` d${decks.of(o) + 1}->d${decks.of(n) + 1}` : ''}`).join(', ')}`);
    else {
      const d0 = { x: moved[0][1].position.x - moved[0][0].position.x, y: moved[0][1].position.y - moved[0][0].position.y };
      const same = moved.every(([o, n]) => Math.abs(n.position.x - o.position.x - d0.x) < 1e-3 && Math.abs(n.position.y - o.position.y - d0.y) < 1e-3);
      out.push(`moved ${moved.length}${same ? ` by ${r1(d0.x)},${r1(d0.y)}` : ''}`);
    }
  }
  if (turned.length) out.push(turned.length <= 4 ? `turned ${turned.map(([o, n]) => `${tagOf(n)} r${Math.round(o.rotation)}->${Math.round(n.rotation)}`).join(', ')}` : `turned ${turned.length}`);
  if (recoloured) out.push(`recoloured ${recoloured}`);
  if (locked) out.push(`locked ${locked}`);
  if (unlocked) out.push(`unlocked ${unlocked}`);
  if (swapped) out.push(`swapped ${swapped}`);
  if (renamed) out.push(`renamed ${renamed}`);
  return out;
}

/** Everything that differs between two projects, as short clauses per building and for the site. */
export function changes(a: Project, b: Project): string {
  if (a === b) return '';
  const out: string[] = [];
  const before = new Map(resolvedBuildings(a).map(x => [x.id, x]));
  const after = resolvedBuildings(b);
  for (const nb of after) {
    const ob = before.get(nb.id);
    if (!ob) { out.push(`New building ${nb.name} (${nb.kind}, ${siteSize(nb)} m${deckNote(nb)}, centre ${siteCentre(nb)}, ${nb.doc.items.length} items).`); continue; }
    const parts: string[] = [];
    if (ob.name !== nb.name) parts.push(`renamed from ${ob.name}`);
    if (ob.origin.x !== nb.origin.x || ob.origin.y !== nb.origin.y || ob.rotation !== nb.rotation) parts.push(`now centre ${siteCentre(nb)}${ob.rotation !== nb.rotation ? ` r${nb.rotation}` : ''}`);
    const oh = ob.doc.hall, nh = nb.doc.hall;
    if (oh !== nh) {
      if (oh.width !== nh.width || oh.depth !== nh.depth) parts.push(`hall ${r1(nh.width)} x ${r1(nh.depth)} m`);
      if (decksOf(oh).count !== decksOf(nh).count) parts.push(deckWord(decksOf(nh).count));
      if (oh.openings.length !== nh.openings.length) parts.push(`${nh.openings.length} openings`);
    }
    parts.push(...itemChanges(ob.doc.items, nb.doc.items, decksOf(nh)));
    if (ob.doc.zones !== nb.doc.zones) {
      const ids = new Set(ob.doc.zones.map(z => z.id));
      const kept = new Set(nb.doc.zones.map(z => z.id));
      const add = nb.doc.zones.filter(z => !ids.has(z.id)).map(z => `+zone ${z.name} ${xy(centreOf(z.polygon))}`);
      const gone = ob.doc.zones.filter(z => !kept.has(z.id)).map(z => `-zone ${z.name}`);
      const ren = nb.doc.zones.filter(z => { const o = ob.doc.zones.find(x => x.id === z.id); return o && o.name !== z.name; }).map(z => `zone renamed ${z.name}`);
      parts.push(...add, ...gone, ...ren);
    }
    if (ob.doc.flows !== nb.doc.flows && ob.doc.flows.length !== nb.doc.flows.length) parts.push(`${nb.doc.flows.length} flows`);
    if (parts.length) out.push(`${nb.name}: ${parts.join('; ')}.`);
  }
  for (const ob of before.values()) if (!after.some(x => x.id === ob.id)) out.push(`Removed building ${ob.name}.`);
  if (a.site.width !== b.site.width || a.site.depth !== b.site.depth) out.push(`Site now ${b.site.width} x ${b.site.depth} m.`);
  if (a.comments.length !== b.comments.length) out.push(`${b.comments.length - a.comments.length > 0 ? '+' : ''}${b.comments.length - a.comments.length} notes.`);
  if (a.activeBuildingId !== b.activeBuildingId) out.push(`Open building: ${activeBuilding(b)?.name ?? ''}.`);
  return out.join(' ');
}

/** The model's account of one call: the tool's own words, then what changed in the layout. */
function report(r: ExecResult, before: Project, after: Project): string {
  if (r.result) return cut(r.result, RESULT_MAX + 100);
  const head = r.ok ? r.text : `Failed: ${r.text}`;
  const ch = changes(before, after);
  return cut(ch ? `${head} Changes: ${ch}` : head, RESULT_MAX);
}

async function run(name: string, input: Record<string, unknown>): Promise<ExecResult> {
  switch (name) {
    case 'command': return runCommand(str(input.phrase));
    case 'place': return runPlace(input);
    case 'move': return runMove(input);
    case 'edit': return runEdit(input);
    case 'remove': return runRemove(input);
    case 'clear': return runClear(input);
    case 'undo': return runUndo(input);
    case 'app': return runAppTool(input);
    case 'zone': return runZone(input);
    case 'hall': return runHall(input);
    case 'flow': return runFlow(input);
    case 'note': return runNote(input);
    case 'focus': return runFocus(input);
    case 'building': return runBuilding(input);
    case 'bulk': return runBulk(input);
    case 'inspect': return runInspect(input);
    case 'script': return runScriptTool(input);
    default: return fail('Unknown tool.', `No tool named ${name}.`);
  }
}

/** Execute one brain tool call. Never throws: failures come back as { ok: false }, and every result carries `result`. */
export async function execute(tool: ToolCall): Promise<ExecResult> {
  const input = tool.input && typeof tool.input === 'object' ? tool.input : {};
  const before = useStore.getState().project;
  let r: ExecResult;
  try {
    r = await run(tool.name, input);
  } catch (e) {
    const applied = useStore.getState().project !== before ? 'part of it was applied (see Changes)' : 'nothing was applied';
    r = fail('That failed.', `${tool.name} stopped on an internal error (${cut(e instanceof Error ? e.message : String(e), 200)}); ${applied}. Try other inputs or another tool.`);
  }
  let summary: string;
  try {
    summary = report(r, before, useStore.getState().project);
  } catch {
    summary = cut(r.text, RESULT_MAX);
  }
  return { ...r, result: summary };
}
