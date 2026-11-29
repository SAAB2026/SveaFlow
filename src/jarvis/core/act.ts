import type { AssetDef, Building, BuildingKind, Hall, Id, Item, Opening, Project, SiteElement, Vec2, Zone, ZoneKind } from '../../core/types';
import { applyOp, useStore, type Op } from '../../core/store';
import { rect, footprint, bounds, pointInPoly, polysOverlap } from '../../core/geometry';
import { buildingFootprint, resolvedBuildings, toSite } from '../../core/site';
import { quarterTurn } from '../../core/snap';
import { MAX_HALL, MIN_HALL } from '../../core/hallEdit';
import { KIND_COLOR } from '../../catalog/siteCatalog';
import { PARKING_DECKS, buildingFromTemplate } from '../../data/templates';
import { BAY, MAX_LEVELS, parkingLayout } from '../../core/levels';
import { resolveSiteTarget } from '../../ai/siteParse';
import { useJarvis, type PilotGesture, type PlanPoint } from '../contract';
import type { AppCommand } from '../../ai/commands';
import { knownAssets, type Intent } from '../../ai/parse';
import { findBuilding } from '../ontology';
import { arrangeItems, packFloor, type Anchor, type Arrange, type Side } from './arrange';
import { propose, type PlanProposal, type PlanResult } from '../../ai/planner';
import { runAppCommand } from '../../ai/runCommand';
import { useEnvStore } from '../../env/envStore';
import { corridorWidth, findConflicts, type Conflict } from '../../analysis/checks';
import { allStatuses, REASON_LABEL, type Reason } from '../../analysis/status';
import { layoutScore } from '../../analysis/score';
import { bottleneck } from '../../analysis/station';
import { outdoorVerdict, useWeather } from '../../env/weather';
import type { Act, AskTopic } from './classify';
import type { Ref } from './deixis';
import { remember } from './context';
import { spokenName, words } from './text';

// Runs reflex acts and brain tools against the live stores. Every edit goes through store.apply with a
// "Pilot: ..." label, after the pilot's hand has started moving towards the spot.

export interface Outcome {
  ok: boolean;
  /** Spoken line, at most five words. */
  line: string;
  /** Longer text for the panel when something failed. */
  detail?: string;
}

/** Delay between the gesture starting and the edit landing, so the hand leads. */
export const LEAD_MS = 150;

export const wait = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

const jarvis = () => useJarvis.getState();
const tagOf = (it: Pick<Item, 'label' | 'name'>) => it.label || it.name;
const centroid = (pts: { x: number; y: number }[]): PlanPoint => ({
  x: pts.reduce((s, p) => s + p.x, 0) / pts.length, y: pts.reduce((s, p) => s + p.y, 0) / pts.length,
});
const cap1 = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Set the pilot's gesture and target, wait for the hand to start, run the edit, then nod or shake. */
export async function gestured(gesture: PilotGesture, target: PlanPoint | null, run: () => Outcome): Promise<Outcome> {
  jarvis().set({ gesture, target });
  await wait(LEAD_MS);
  let out: Outcome;
  try { out = run(); } catch (e) { out = { ok: false, line: 'That failed.', detail: e instanceof Error ? e.message : String(e) }; }
  jarvis().set({ gesture: out.ok ? 'nod' : 'shake' });
  return out;
}

export function settle(out: Outcome): Outcome {
  jarvis().set({ gesture: out.ok ? 'nod' : 'shake' });
  return out;
}

// ---------------------------------------------------------------- app commands

function appLine(cmd: AppCommand, chip: string, fail?: boolean): string {
  if (fail) {
    if (cmd.kind === 'lens') return cmd.lens === 'flow' ? 'No flow for traffic.' : 'No exit for safety.';
    if (cmd.kind === 'undo') return 'Nothing to undo.';
    if (cmd.kind === 'redo') return 'Nothing to redo.';
    if (cmd.kind === 'version') return 'Save a version first.';
    return words(chip);
  }
  switch (cmd.kind) {
    case 'goto':
      if (cmd.place.kind === 'site') return 'Site.';
      if (cmd.place.kind === 'world') return 'Globe.';
      if (cmd.place.kind === 'item') return `${cmd.place.tag || spokenName(cmd.place.label)}.`;
      return words(spokenName(cmd.place.label), 4);
    case 'view': return cmd.view === 'plan' ? 'Plan view.' : cmd.view === 'walk' ? 'Walking.' : cmd.view === 'front' ? 'Front view.' : '3D view.';
    case 'lens': return cmd.lens === 'normal' ? 'Normal view.' : cmd.lens === 'flow' ? 'Traffic lens.' : cmd.lens === 'blueprint' ? 'Blueprint.' : `${cap1(cmd.lens)} lens.`;
    case 'sim':
      if (cmd.run === 'stop') return 'Day stopped.';
      return cmd.demand && cmd.demand > 1 ? `Day running, ${cmd.demand === 3 ? 'triple' : 'double'} demand.` : cmd.extraShift ? 'Day running, two shifts.' : 'Day running.';
    case 'env': return cmd.overlay === null ? 'Overlay off.' : words(chip.replace(/\s*·\s*/g, ', '), 6);
    case 'presets': return cmd.id ? 'Preset loaded.' : 'Presets.';
    case 'flows': return cmd.on ? 'Flows on.' : 'Flows off.';
    case 'route': return 'New route.';
    case 'export': return chip === 'Link copied' ? 'Link copied.' : words(`${chip} exported`, 4);
    case 'version': return cmd.act === 'save' ? words(chip, 4) : cmd.act === 'compare' ? 'Comparing.' : 'Versions.';
    case 'theme': return cmd.theme === 'dark' ? 'Dark mode.' : 'Light mode.';
    case 'xray': return useStore.getState().xray ? 'X-ray on.' : 'X-ray off.';
    case 'undo': return 'Undone.';
    case 'redo': return 'Redone.';
    case 'present': return 'Presenting.';
    case 'importDrawing': return 'Import open.';
    case 'newBuilding': return 'New building.';
  }
}

/** Where a navigation command lands, in the target building's plan metres. */
function gotoTarget(cmd: Extract<AppCommand, { kind: 'goto' }>, p: Project): { at: PlanPoint | null; ref?: Ref } {
  const pl = cmd.place;
  if (pl.kind !== 'item' && pl.kind !== 'room') return { at: null };
  const bid = pl.buildingId ?? p.activeBuildingId;
  const doc = bid === p.activeBuildingId ? p : resolvedBuildings(p).find(b => b.id === bid)?.doc;
  if (!doc) return { at: null };
  if (pl.kind === 'item') {
    const it = doc.items.find(i => i.id === pl.id);
    return it ? { at: { ...it.position }, ref: { kind: 'item', id: it.id, label: tagOf(it), at: { ...it.position } } } : { at: null };
  }
  const z = doc.zones.find(x => x.id === pl.id);
  return z ? { at: centroid(z.polygon), ref: { kind: 'zone', id: z.id, label: z.name, at: centroid(z.polygon) } } : { at: null };
}

export function runApp(cmd: AppCommand): Outcome {
  const p = useStore.getState().project;
  if (cmd.kind === 'goto') {
    const { at, ref } = gotoTarget(cmd, p);
    if (at) jarvis().set({ gesture: 'point', target: at });
    const ran = runAppCommand(cmd);
    if (ref) remember(ref);
    return { ok: !ran.fail, line: appLine(cmd, ran.chip, ran.fail) };
  }
  const ran = runAppCommand(cmd);
  return settle({ ok: !ran.fail, line: appLine(cmd, ran.chip, ran.fail), detail: ran.fail ? ran.chip : undefined });
}

// ---------------------------------------------------------------- layout edits

const POINT_ZONE = '__pilot_point';

/** Plan a layout intent; a floor point stands in as a tiny target zone so the planner keeps every clearance. */
export function plan(intent: Intent, project: Project, point?: PlanPoint): PlanResult {
  const opts = { climate: useEnvStore.getState().climate, selection: useStore.getState().selection };
  if (point && (intent.kind === 'place' || intent.kind === 'move') && !intent.target) {
    const zone: Zone = { id: POINT_ZONE, name: 'the spot', kind: 'work', polygon: rect(point.x - 0.1, point.y - 0.1, point.x + 0.1, point.y + 0.1), color: '#000000' };
    const tmp = { ...project, zones: [...project.zones, zone] };
    const target = { kind: 'zone' as const, id: POINT_ZONE, name: zone.name };
    return propose(intent.kind === 'place' ? { ...intent, target, within: false } : { ...intent, target }, tmp, opts);
  }
  return propose(intent, project, opts);
}

const firstFeasible = (res: PlanResult) => res.proposals.find(p => p.feasible && p.ops.length > 0);

function proposalPoint(pr: PlanProposal, p: Project): PlanPoint | null {
  const g = pr.ghostItems[0];
  if (g) return { ...g.position };
  for (const op of pr.ops) {
    if (op.t === 'updateItems' && op.patches[0]?.patch.position) return { ...op.patches[0].patch.position };
    if (op.t === 'removeItems') { const it = p.items.find(i => i.id === op.ids[0]); if (it) return { ...it.position }; }
  }
  const f = p.items.find(i => i.id === pr.focusIds[0]);
  return f ? { ...f.position } : null;
}

/** Apply a proposal the way the Ask bar does: ops in one history entry, then select what changed. */
export function applyProposal(pr: PlanProposal, label: string): void {
  const st = useStore.getState();
  st.apply(pr.ops, label);
  if (pr.scale === 'site') st.select(pr.buildingId ? [`b:${pr.buildingId}`] : []);
  else {
    const added = pr.ops.flatMap((o: Op) => (o.t === 'addItems' ? o.items.map(i => i.id) : []));
    st.select(added.length ? added : pr.focusIds.filter(id => useStore.getState().project.items.some(i => i.id === id)));
  }
  if (useStore.getState().ghost) st.set({ ghost: null });
  if (pr.openPanel === 'flow') st.set({ panel: 'flow', showFlow: true });
}

const shortAsset = (name: string) => cap1(spokenName(name).split(/\s+/).slice(0, 2).join(' ').toLowerCase().replace(/\bcnc\b/, 'CNC'));

function tagsOf(ids: Id[], p: Project): string {
  const t = ids.map(id => p.items.find(i => i.id === id)).filter((x): x is Item => !!x).map(tagOf);
  return t.length > 2 ? `${t.length} items` : t.join(' and ');
}

function layoutLabel(intent: Intent, p: Project): string {
  switch (intent.kind) {
    case 'place': return `Pilot: place ${spokenName(intent.assetName).toLowerCase()}`;
    case 'move': return `Pilot: move ${tagsOf([intent.itemId], p)}`;
    case 'rotate': return `Pilot: rotate ${tagsOf([intent.itemId], p)}`;
    case 'delete': return `Pilot: remove ${tagsOf(intent.itemIds, p)}`;
    case 'duplicate': return `Pilot: copy ${tagsOf(intent.itemIds, p)}`;
    case 'align': return 'Pilot: align';
    case 'tidy': return 'Pilot: tidy';
    case 'optimiseFlow': return 'Pilot: shorten flow';
    case 'sitePlace': return `Pilot: place ${intent.noun}`;
    case 'siteMove': return 'Pilot: move building';
    case 'siteRotate': return 'Pilot: turn building';
    case 'siteShorten': return 'Pilot: shorten route';
    default: return 'Pilot: edit';
  }
}

function doneLine(intent: Intent, p: Project): string {
  switch (intent.kind) {
    case 'place': return `${shortAsset(intent.assetName)} placed.`;
    case 'move': return `${tagsOf([intent.itemId], p)} moved.`;
    case 'rotate': return `${tagsOf([intent.itemId], p)} turned.`;
    case 'delete': return `${tagsOf(intent.itemIds, p)} removed.`;
    case 'duplicate': return `${tagsOf(intent.itemIds, p)} copied.`;
    case 'align': return 'Aligned.';
    case 'tidy': return 'Tidied.';
    case 'optimiseFlow': return 'Flow shortened.';
    case 'sitePlace': return `${cap1(intent.noun)} placed.`;
    case 'siteMove': return 'Building moved.';
    case 'siteRotate': return 'Building turned.';
    case 'siteShorten': return 'Route shortened.';
    default: return 'Done.';
  }
}

function failLine(intent: Intent, reason: string): string {
  if (/locked/i.test(reason)) return 'Item is locked.';
  if (/already/i.test(reason)) return words(reason, 4);
  switch (intent.kind) {
    case 'place': case 'sitePlace': return 'No room there.';
    case 'move': case 'siteMove': return 'No free spot.';
    case 'rotate': case 'siteRotate': return 'Cannot turn there.';
    default: return 'Not possible.';
  }
}

const m1 = (v: number) => `${(Math.round(v * 10) / 10).toFixed(1).replace(/\.0$/, '')} m`;

/** The narrowest corridor measured against its required width: "Main corridor 1.6 m, needs 1.9 m." */
function corridorWidthLine(p: Project, zoneId?: Id): { line: string; short: boolean } | null {
  let worst: { z: Zone; min: number; req: number } | null = null;
  for (const z of p.zones) {
    if (z.kind !== 'corridor' || (zoneId && z.id !== zoneId)) continue;
    const w = corridorWidth(p, z);
    const slack = w.min - w.required;
    if (!worst || slack < worst.min - worst.req) worst = { z, min: w.min, req: w.required };
  }
  if (!worst) return null;
  const name = spokenName(worst.z.name);
  const short = worst.min < worst.req - 1e-6;
  const need = worst.req > 0 ? `, ${short ? 'needs' : 'minimum'} ${m1(worst.req)}` : '';
  return { line: `${name} ${m1(worst.min)} clear${need}.`, short };
}

function corridorReport(res: PlanResult, p: Project, zoneId?: Id): Outcome {
  const reports = res.proposals.filter(pr => !pr.ops.length);
  const width = corridorWidthLine(p, zoneId) ?? corridorWidthLine(p);
  if (!reports.length) return width ? { ok: true, line: width.line } : { ok: false, line: 'No corridor here.' };
  const blockers = [...new Set(reports.flatMap(r => r.focusIds))];
  const facts = reports.map(r => `${r.title}: ${r.facts.join('. ')}`).join(' ');
  if (blockers.length) return { ok: true, line: `${words(`${tagsOf(blockers, p)} ${blockers.length === 1 ? 'blocks' : 'block'} the corridor`, 5).replace(/[.!]*$/, '.')}${width ? ` ${width.line}` : ''}`, detail: facts };
  const narrow = reports.some(r => !r.feasible || r.score === 0) || !!width?.short;
  return { ok: true, line: width ? `${width.line}${narrow ? ' Too narrow.' : ' Wide enough.'}` : narrow ? 'Corridor too narrow.' : 'Corridor clear.', detail: facts };
}

function gestureFor(intent: Intent): PilotGesture {
  return intent.kind === 'place' || intent.kind === 'duplicate' || intent.kind === 'move' || intent.kind === 'sitePlace' || intent.kind === 'siteMove' ? 'place' : 'point';
}

/** Plan, gesture, apply. Reports corridor checks and other read-only answers without editing. */
export async function runLayout(intent: Exclude<Intent, { kind: 'unknown' }>, point?: PlanPoint, prefer?: (pr: PlanProposal) => boolean): Promise<Outcome> {
  const base = useStore.getState().project;
  const res = plan(intent, base, point);
  if (intent.kind === 'checkCorridor') {
    const out = corridorReport(res, base, intent.zoneId);
    const first = base.items.find(i => i.id === res.proposals[0]?.focusIds[0]);
    if (first) jarvis().set({ gesture: 'point', target: { ...first.position } });
    return settle(out);
  }
  const feasible = res.proposals.filter(pr => pr.feasible && pr.ops.length > 0);
  const pr = (prefer && feasible.find(prefer)) ?? feasible[0];
  if (!pr) {
    const report = res.proposals[0];
    if (report && !report.ops.length) return settle({ ok: true, line: words(report.title, 5), detail: report.facts.join('. ') });
    const reason = res.infeasible?.reason ?? res.proposals[0]?.checks.find(c => c.status === 'fail')?.text ?? 'No valid option.';
    const suggestion = res.infeasible?.suggestions[0];
    return settle({ ok: false, line: failLine(intent, reason), detail: suggestion ? `${reason} Try: ${suggestion}.` : reason });
  }
  const label = layoutLabel(intent, base);
  const line = doneLine(intent, base);
  const at = proposalPoint(pr, base);
  return gestured(gestureFor(intent), at, () => {
    let chosen = pr;
    if (useStore.getState().project !== base) {
      // The layout changed while the hand moved: plan again against the current state.
      const again = firstFeasible(plan(intent, useStore.getState().project, point));
      if (!again) return { ok: false, line: failLine(intent, ''), detail: 'The layout changed.' };
      chosen = again;
    }
    applyProposal(chosen, label);
    const added = chosen.ops.flatMap(o => (o.t === 'addItems' ? o.items : []))[0];
    const p = useStore.getState().project;
    if (added) remember({ kind: 'item', id: added.id, label: tagOf(added), at: { ...added.position } });
    else {
      const id = intent.kind === 'move' || intent.kind === 'rotate' ? intent.itemId : undefined;
      const it = id ? p.items.find(i => i.id === id) : undefined;
      if (it) remember({ kind: 'item', id: it.id, label: tagOf(it), at: { ...it.position } });
    }
    return { ok: true, line };
  });
}

// ---------------------------------------------------------------- relative moves

const conflictKey = (c: Conflict) => `${c.kind}:${[...c.ids].sort().join(',')}`;

/** Shift an item by dx/dy metres when it lands clear: no new overlap, wall, keep-out or corridor conflict. */
export async function runNudge(itemId: Id, dx: number, dy: number): Promise<Outcome> {
  const p = useStore.getState().project;
  const it = p.items.find(i => i.id === itemId);
  if (!it) return settle({ ok: false, line: 'Item not found.' });
  if (it.locked) return settle({ ok: false, line: 'Item is locked.' });
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  const position = { x: r3(it.position.x + dx), y: r3(it.position.y + dy) };
  const ops: Op[] = [{ t: 'updateItems', patches: [{ id: it.id, patch: { position } }] }];
  const after = ops.reduce(applyOp, p);
  const before = new Set(findConflicts(p).filter(c => c.ids.includes(it.id) && c.severity === 'error').map(conflictKey));
  const added = findConflicts(after).filter(c => c.ids.includes(it.id) && c.severity === 'error' && !before.has(conflictKey(c)));
  const label = tagOf(it);
  if (added.length) {
    jarvis().set({ target: { ...position } });
    return settle({ ok: false, line: 'Blocked there.', detail: added[0].message });
  }
  return gestured('place', position, () => {
    useStore.getState().apply(ops, `Pilot: move ${label}`);
    useStore.getState().select([it.id]);
    remember({ kind: 'item', id: it.id, label, at: position });
    return { ok: true, line: `${label} moved.` };
  });
}

// ---------------------------------------------------------------- local answers

const firstClause = (s: string) => s.split(':')[0].trim();

/** Why an item is tight or blocked, as a word or two for the spoken line. */
const REASON_WORD: Record<Reason, string> = { overlap: 'overlap', outside: 'outside the walls', corridor: 'corridor', access: 'access', door: 'doorway' };

/** A local answer; `itemId` narrows a status question to one item ("is M4 blocked"). */
export async function answer(topic: AskTopic, itemId?: Id): Promise<Outcome> {
  const p = useStore.getState().project;
  switch (topic) {
    case 'score': {
      const s = layoutScore(p);
      const worst = [...s.parts].sort((a, b) => a.points / a.max - b.points / b.max)[0];
      const weak = worst && worst.points < worst.max - 0.05 ? ` Weakest: ${worst.label.toLowerCase()}.` : '';
      return settle({ ok: true, line: `Score ${s.score}.${weak}`, detail: s.parts.map(x => `${x.label} ${x.points}/${x.max} (${x.value})`).join(', ') });
    }
    case 'bottleneck': {
      const bn = bottleneck(p);
      if (!bn) return settle({ ok: true, line: 'No flows, no bottleneck.' });
      const it = p.items.find(i => i.id === bn.itemId);
      if (it) jarvis().set({ gesture: 'point', target: { ...it.position } });
      if (it) remember({ kind: 'item', id: it.id, label: tagOf(it), at: { ...it.position } });
      // In words, like the score card: room under 85% of the shift, tight up to 100%, a bottleneck beyond.
      const who = it ? tagOf(it) : 'The busiest station';
      const pct = Math.round(bn.utilisation * 100);
      const line = bn.utilisation < 0.85 ? `No bottleneck. ${who} is the busiest and has room.` : bn.utilisation <= 1 ? `${who} is tight.` : `${who} is the bottleneck.`;
      return { ok: true, line, detail: `${who} at ${pct}% of its shift.` };
    }
    case 'weather': {
      let w = useWeather.getState().weather;
      const loc = p.site.location;
      if (!w && loc) { await useWeather.getState().load(loc.lat, loc.lon); w = useWeather.getState().weather; }
      if (!w) return settle({ ok: false, line: 'No weather data.' });
      const v = outdoorVerdict(w.now);
      const why = v.reasons[0] ? ` ${firstClause(v.reasons[0])}.` : '';
      return settle({ ok: true, line: v.status === 'ready' ? 'Outdoor ready.' : `Outdoor ${v.status}.${why}`, detail: v.reasons.join('. ') });
    }
    case 'status': {
      const st = allStatuses(p);
      const asked = itemId ? p.items.find(i => i.id === itemId) : undefined;
      if (asked) {
        const s = st.get(asked.id);
        jarvis().set({ gesture: 'point', target: { ...asked.position } });
        remember({ kind: 'item', id: asked.id, label: tagOf(asked), at: { ...asked.position } });
        if (!s || s.status === 'ok') return { ok: true, line: `${tagOf(asked)} ready.` };
        const why = s.reasons[0] ? `, ${REASON_WORD[s.reasons[0]]}` : '';
        return { ok: true, line: `${tagOf(asked)} ${s.status}${why}.`, detail: s.reasons.map(r => REASON_LABEL[r]).join(', ') };
      }
      let blocked = 0, tight = 0;
      let first: Item | undefined;
      for (const it of p.items) {
        const s = st.get(it.id)?.status;
        if (s === 'blocked') { blocked++; first ??= it; } else if (s === 'tight') tight++;
      }
      if (!blocked && !tight) return settle({ ok: true, line: 'All items ready.' });
      if (first) jarvis().set({ gesture: 'point', target: { ...first.position } });
      return settle({ ok: true, line: `${blocked} blocked, ${tight} tight.` });
    }
  }
}

// ---------------------------------------------------------------- dispatcher

const COUNT_WORD = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];
const plural = (s: string) => (/(s|x|z|ch|sh)$/i.test(s) ? `${s}es` : `${s}s`);
const lowerFirst = (s: string) => (/^[A-Z]{2}/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1));

/** Place a set of new items as one undo step, the pilot's hand dropping each in turn. */
export async function dropItems(items: Item[], label: string): Promise<void> {
  const per = Math.max(25, Math.min(80, 480 / items.length));
  try {
    for (let k = 0; k < items.length; k++) {
      jarvis().set({ gesture: 'place', target: { ...items[k].position } });
      await wait(k === 0 ? LEAD_MS : per);
      useStore.getState().preview({ t: 'addItems', items: [items[k]] });
    }
  } finally {
    // One history entry from the state before the first item.
    const s = useStore.getState();
    const missing = items.filter(i => !s.project.items.some(x => x.id === i.id));
    const ops: Op[] = missing.length ? [{ t: 'addItems', items: missing }] : [];
    if (s.gestureBase || ops.length) s.apply(ops, label);
  }
  useStore.getState().select(items.map(i => i.id));
  const last = items[items.length - 1];
  remember({ kind: 'item', id: last.id, label: tagOf(last), at: { ...last.position } });
}

/** "Four workbenches along the north wall": lay out n copies, apply them as one step. */
export async function runPlaceMany(intent: Extract<Intent, { kind: 'place' }>, n: number, point?: PlanPoint, arrange?: Arrange, side?: Side): Promise<Outcome> {
  const p = useStore.getState().project;
  const asset = knownAssets(p).find(a => a.id === intent.assetId);
  if (!asset) return settle({ ok: false, line: 'Not in the catalogue.' });
  const t = intent.target;
  const item = t?.kind === 'item' ? p.items.find(i => i.id === t.id) : undefined;
  const zone = t?.kind === 'zone' ? p.zones.find(z => z.id === t.id) : undefined;
  const anchor: Anchor | undefined = item ? { kind: 'item', item } : zone ? { kind: 'zone', zone } : point ? { kind: 'point', at: point } : undefined;
  const spec = { asset, count: n, arrange, anchor, side, within: !!intent.within };
  let res = arrangeItems(p, spec);
  let moved = '';
  if (!res.items.length) {
    // A dense hall: the nearest legal alternative, and the line says where they went.
    const alt = placeElsewhere(p, spec);
    // One item: the planner's own search (the Ask bar's) before refusing, so the pilot never refuses what it would place.
    if (!alt && n === 1) return runLayout(intent, point);
    if (!alt) return settle({ ok: false, line: 'No room there.', detail: res.short });
    res = alt.res;
    moved = alt.where;
  }
  const name = lowerFirst(shortAsset(intent.assetName));
  const k = res.items.length;
  await dropItems(res.items, `Pilot: place ${k > 1 ? `${k} ${plural(name)}` : name}`);
  jarvis().set({ gesture: 'nod' });
  const what = k === 1 ? shortAsset(intent.assetName) : `${COUNT_WORD[k] ?? k} ${plural(name)}`;
  if (moved) return { ok: true, line: `${fullLine(spec)} ${what} placed ${moved === 'near' ? 'nearby' : `in ${moved}`}${k < n ? `, ${k} of ${n}` : ''}.`, detail: res.how };
  const relaxed = relaxedLine(res, k, n, n > 1, what, fullLine(spec));
  if (relaxed) return { ok: true, line: relaxed, detail: res.short ?? res.how };
  return { ok: true, line: k === 1 ? `${shortAsset(intent.assetName)} placed.` : `${COUNT_WORD[k] ?? k} ${plural(name)} placed.` };
}

type Spec = Parameters<typeof arrangeItems>[1];

/**
 * Where the asked spot has no room: the same anchor with a free arrangement, then the work and storage
 * zones nearest the anchor, then anywhere in the hall. Fewer items are fine; `where` names the place.
 */
export function placeElsewhere(p: Project, spec: Spec): { res: ReturnType<typeof arrangeItems>; where: string } | null {
  const loose = { ...spec, arrange: undefined, side: undefined, within: false };
  if (spec.anchor && spec.arrange !== undefined && spec.arrange !== 'auto') {
    const r = arrangeItems(p, loose);
    if (r.items.length) return { res: r, where: 'near' };
  }
  const from = spec.anchor?.kind === 'item' ? spec.anchor.item.position
    : spec.anchor?.kind === 'point' ? spec.anchor.at
    : spec.anchor?.kind === 'zone' ? centreOfPoly(spec.anchor.zone.polygon) : { x: p.hall.width / 2, y: p.hall.depth / 2 };
  const own = spec.anchor?.kind === 'zone' ? spec.anchor.zone.id : undefined;
  const zones = p.zones
    .filter(z => (z.kind === 'work' || z.kind === 'storage' || z.kind === 'room') && z.id !== own)
    .map(z => ({ z, d: Math.hypot(centreOfPoly(z.polygon).x - from.x, centreOfPoly(z.polygon).y - from.y) }))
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

function centreOfPoly(poly: Vec2[]): Vec2 {
  const b = bounds(poly);
  return { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 };
}


/** Where a placement ran out of room, in words: "North wall full.", "Storage full.", "No more room by M4." */
export function fullLine(spec: Pick<Spec, 'arrange' | 'side' | 'anchor'>): string {
  const side = spec.side && spec.side !== 'centre' ? spec.side : undefined;
  if (spec.anchor?.kind === 'zone') return `${spokenName(spec.anchor.zone.name)} full.`;
  if (spec.anchor?.kind === 'item') return `No more room by ${tagOf(spec.anchor.item)}.`;
  if (spec.anchor) return 'No more room there.';
  const wall = side === 'north' || side === 'south' || side === 'east' || side === 'west';
  if (spec.arrange === 'wall' || (wall && spec.arrange !== 'fill')) return wall ? `${cap1(side)} wall full.` : 'Wall full.';
  return side ? `${cap1(side)} side full.` : 'Hall full.';
}

/**
 * The spot finder relaxes in crowded halls (wider radius, another zone, fewer copies) and says so in `how`:
 * "Placed 3 of 6. North wall full." or "Three mills placed in Machining." Undefined when nothing was relaxed.
 */
export function relaxedLine(res: { how: string }, n: number, asked: number, counted: boolean, what: string, full = 'Hall full.'): string | undefined {
  const z = /nearest room in ([^,.;]+(?:·[^,.;]+)?)/i.exec(res.how)?.[1];
  const zone = z ? spokenName(z.trim()) : '';
  if (n < asked && counted) return `Placed ${n} of ${asked}. ${zone ? `In ${zone}.` : full}`;
  return zone ? `${what} placed in ${zone}.` : undefined;
}

/** "Undo the last three": step back (or forward) through history. */
export function runHistory(steps: number, redo: boolean): Outcome {
  const st = useStore.getState();
  const have = redo ? st.future.length : st.past.length;
  if (!have) return settle({ ok: false, line: redo ? 'Nothing to redo.' : 'Nothing to undo.' });
  const n = Math.min(steps, have);
  for (let k = 0; k < n; k++) (redo ? useStore.getState().redo : useStore.getState().undo)();
  const word = (COUNT_WORD[n] ?? String(n)).toLowerCase();
  return settle({ ok: true, line: n === 1 ? (redo ? 'Redone.' : 'Undone.') : `${redo ? 'Redid' : 'Undid'} ${word} changes.` });
}

export async function runAct(a: Act): Promise<Outcome> {
  switch (a.kind) {
    case 'app': return runApp(a.cmd);
    // Every placement, one or many, goes through the arranger: ontology spots, checked and scored.
    case 'layout': return a.intent.kind === 'place' ? runPlaceMany(a.intent, a.count ?? 1, a.point, a.arrange, a.side) : runLayout(a.intent, a.point);
    case 'history': return runHistory(a.steps, a.redo);
    case 'nudge': return runNudge(a.itemId, a.dx, a.dy);
    case 'ask': return answer(a.topic, a.itemId);
  }
}

/** Footprint centre of an item by id in the active building, for gestures. */
export function itemPoint(id: Id): PlanPoint | null {
  const it = useStore.getState().project.items.find(i => i.id === id);
  return it ? centroid(footprint(it)) : null;
}

// ---------------------------------------------------------------- buildings on the site

type Dir = 'north' | 'south' | 'east' | 'west';
interface Box { x0: number; y0: number; x1: number; y1: number }

const KIND_NAME: Record<BuildingKind, string> = {
  workshop: 'Workshop', assembly: 'Assembly hall', warehouse: 'Warehouse', office: 'Office', paint: 'Paint shop', utility: 'Hall',
  hangar: 'Hangar', composite: 'Composite shop', parking: 'Parking garage',
};
/** An empty hall per kind: width, depth, height and gate width in metres. */
const KIND_HALL: Record<BuildingKind, { w: number; d: number; h: number; gate: number }> = {
  workshop: { w: 30, d: 20, h: 8, gate: 4 }, assembly: { w: 60, d: 30, h: 14, gate: 8 }, warehouse: { w: 36, d: 24, h: 10, gate: 4 },
  office: { w: 20, d: 12, h: 4, gate: 1.2 }, paint: { w: 30, d: 18, h: 9, gate: 4 }, utility: { w: 30, d: 20, h: 8, gate: 4 },
  hangar: { w: 40, d: 32, h: 12, gate: 28 }, composite: { w: 40, d: 24, h: 10, gate: 6 }, parking: { w: 60, d: 32, h: 3, gate: 6 },
};
/** Ready-made layouts for the kinds that have one. */
const KIND_TEMPLATE: Partial<Record<BuildingKind, string>> = { workshop: 'machining', assembly: 'assembly', warehouse: 'warehouse', paint: 'paint', office: 'office', parking: 'parking' };
/** Most decks a garage sized for a load grows to before the site grows instead. */
export const MAX_DECKS = 8;
/** Metres between parking decks. */
const PARK_DECK = 3;
const SPACING = 4;   // clear distance between buildings, m
const EDGE = 1;      // keep off the site boundary, m
const MARGIN = 1;    // keep off roads, runways and paving, m
const BAND: Partial<Record<SiteElement['kind'], number>> = { road: 6, walkway: 2, runway: 45, taxiway: 18 };
const MODULE = BAY.d * 2 + 6; // two bay rows and the aisle between them

const r1 = (v: number) => (Math.round(v * 10) / 10).toFixed(1).replace(/\.0$/, '');
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const boxGap = (a: Box, b: Box) => Math.hypot(Math.max(0, b.x0 - a.x1, a.x0 - b.x1), Math.max(0, b.y0 - a.y1, a.y0 - b.y1));
const grow = (b: Box, d: number): Box => ({ x0: b.x0 - d, y0: b.y0 - d, x1: b.x1 + d, y1: b.y1 + d });
const ptBox = (q: Vec2, b: Box) => Math.hypot(Math.max(0, b.x0 - q.x, q.x - b.x1), Math.max(0, b.y0 - q.y, q.y - b.y1));
const overlaps = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

function segPt(q: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x, dy = b.y - a.y, l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / l)) : 0;
  return Math.hypot(q.x - a.x - t * dx, q.y - a.y - t * dy);
}
/** Liang-Barsky: whether segment a-c passes through box b. */
function segHits(a: Vec2, c: Vec2, b: Box): boolean {
  const dx = c.x - a.x, dy = c.y - a.y;
  let t0 = 0, t1 = 1;
  for (const [p, q] of [[-dx, a.x - b.x0], [dx, b.x1 - a.x], [-dy, a.y - b.y0], [dy, b.y1 - a.y]] as [number, number][]) {
    if (Math.abs(p) < 1e-12) { if (q < 0) return false; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return false; t0 = Math.max(t0, t); } else { if (t < t0) return false; t1 = Math.min(t1, t); }
  }
  return true;
}
/** Distance from a polyline to a box, 0 when it passes through it. */
function pathBox(path: Vec2[], b: Box): number {
  let m = Infinity;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], c = path[i];
    if (segHits(a, c, b)) return 0;
    for (const q of rect(b.x0, b.y0, b.x1, b.y1)) m = Math.min(m, segPt(q, a, c));
    m = Math.min(m, ptBox(a, b), ptBox(c, b));
  }
  return m;
}

const opening = (id: string, kind: Opening['kind'], name: string, a: Vec2, b: Vec2, height: number): Opening => ({ id, kind, name, a, b, height });

/** Four outer walls and the given openings; decks when more than one. */
function shell(w: number, d: number, height: number, openings: Opening[], decks: number, deckH: number): Hall {
  const wall = (id: string, a: Vec2, b: Vec2) => ({ id, a, b, thickness: 0.25, height });
  const hall: Hall = {
    width: w, depth: d, height, openings,
    walls: [wall('w_n', { x: 0, y: 0 }, { x: w, y: 0 }), wall('w_e', { x: w, y: 0 }, { x: w, y: d }), wall('w_s', { x: w, y: d }, { x: 0, y: d }), wall('w_w', { x: 0, y: d }, { x: 0, y: 0 })],
  };
  return decks > 1 ? { ...hall, levels: decks, levelHeight: deckH } : hall;
}

/** An empty hall with one gate in the middle of its south wall. */
function plainHall(w: number, d: number, height: number, gate: number, decks: number, deckH: number): Hall {
  const gw = Math.max(1, Math.min(w - 2, gate));
  const kind: Opening['kind'] = gw >= 2 ? 'gate' : 'door';
  const oh = Math.max(2.1, Math.min((decks > 1 ? deckH : height) - 0.3, gw >= 20 ? 10 : gw >= 2 ? 4.5 : 2.1));
  return shell(w, d, height, [opening('o_gate', kind, `${kind === 'gate' ? 'Gate' : 'Door'} ${r1(gw)} m`, { x: r3((w - gw) / 2), y: d }, { x: r3((w + gw) / 2), y: d }, oh)], decks, deckH);
}

/** A garage laid out like the ready-made one: bays off two-way aisles, a ramp and stairs, the same on every deck. */
function parkingDoc(w: number, d: number, decks: number): { hall: Hall; zones: Zone[] } {
  const base = shell(w, d, decks * PARK_DECK, [], decks, PARK_DECK);
  const lay = parkingLayout(base);
  const through = lay.aisles.filter(a => a.x0 <= 0 && a.x1 >= w);
  const first = through[0], last = through[through.length - 1];
  const openings = first && last
    ? [opening('o_in', 'gate', 'Vehicle entrance', { x: 0, y: first.y0 }, { x: 0, y: first.y1 }, 2.2), opening('o_out', 'gate', 'Vehicle exit', { x: w, y: last.y0 }, { x: w, y: last.y1 }, 2.2)]
    : plainHall(w, d, decks * PARK_DECK, 6, decks, PARK_DECK).openings;
  const zones = [...lay.aisles.map((a, i) => zoneBox(`z_aisle${i + 1}`, 'Driving aisle', 'corridor', a, { minClearWidth: 5.5, hard: true })), ...coreZones(base)];
  return { hall: { ...base, openings }, zones };
}

const zoneBox = (id: string, name: string, kind: ZoneKind, r: { x0: number; y0: number; x1: number; y1: number }, extra: Partial<Zone> = {}): Zone =>
  ({ id, name, kind, polygon: rect(r.x0, r.y0, r.x1, r.y1), color: kind === 'corridor' ? '#fef08a' : '#fecaca', ...extra });

/** The ramp and stair core every garage has through its decks, kept clear. */
function coreZones(hall: Hall): Zone[] {
  const lay = parkingLayout(hall);
  return [...(lay.ramp ? [zoneBox('z_ramp', 'Ramp', 'keepout', lay.ramp)] : []), ...(lay.stairs ? [zoneBox('z_stairs', 'Stairs', 'keepout', lay.stairs)] : [])];
}

/** Cars and vans that fit a bay park in a laid-out garage's bays; anything bigger needs open decks. */
export const fitsBay = (a: AssetDef) => a.size.w <= BAY.w + 1e-6 && a.size.d <= BAY.d + 1e-6;

/** The bays of a parking building as spots for packFloor, when the asset fits them. */
export function baySpots(b: Pick<Building, 'kind' | 'doc'>, asset: AssetDef): { x: number; y: number; rot: number }[] | undefined {
  if (b.kind !== 'parking' || !fitsBay(asset) || !b.doc.zones.some(z => z.kind === 'corridor')) return undefined;
  const bays = parkingLayout(b.doc.hall).bays;
  return bays.length ? bays.map(q => ({ x: q.position.x, y: q.position.y, rot: q.rotation })) : undefined;
}

export interface BuildingSpec {
  kind: BuildingKind;
  name?: string;
  w?: number;
  d?: number;
  levels?: number;
  /** The kind's ready-made layout and contents instead of an empty building. */
  furnished?: boolean;
  /** Size it to hold this many of an asset. */
  fit?: { asset: AssetDef; count: number };
}

export interface Made {
  building: Building;
  /** Copies of the fit asset each deck holds. */
  holds?: number[];
}

/** A name not yet used on the site. */
export function freeName(p: Project, base: string): string {
  const taken = new Set(p.buildings.map(b => b.name.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  let n = 2;
  while (taken.has(`${base} ${n}`.toLowerCase())) n++;
  return `${base} ${n}`;
}

/**
 * A new building, not yet on the site (origin 0,0). A garage gets bays, aisles and a ramp unless what it must hold
 * is bigger than a bay; other kinds get an empty hall. `fit` sizes it to hold that load over its decks.
 */
export function makeBuilding(p: Project, s: BuildingSpec): Made {
  const base = KIND_HALL[s.kind];
  const name = freeName(p, s.name?.trim() || KIND_NAME[s.kind]);
  const id = `b_${s.kind}_${Math.random().toString(36).slice(2, 8)}`;
  const color = KIND_COLOR[s.kind] ?? '#64748b';
  const tpl = KIND_TEMPLATE[s.kind];
  const decks = Math.max(1, Math.min(MAX_LEVELS, Math.round(s.levels ?? (s.kind === 'parking' ? PARKING_DECKS : 1))));
  if (s.furnished && tpl && !s.w && !s.d && !s.fit) {
    const t = buildingFromTemplate(tpl, { x: 0, y: 0 }, s.kind === 'parking' ? { levels: decks } : {});
    return { building: { ...t, id, name, kind: s.kind, color } };
  }
  const metres = (v: number) => Math.max(MIN_HALL, Math.min(MAX_HALL, Math.round(v * 2) / 2));
  const per = s.fit ? Math.ceil(s.fit.count / decks) : 0;
  let doc: { hall: Hall; zones: Zone[] };
  if (s.kind === 'parking' && (!s.fit || fitsBay(s.fit.asset))) {
    const size = s.w === undefined && s.d === undefined && s.fit ? garageSize(per, decks) : undefined;
    const w = metres(size?.w ?? s.w ?? (s.d !== undefined ? s.d * (base.w / base.d) : base.w));
    const d = metres(size?.d ?? s.d ?? w * (base.d / base.w));
    doc = parkingDoc(w, d, decks);
  } else {
    const tall = s.fit?.asset.size.h ?? 0;
    const deckH = r3(Math.max(s.kind === 'parking' ? PARK_DECK : 3, tall + 0.6));
    const height = r3(decks > 1 || s.kind === 'parking' ? decks * deckH : Math.max(base.h, tall + 2));
    const gate = Math.max(base.gate, s.fit ? s.fit.asset.size.w + 2 : 0);
    // Open decks for what is bigger than a bay; a garage still keeps its ramp and stairs clear.
    const docOf = (w: number, d: number) => { const hall = plainHall(w, d, height, gate, decks, deckH); return { hall, zones: s.kind === 'parking' ? coreZones(hall) : [] }; };
    const size = s.w === undefined && s.d === undefined && s.fit ? openSize(p, s.fit.asset, per, docOf) : undefined;
    const w = metres(size?.w ?? s.w ?? (s.d !== undefined ? s.d * (base.w / base.d) : base.w));
    const d = metres(size?.d ?? s.d ?? w * (base.d / base.w));
    doc = docOf(w, d);
  }
  const building: Building = { id, name, kind: s.kind, origin: { x: 0, y: 0 }, rotation: 0, color, doc: { ...doc, items: [], flows: [] } };
  if (!s.fit) return { building };
  const r = packFloor({ ...doc, items: [], library: p.library }, { asset: s.fit.asset, count: Infinity, spots: baySpots(building, s.fit.asset) });
  return { building, holds: r.decks.map(x => x.room) };
}

/** The smallest hall of about 3:2 whose ground deck holds `per` copies on open floor. */
function openSize(p: Project, asset: AssetDef, per: number, docOf: (w: number, d: number) => { hall: Hall; zones: Zone[] }): { w: number; d: number } {
  const ext = Math.max(asset.size.w, asset.size.d);
  for (let d = Math.ceil(ext + 4); d <= MAX_HALL / 1.5; d += Math.max(1, Math.round(d * 0.03))) {
    const w = Math.round(d * 1.5);
    const room = packFloor({ ...docOf(w, d), items: [], library: p.library }, { asset, count: per, decks: [0] }).decks[0]?.room ?? 0;
    if (room >= per) return { w, d };
  }
  return { w: MAX_HALL, d: MAX_HALL / 1.5 };
}

/** The smallest garage, whole bay modules deep and at most about twice as wide, with `per` bays a deck. */
function garageSize(per: number, decks: number): { w: number; d: number } {
  for (let m = 1; m * MODULE <= MAX_HALL; m++) {
    const d = m * MODULE;
    for (let w = 30; w <= Math.min(MAX_HALL, Math.max(60, d * 2.5)); w += BAY.w * 2) {
      if (parkingLayout({ width: w, depth: d, height: decks * PARK_DECK, levels: decks, levelHeight: PARK_DECK }).bays.length >= per) return { w, d };
    }
  }
  return { w: MAX_HALL, d: Math.floor(MAX_HALL / MODULE) * MODULE };
}

/** Something on the site a building is placed against. */
export interface SiteTarget { name: string; box: Box; gap: (b: Box) => number }

/** A building, a named element, an element kind ("the runway") or the road, as geometry. */
export function siteTarget(p: Project, phrase: string, exclude?: Id): SiteTarget | undefined {
  const own = findBuilding(p, phrase);
  const t = own && own.id !== exclude ? { kind: 'building' as const, id: own.id, name: own.name } : resolveSiteTarget(phrase, p, exclude);
  if (!t) return undefined;
  if (t.kind === 'building') {
    const b = resolvedBuildings(p).find(x => x.id === t.id);
    if (!b) return undefined;
    const bb = bounds(buildingFootprint(b));
    return { name: b.name, box: bb, gap: c => boxGap(c, bb) };
  }
  if (t.kind === 'road') {
    const roads = p.site.elements.filter(e => e.kind === 'road' && e.path && e.path.length > 1);
    if (!roads.length) return undefined;
    return { name: 'the road', box: bounds(roads.flatMap(e => e.path!)), gap: c => Math.min(...roads.map(e => Math.max(0, pathBox(e.path!, c) - (e.width ?? 6) / 2))) };
  }
  const e = p.site.elements.find(x => x.id === t.id);
  if (!e) return undefined;
  const name = e.name ?? t.name;
  if (e.path && e.path.length > 1) {
    const half = (e.width ?? BAND[e.kind] ?? 2) / 2, path = e.path;
    return { name, box: grow(bounds(path), half), gap: c => Math.max(0, pathBox(path, c) - half) };
  }
  if (e.polygon?.length) { const bb = bounds(e.polygon); return { name, box: bb, gap: c => boxGap(c, bb) }; }
  if (e.position) {
    const bb = grow({ x0: e.position.x, y0: e.position.y, x1: e.position.x, y1: e.position.y }, Math.max(e.size?.w ?? 2, e.size?.d ?? 2) / 2);
    return { name, box: bb, gap: c => boxGap(c, bb) };
  }
  return undefined;
}

interface Hard { name: string; bb: Box; hit: (b: Box) => boolean }

/** What a building may not stand on: other buildings (keeping a clear gap), roads, runways, paving, fences and fixtures. */
function siteHards(p: Project, exclude?: Id): Hard[] {
  const out: Hard[] = [];
  for (const e of p.site.elements) {
    const name = e.name ?? e.kind;
    if (e.path && e.path.length > 1 && (e.kind in BAND || e.kind === 'fence')) {
      const reach = e.kind === 'fence' ? 0.3 : (e.width ?? BAND[e.kind] ?? 2) / 2 + MARGIN, path = e.path;
      out.push({ name, bb: grow(bounds(path), reach), hit: b => pathBox(path, b) < reach });
    } else if (e.polygon?.length && (e.kind === 'parking' || e.kind === 'yard' || e.kind === 'apron')) {
      const poly = e.polygon;
      out.push({ name, bb: bounds(poly), hit: b => polysOverlap(rect(b.x0, b.y0, b.x1, b.y1), poly) });
    } else if (e.position && e.kind !== 'tree') {
      const bb = grow({ x0: e.position.x, y0: e.position.y, x1: e.position.x, y1: e.position.y }, Math.max(e.size?.w ?? 3, e.size?.d ?? 3) / 2 + MARGIN);
      out.push({ name, bb, hit: () => true });
    }
  }
  for (const b of resolvedBuildings(p)) {
    if (b.id === exclude) continue;
    const bb = bounds(buildingFootprint(b));
    out.push({ name: b.name, bb: grow(bb, SPACING), hit: c => boxGap(c, bb) < SPACING - 1e-6 });
  }
  return out;
}

/** The first thing a building box would stand on (or the site edge), null when clear. */
export function siteBlocker(p: Project, box: Box, exclude?: Id): string | null {
  if (box.x0 < -1e-6 || box.y0 < -1e-6 || box.x1 > p.site.width + 1e-6 || box.y1 > p.site.depth + 1e-6) return 'the site edge';
  return siteHards(p, exclude).find(h => overlaps(box, h.bb) && h.hit(box))?.name ?? null;
}

/** Site box of a w x d building at a quarter turn, relative to its origin. */
function turnBox(w: number, d: number, rot: number): Box {
  return bounds(rect(0, 0, w, d).map(v => toSite({ origin: { x: 0, y: 0 }, rotation: rot }, v)));
}

export interface SiteSpot {
  origin: Vec2;
  rotation: number;
  box: Box;
  /** The site had no room: its new size, with the building beyond the old edge. */
  grown?: { width: number; depth: number };
}

/**
 * Where a w x d building goes: against `target` (on side `dir` of it), on side `dir` of the site, near `at`, or close
 * to the other buildings, clear of everything siteHards lists. With no room anywhere the site grows east (or south).
 */
export function siteSpot(p: Project, w: number, d: number, o: { target?: SiteTarget; dir?: Dir; at?: Vec2; exclude?: Id; rotation?: number } = {}): SiteSpot {
  const W = p.site.width, D = p.site.depth;
  const hards = siteHards(p, o.exclude);
  const others = resolvedBuildings(p).filter(b => b.id !== o.exclude);
  const hub = others.length ? centreOfPoly(others.flatMap(b => buildingFootprint(b))) : { x: W / 2, y: D / 2 };
  const step = Math.max(1, Math.round(Math.max(W, D) / 140));
  const rots = o.rotation !== undefined ? [quarterTurn(o.rotation)] : [0, 90];
  const t = o.target?.box;
  const tc = t ? { x: (t.x0 + t.x1) / 2, y: (t.y0 + t.y1) / 2 } : undefined;
  const sideOk = (b: Box) => !t || !o.dir || (o.dir === 'east' ? b.x0 >= t.x1 - 1 : o.dir === 'west' ? b.x1 <= t.x0 + 1 : o.dir === 'south' ? b.y0 >= t.y1 - 1 : b.y1 <= t.y0 + 1);
  const costOf = (b: Box): number => {
    const c = { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 };
    if (o.target && tc) return o.target.gap(b) + (o.dir ? 0.2 * (o.dir === 'east' || o.dir === 'west' ? Math.abs(c.y - tc.y) : Math.abs(c.x - tc.x)) : 0.02 * Math.hypot(c.x - tc.x, c.y - tc.y));
    if (o.at) return Math.hypot(c.x - o.at.x, c.y - o.at.y);
    if (o.dir) return (o.dir === 'east' ? W - b.x1 : o.dir === 'west' ? b.x0 : o.dir === 'south' ? D - b.y1 : b.y0) + 0.1 * Math.hypot(c.x - hub.x, c.y - hub.y);
    return Math.hypot(c.x - hub.x, c.y - hub.y);
  };
  let best: { box: Box; rot: number; cost: number } | null = null;
  for (const rot of rots) {
    const off = turnBox(w, d, rot);
    const bw = off.x1 - off.x0, bh = off.y1 - off.y0;
    for (let x = EDGE; x + bw <= W - EDGE + 1e-9; x += step) {
      for (let y = EDGE; y + bh <= D - EDGE + 1e-9; y += step) {
        const box = { x0: x, y0: y, x1: x + bw, y1: y + bh };
        if (!sideOk(box)) continue;
        const cost = costOf(box);
        if (best && cost >= best.cost) continue;
        if (hards.some(h => overlaps(box, h.bb) && h.hit(box))) continue;
        best = { box, rot, cost };
      }
    }
  }
  const at = (box: Box, rot: number) => { const off = turnBox(w, d, rot); return { x: r3(box.x0 - off.x0), y: r3(box.y0 - off.y0) }; };
  if (best) return { origin: at(best.box, best.rot), rotation: best.rot, box: best.box };
  // No room: beyond the east edge (the south one when asked for north or south), level with the target or the middle.
  const south = o.dir === 'south' || o.dir === 'north';
  const rot = rots[0];
  const off = turnBox(w, d, rot);
  const bw = off.x1 - off.x0, bh = off.y1 - off.y0;
  const near = tc ?? o.at ?? { x: W / 2, y: D / 2 };
  const x0 = Math.max(EDGE, south ? Math.min(W - EDGE - bw, near.x - bw / 2) : W + SPACING);
  const y0 = Math.max(EDGE, south ? D + SPACING : Math.min(D - EDGE - bh, near.y - bh / 2));
  const box = { x0: r3(x0), y0: r3(y0), x1: r3(x0 + bw), y1: r3(y0 + bh) };
  return { origin: at(box, rot), rotation: rot, box, grown: { width: Math.ceil(Math.max(W, box.x1 + SPACING)), depth: Math.ceil(Math.max(D, box.y1 + SPACING)) } };
}

/** Site ops for a building standing at `spot`: the grown compound, and the trees under it cleared. */
export function siteOpsFor(p: Project, spot: SiteSpot): Op[] {
  const elements = p.site.elements.filter(e => !(e.kind === 'tree' && e.position && ptBox(e.position, spot.box) < 1));
  if (!spot.grown && elements.length === p.site.elements.length) return [];
  return [{ t: 'setSite', site: { ...p.site, elements, ...(spot.grown ? { width: spot.grown.width, depth: spot.grown.depth } : {}) } }];
}

/** Ops run inside another building, wrapped so the open building stays open unless `stay` is false. */
export function inBuilding(p: Project, id: Id, ops: Op[], stay = true): Op[] {
  if (id === p.activeBuildingId || !ops.length) return ops;
  return stay ? [{ t: 'enterBuilding', id }, ...ops, { t: 'enterBuilding', id: p.activeBuildingId }] : [{ t: 'enterBuilding', id }, ...ops];
}
