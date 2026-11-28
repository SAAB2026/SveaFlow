import type { AssetDef, Comment, Flow, Item, Project, Vec2, Zone, ZoneKind } from '../../core/types';
import { useStore, type Op } from '../../core/store';
import { bounds, pointInPoly, rect } from '../../core/geometry';
import { useJarvis, type PlanPoint } from '../contract';
import { jumpPlaces, type AppCommand, type ExportKind } from '../../ai/commands';
import { knownAssets, norm, resolveAsset, resolveTarget } from '../../ai/parse';
import { rank, score, type Place } from '../../nav/place';
import { resolvedBuildings } from '../../core/site';
import { groupAction, removeAction, swapAction } from '../../core/actions';
import { resizeOps, openingOnWall, openingClash, addOpening, removeOpening, nextName, type Side as WallSide } from '../../core/hallEdit';
import { spokenName, words } from './text';
import { goTo } from '../../nav/goTo';
import { classify } from './classify';
import { resolveDeixis } from './deixis';
import { liveRefs, remember } from './context';
import { LEAD_MS, dropItems, runAct, runApp, runLayout, runNudge, settle, wait, type Outcome } from './act';
import { assetGrounded } from './grounded';
import { arrangeItems, type Anchor, type Arrange, type Side } from './arrange';

// Runs one brain tool call (JARVIS_TOOLS) against the live layout and reports what happened.

export interface ToolCall { id?: string; name: string; input: Record<string, unknown> }
export interface ExecResult {
  ok: boolean;
  /** Spoken confirmation, a few words. */
  line: string;
  /** What happened, with the reason when it failed (for the model and the panel). */
  text: string;
  /** The layout changed (placed, moved, turned or removed something). */
  edit?: boolean;
  /** Moved through history (undo or redo): the turn must not be folded into one step. */
  history?: boolean;
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const tagOf = (it: Pick<Item, 'label' | 'name'>) => it.label || it.name;
const view = () => { const s = useStore.getState(); return { view: s.view, theme: s.theme }; };
const result = (o: Outcome, edit = false): ExecResult => ({ ok: o.ok, line: o.line, text: o.ok ? o.line : o.detail ?? o.line, edit: o.ok && edit });
const fail = (line: string, detail?: string): ExecResult => result(settle({ ok: false, line, detail }));
const cap1 = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const J = () => useJarvis.getState();
const COUNT = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];
const countWord = (n: number) => COUNT[n] ?? String(n);
const plural = (s: string) => (/(s|x|z|ch|sh)$/i.test(s) ? `${s}es` : `${s}s`);
const shortName = (name: string) => spokenName(name).split(/\s+/).slice(0, 2).join(' ').toLowerCase().replace(/\bcnc\b/, 'CNC').replace(/\beur\b/, 'EUR').replace(/\bagv\b/, 'AGV');

/** A name from the brain, with pointing words resolved ("this", "here"). */
function named(phrase: string): { text: string; point?: PlanPoint } {
  const d = resolveDeixis(phrase, liveRefs());
  return { text: d.text, point: d.point };
}

function findItem(phrase: string, p: Project): Item | undefined {
  const q = phrase.trim().toLowerCase();
  if (!q) return undefined;
  const exact = p.items.find(i => i.label.toLowerCase() === q) ?? p.items.find(i => i.name.toLowerCase() === q);
  if (exact) return exact;
  const t = resolveTarget(phrase, p);
  if (t?.kind === 'item') return p.items.find(i => i.id === t.id);
  // "M4 band saw" or "the band saw": the first word as a tag, or a name that fits one item only.
  const first = q.split(/\s+/)[0];
  const byTag = p.items.find(i => i.label.toLowerCase() === first);
  if (byTag) return byTag;
  const hits = p.items.filter(i => norm(i.name).includes(norm(q)));
  return hits.length === 1 ? hits[0] : undefined;
}

function findZone(phrase: string, p: Project): Zone | undefined {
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

async function runCommand(phrase: string): Promise<ExecResult> {
  const s = useStore.getState();
  const d = classify(phrase, s.project, { ...view(), smart: false, refs: liveRefs() });
  if (d.route !== 'reflex') return { ok: false, line: 'Command not understood.', text: `Not understood: ${phrase}` };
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

// ---------------------------------------------------------------- placing

function assetFor(name: string, p: Project): AssetDef | undefined {
  const exact = knownAssets(p).find(a => norm(a.name) === norm(name));
  if (exact) return exact;
  const a = resolveAsset(name, p);
  return a && assetGrounded(name, a.id, p) ? a : undefined;
}

async function runPlace(input: Record<string, unknown>): Promise<ExecResult> {
  const p = useStore.getState().project;
  const asked = str(input.asset);
  const asset = assetFor(asked, p);
  if (!asset) return fail('Not in the catalogue.', `No catalogue item matches "${asked}".`);
  const count = Math.max(1, Math.min(24, Math.round(num(input.count) ?? (str(input.arrange) === 'fill' ? 12 : 1))));
  const arrange = (str(input.arrange) || undefined) as Arrange | undefined;
  const side = (str(input.side) || undefined) as Side | undefined;
  const near = str(input.near);
  const at = input.at as { x?: unknown; y?: unknown } | undefined;
  const rot = num(input.rotation);
  let anchor = anchorOf(near, p);
  if (anchor === null) return fail('Target not found.', `Nothing called "${near}" in this layout.`);
  if (!anchor && at && num(at.x) !== undefined && num(at.y) !== undefined) anchor = { kind: 'point', at: { x: num(at.x)!, y: num(at.y)! } };

  const spec = { asset, count, arrange, anchor: anchor ?? undefined, side, rotation: rot, spacing: num(input.spacing), within: arrange === 'fill' };
  let res = arrangeItems(p, spec);
  // A dense hall: the nearest legal alternative instead of a refusal, and the reply says where they went.
  let moved = '';
  if (!res.items.length) {
    const alt = placeElsewhere(p, spec);
    if (!alt) return fail('No room there.', res.short ?? 'No free floor for it.');
    res = alt.res;
    moved = alt.where;
  }
  const nm = shortName(asset.name);
  const n = res.items.length;
  await dropItems(res.items, `Pilot: place ${n > 1 ? `${n} ` : ''}${n > 1 ? plural(nm) : nm}`);
  J().set({ gesture: 'nod' });
  const what = n === 1 ? cap1(nm) : `${countWord(n)} ${plural(nm)}`;
  if (moved) {
    const where = moved === 'near' ? `${what} placed nearby` : `${what} placed in ${moved}`;
    const line = `No room there. ${where}${n < count ? `, ${n} of ${count}` : ''}.`;
    const tags = n > 1 ? `${res.items[0].label}-${res.items[n - 1].label}` : res.items[0].label;
    return { ok: true, line, text: `${line} ${tags}, ${res.how}.`, edit: true };
  }
  const line = n === 1 ? `${cap1(nm)} placed.` : `${countWord(n)} ${plural(nm)} placed.`;
  const tags = res.items.length > 1 ? `${res.items[0].label}-${res.items[res.items.length - 1].label}` : res.items[0].label;
  const sc = res.score !== undefined && res.scoreBefore !== undefined ? ` Score ${res.scoreBefore} to ${res.score}.` : '';
  if (n < count && num(input.count) !== undefined) return { ok: true, line: `${n} of ${count} fit. Placed.`, text: `${line} ${tags}, ${res.how}. ${res.short ?? ''}${sc}`.trim(), edit: true };
  return { ok: true, line, text: `${line} ${tags}, ${res.how}.${sc}`, edit: true };
}

type Spec = Parameters<typeof arrangeItems>[1];

/**
 * Where the asked spot has no room: the same anchor with a free arrangement, then the work and storage
 * zones nearest the anchor, then anywhere in the hall. Fewer items are fine; `where` names the place.
 */
function placeElsewhere(p: Project, spec: Spec): { res: ReturnType<typeof arrangeItems>; where: string } | null {
  const loose = { ...spec, arrange: undefined, side: undefined, within: false };
  if (spec.anchor && spec.arrange !== undefined && spec.arrange !== 'auto') {
    const r = arrangeItems(p, loose);
    if (r.items.length) return { res: r, where: 'near' };
  }
  const from = spec.anchor?.kind === 'item' ? spec.anchor.item.position
    : spec.anchor?.kind === 'point' ? spec.anchor.at
    : spec.anchor?.kind === 'zone' ? centreOf(spec.anchor.zone.polygon) : { x: p.hall.width / 2, y: p.hall.depth / 2 };
  const own = spec.anchor?.kind === 'zone' ? spec.anchor.zone.id : undefined;
  const zones = p.zones
    .filter(z => (z.kind === 'work' || z.kind === 'storage' || z.kind === 'room') && z.id !== own)
    .map(z => ({ z, d: Math.hypot(centreOf(z.polygon).x - from.x, centreOf(z.polygon).y - from.y) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, 4);
  for (const { z } of zones) {
    const r = arrangeItems(p, { ...loose, anchor: { kind: 'zone', zone: z }, arrange: 'fill', within: true });
    if (r.items.length) return { res: r, where: spokenName(z.name) };
  }
  const r = arrangeItems(p, { ...loose, anchor: undefined, arrange: 'fill' });
  if (!r.items.length) return null;
  const z = p.zones.find(zz => zz.kind !== 'corridor' && pointInPoly(r.items[0].position, zz.polygon));
  return { res: r, where: z ? spokenName(z.name) : 'the free floor' };
}

function centreOf(poly: Vec2[]): Vec2 {
  const b = bounds(poly);
  return { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 };
}

// ---------------------------------------------------------------- moving and editing

const SIDE_POINT = (side: string, p: Project): PlanPoint | undefined => {
  const W = p.hall.width, D = p.hall.depth;
  if (!side) return undefined;
  return { x: side.includes('east') ? W - 1.5 : side.includes('west') ? 1.5 : W / 2, y: side.includes('south') ? D - 1.5 : side.includes('north') ? 1.5 : D / 2 };
};

async function runMove(input: Record<string, unknown>): Promise<ExecResult> {
  const p = useStore.getState().project;
  const who = named(str(input.target)).text;
  const item = findItem(who, p);
  if (!item) return fail('Item not found.', `Nothing called "${str(input.target)}" in this layout.`);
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
  if (!did) return fail('No destination given.');
  const line = [...new Set(lines)].join(' ');
  return { ok: true, line, text: line, edit: true };
}

function itemsOf(names: string[], p: Project): { items: Item[]; missing: string[] } {
  const items: Item[] = [], missing: string[] = [];
  for (const raw of names) {
    const it = findItem(named(raw).text, p);
    if (it) { if (!items.includes(it)) items.push(it); } else missing.push(raw);
  }
  return { items, missing };
}

const listOf = (v: unknown) => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);

function pointOf(items: Item[]): PlanPoint | null {
  if (!items.length) return null;
  return { x: items.reduce((s, i) => s + i.position.x, 0) / items.length, y: items.reduce((s, i) => s + i.position.y, 0) / items.length };
}

/** Apply ops as one step after the hand starts moving. */
async function applyStep(ops: Op[], label: string, at: PlanPoint | null, line: string, gesture: 'point' | 'place' = 'point'): Promise<ExecResult> {
  J().set({ gesture, target: at });
  await wait(LEAD_MS);
  useStore.getState().apply(ops, label);
  J().set({ gesture: 'nod' });
  return { ok: true, line, text: line, edit: true };
}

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
  const { items, missing } = itemsOf(names, p);
  if (!items.length) return fail('Item not found.', `Nothing called ${names.join(', ') || 'that'} in this layout.`);
  const tags = items.length > 2 ? `${countWord(items.length)} items` : items.map(tagOf).join(' and ');
  const at = pointOf(items);
  const note = missing.length ? ` Not found: ${missing.join(', ')}.` : '';
  const done = (r: ExecResult): ExecResult => (note ? { ...r, text: r.text + note } : r);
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
      const name = str(input.name);
      if (!name || items.length !== 1) return fail('Say the new name.');
      return done(await applyStep([{ t: 'updateItems', patches: [{ id: items[0].id, patch: { name } }] }], `Pilot: rename ${tags}`, at, `${tagOf(items[0])} renamed.`));
    }
    default: return fail('Unknown edit.', `No edit called ${action}.`);
  }
}

/** Removals the brain may make in one request, each by name. */
export const MAX_REMOVALS = 8;

async function runRemove(input: Record<string, unknown>): Promise<ExecResult> {
  const p = useStore.getState().project;
  const names = listOf(input.targets);
  const legacy = str(input.target);
  if (legacy) names.push(legacy);
  if (names.length > MAX_REMOVALS) return fail('Name each item to remove.', `At most ${MAX_REMOVALS} items per request.`);
  const { items, missing } = itemsOf(names, p);
  if (!items.length) return fail('Item not found.', `Nothing called ${names.join(', ') || 'that'} in this layout.`);
  const a = removeAction(p, items.map(i => i.id));
  if (!a) return fail('Item is locked.');
  const tags = items.length > 2 ? `${countWord(items.length)} items` : items.map(tagOf).join(' and ');
  const r = await applyStep(a.ops, `Pilot: remove ${tags}`, pointOf(items), `${tags} removed.`);
  return missing.length ? { ...r, text: `${r.text} Not found: ${missing.join(', ')}.` } : r;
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
  return applyStep(a.ops, z ? `Pilot: clear ${z.name}` : 'Pilot: clear hall', pointOf(items), line);
}

async function runUndo(input: Record<string, unknown>): Promise<ExecResult> {
  const redo = input.redo === true;
  const st = useStore.getState();
  const want = Math.max(1, Math.min(50, Math.round(num(input.steps) ?? 1)));
  const have = redo ? st.future.length : st.past.length;
  if (!have) return { ...fail(redo ? 'Nothing to redo.' : 'Nothing to undo.'), history: true };
  const n = Math.min(want, have);
  J().set({ gesture: 'point' });
  for (let k = 0; k < n; k++) (redo ? useStore.getState().redo : useStore.getState().undo)();
  J().set({ gesture: 'nod' });
  const verb = redo ? 'Redid' : 'Undid';
  const line = n === 1 ? (redo ? 'Redone.' : 'Undone.') : `${verb} ${countWord(n).toLowerCase()} changes.`;
  return { ok: true, line, text: n < want ? `${line} Only ${n} available.` : line, history: true };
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
      return pl ? { kind: 'goto', place: pl } : `No building called ${value}.`;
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
  const name = str(input.name);
  if (action === 'rename' || action === 'remove') {
    const z = findZone(name, p);
    if (!z) return fail('Zone not found.', `No zone called "${name}".`);
    const c = bounds(z.polygon);
    const at = { x: (c.x0 + c.x1) / 2, y: (c.y0 + c.y1) / 2 };
    if (action === 'remove') return applyStep([{ t: 'setZones', zones: p.zones.filter(x => x.id !== z.id) }], `Pilot: remove ${z.name}`, at, 'Zone removed.');
    const nn = str(input.new_name);
    if (!nn) return fail('Say the new name.');
    return applyStep([{ t: 'setZones', zones: p.zones.map(x => (x.id === z.id ? { ...x, name: nn } : x)) }], `Pilot: rename ${z.name}`, at, 'Zone renamed.');
  }
  let kind = (str(input.kind) || 'work') as ZoneKind;
  const W = p.hall.width, D = p.hall.depth;
  let w = num(input.w), d = num(input.d);
  let c: Vec2;
  const anchor = anchorOf(str(input.near), p);
  if (anchor === null) return fail('Target not found.', `Nothing called "${str(input.near)}".`);
  const at = input.at as { x?: unknown; y?: unknown } | undefined;
  const side = str(input.side);
  if (anchor && anchor.kind !== 'point') {
    // Around an item or zone: its outline plus a metre, unless a size was given.
    const b = bounds(anchor.kind === 'item' ? [anchor.item.position, ...rect(anchor.item.position.x - anchor.item.size.w / 2, anchor.item.position.y - anchor.item.size.d / 2, anchor.item.position.x + anchor.item.size.w / 2, anchor.item.position.y + anchor.item.size.d / 2)] : anchor.zone.polygon);
    c = { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 };
    w ??= b.x1 - b.x0 + 2; d ??= b.y1 - b.y0 + 2;
  } else if (anchor?.kind === 'point') c = anchor.at;
  else if (at && num(at.x) !== undefined && num(at.y) !== undefined) c = { x: num(at.x)!, y: num(at.y)! };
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
    const ops = resizeOps(p, side, m);
    if (!ops.length) return fail('Cannot resize that.');
    return applyStep(ops, `Pilot: resize hall`, null, m > 0 ? 'Hall extended.' : 'Hall shortened.');
  }
  if (action === 'add_door' || action === 'add_gate') {
    if (!side) return fail('Say which wall.');
    const along = side === 'n' || side === 's' ? hall.width : hall.depth;
    const want = Math.max(1, Math.min(along - 1, num(input.at) ?? along / 2));
    const kind = action === 'add_gate' ? 'gate' : 'door';
    const name = str(input.name) || nextName(hall.openings.map(x => x.name), kind === 'gate' ? 'Gate' : 'Door');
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
    if (!o) return fail('Opening not found.');
    return applyStep([{ t: 'setHall', hall: removeOpening(hall, o.id) }], `Pilot: remove ${o.name}`, { x: (o.a.x + o.b.x) / 2, y: (o.a.y + o.b.y) / 2 }, 'Opening removed.');
  }
  return fail('Unknown hall edit.');
}

const FLOW_COLORS = ['#0b5fff', '#e11d48', '#16a34a', '#f59e0b', '#7c3aed', '#0891b2'];

async function runFlow(input: Record<string, unknown>): Promise<ExecResult> {
  const p = useStore.getState().project;
  const action = str(input.action);
  const name = str(input.name);
  const flowNamed = (q: string) => p.flows.find(f => norm(f.name) === norm(q)) ?? p.flows.find(f => norm(f.name).includes(norm(q)));
  if (action === 'optimise') {
    const f = name ? flowNamed(name) : undefined;
    if (name && !f) return fail('Flow not found.');
    return result(await runLayout({ kind: 'optimiseFlow', flowId: f?.id }), true);
  }
  if (action === 'remove') {
    const f = flowNamed(name);
    if (!f) return fail('Flow not found.');
    return applyStep([{ t: 'setFlows', flows: p.flows.filter(x => x.id !== f.id) }], `Pilot: remove flow ${f.name}`, null, 'Flow removed.');
  }
  const { items, missing } = itemsOf(listOf(input.steps), p);
  if (items.length < 2) return fail('Name two or more stations.', missing.length ? `Not found: ${missing.join(', ')}.` : undefined);
  const flow: Flow = {
    id: `f_${Math.random().toString(36).slice(2, 9)}`, name: name || `Flow ${p.flows.length + 1}`, color: FLOW_COLORS[p.flows.length % FLOW_COLORS.length],
    batchesPerDay: Math.max(1, Math.min(200, Math.round(num(input.batches) ?? 4))),
    steps: items.map(i => ({ itemId: i.id, op: spokenName(i.name), minutes: i.props.cycleMin ?? 10 })),
  };
  const r = await applyStep([{ t: 'setFlows', flows: [...p.flows, flow] }], `Pilot: add flow ${flow.name}`, pointOf(items), 'Flow added.');
  useStore.getState().set({ showFlow: true, animateFlow: true });
  return r;
}

async function runNote(input: Record<string, unknown>): Promise<ExecResult> {
  const p = useStore.getState().project;
  const text = str(input.text);
  if (!text) return fail('Say the note.');
  const anchor = anchorOf(str(input.near), p);
  const at: Vec2 = anchor?.kind === 'item' ? { x: anchor.item.position.x, y: anchor.item.position.y } : anchor?.kind === 'zone' ? (() => { const b = bounds(anchor.zone.polygon); return { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 }; })() : anchor?.kind === 'point' ? anchor.at : { x: p.hall.width / 2, y: p.hall.depth / 2 };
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
    return { ok: true, line: `${name}.`, text: `Showing ${place.label}.` };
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

/** Execute one brain tool call. Never throws: failures come back as { ok: false, text }. */
export async function execute(tool: ToolCall): Promise<ExecResult> {
  const input = tool.input ?? {};
  try {
    switch (tool.name) {
      case 'command': return await runCommand(str(input.phrase));
      case 'place': return await runPlace(input);
      case 'move': return await runMove(input);
      case 'edit': return await runEdit(input);
      case 'remove': return await runRemove(input);
      case 'clear': return await runClear(input);
      case 'undo': return await runUndo(input);
      case 'app': return await runAppTool(input);
      case 'zone': return await runZone(input);
      case 'hall': return await runHall(input);
      case 'flow': return await runFlow(input);
      case 'note': return await runNote(input);
      case 'focus': return await runFocus(input);
      default: return fail('Unknown tool.', `No tool named ${tool.name}.`);
    }
  } catch (e) {
    return fail('That failed.', e instanceof Error ? e.message : String(e));
  }
}
