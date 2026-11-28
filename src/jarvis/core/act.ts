import type { Id, Item, Project, Vec2, Zone } from '../../core/types';
import { applyOp, useStore, type Op } from '../../core/store';
import { rect, footprint, bounds, pointInPoly } from '../../core/geometry';
import { resolvedBuildings } from '../../core/site';
import { useJarvis, type PilotGesture, type PlanPoint } from '../contract';
import type { AppCommand } from '../../ai/commands';
import { knownAssets, type Intent } from '../../ai/parse';
import { arrangeItems, type Anchor, type Arrange, type Side } from './arrange';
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
      return { ok: true, line: `Bottleneck ${it ? tagOf(it) : 'unknown'}, ${Math.round(bn.utilisation * 100)} percent.` };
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
    if (!alt) return settle({ ok: false, line: 'No room there.', detail: res.short });
    res = alt.res;
    moved = alt.where;
  }
  const name = lowerFirst(shortAsset(intent.assetName));
  const k = res.items.length;
  await dropItems(res.items, `Pilot: place ${k > 1 ? `${k} ${plural(name)}` : name}`);
  jarvis().set({ gesture: 'nod' });
  const what = k === 1 ? shortAsset(intent.assetName) : `${COUNT_WORD[k] ?? k} ${plural(name)}`;
  if (moved) return { ok: true, line: `No room there. ${what} placed ${moved === 'near' ? 'nearby' : `in ${moved}`}${k < n ? `, ${k} of ${n}` : ''}.`, detail: res.how };
  const relaxed = relaxedLine(res, k, n, n > 1, what);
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


/**
 * The spot finder relaxes in crowded halls (wider radius, another zone, fewer copies) and says so in `how`:
 * "Placed 3 of 6. In Machining." or "Three mills placed in Machining." Undefined when nothing was relaxed.
 */
export function relaxedLine(res: { how: string }, n: number, asked: number, counted: boolean, what: string): string | undefined {
  const z = /nearest room in ([^,.;]+(?:·[^,.;]+)?)/i.exec(res.how)?.[1];
  const zone = z ? spokenName(z.trim()) : '';
  if (n < asked && counted) return `Placed ${n} of ${asked}.${zone ? ` In ${zone}.` : ' Hall full.'}`;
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
