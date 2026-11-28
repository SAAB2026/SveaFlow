import type { Item, Project } from '../../core/types';
import { useStore } from '../../core/store';
import { useJarvis, type PlanPoint } from '../contract';
import { jumpPlaces } from '../../ai/commands';
import { resolveAsset, resolveTarget, type Intent, type TargetRef } from '../../ai/parse';
import { rank, score, type Place } from '../../nav/place';
import { resolvedBuildings } from '../../core/site';
import { spokenName, words } from './text';
import { goTo } from '../../nav/goTo';
import { classify } from './classify';
import { resolveDeixis } from './deixis';
import { liveRefs, remember } from './context';
import { runAct, runLayout, runNudge, settle, type Outcome } from './act';
import { assetGrounded } from './grounded';

// Runs one brain tool call (JARVIS_TOOLS) against the live layout and reports what happened.

export interface ToolCall { id?: string; name: string; input: Record<string, unknown> }
export interface ExecResult {
  ok: boolean;
  /** Spoken confirmation, at most five words. */
  line: string;
  /** What happened, with the reason when it failed (for the model and the panel). */
  text: string;
  /** The layout changed (placed, moved, turned or removed something). */
  edit?: boolean;
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const tagOf = (it: Pick<Item, 'label' | 'name'>) => it.label || it.name;
const view = () => { const s = useStore.getState(); return { view: s.view, theme: s.theme }; };
const result = (o: Outcome, edit = false): ExecResult => ({ ok: o.ok, line: o.line, text: o.ok ? o.line : o.detail ?? o.line, edit: o.ok && edit });

/** A name from the brain, with pointing words resolved ("this", "here"). */
function named(phrase: string): { text: string; point?: PlanPoint } {
  const d = resolveDeixis(phrase, liveRefs());
  return { text: d.text, point: d.point };
}

function findItem(phrase: string, p: Project): Item | undefined {
  const t = resolveTarget(phrase, p);
  if (t?.kind === 'item') return p.items.find(i => i.id === t.id);
  const q = phrase.trim().toLowerCase();
  return p.items.find(i => i.label.toLowerCase() === q || i.name.toLowerCase() === q);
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
    if (!o.ok) { ok = false; break; }
  }
  const edit = ok && d.acts.some(a => a.kind === 'nudge' || (a.kind === 'layout' && a.intent.kind !== 'checkCorridor'));
  return { ok, line: lines.join(' '), text: texts.join(' '), edit };
}

async function runPlace(input: Record<string, unknown>): Promise<ExecResult> {
  const p = useStore.getState().project;
  const asset = resolveAsset(str(input.asset), p);
  if (!asset || !assetGrounded(str(input.asset), asset.id, p)) return result(settle({ ok: false, line: 'Unknown item.', detail: `No catalogue item matches "${str(input.asset)}".` }));
  let target: TargetRef | undefined;
  let point: PlanPoint | undefined;
  const near = str(input.near);
  if (near) {
    const n = named(near);
    point = n.point;
    if (!point) {
      target = resolveTarget(n.text, p);
      if (!target) return result(settle({ ok: false, line: 'Target not found.', detail: `Nothing called "${near}" in this layout.` }));
    }
  }
  const at = input.at as { x?: unknown; y?: unknown } | undefined;
  if (!target && !point && at && num(at.x) !== undefined && num(at.y) !== undefined) point = { x: num(at.x)!, y: num(at.y)! };
  const intent: Extract<Intent, { kind: 'place' }> = { kind: 'place', assetId: asset.id, assetName: asset.name, target, keepCorridor: true };
  const rot = num(input.rotation);
  const want = rot === undefined ? undefined : ((Math.round(rot) % 360) + 360) % 360;
  return result(await runLayout(intent, point, want === undefined ? undefined : pr => pr.ghostItems[0]?.rotation === want), true);
}

async function runMove(input: Record<string, unknown>): Promise<ExecResult> {
  const p = useStore.getState().project;
  const who = named(str(input.target)).text;
  const item = findItem(who, p);
  if (!item) return result(settle({ ok: false, line: 'Item not found.', detail: `Nothing called "${str(input.target)}" in this layout.` }));
  const dx = num(input.dx) ?? 0, dy = num(input.dy) ?? 0;
  const to = str(input.to);
  const rot = num(input.rotation);
  const lines: string[] = [];
  let did = false;
  if (dx || dy) {
    const o = await runNudge(item.id, dx, dy);
    if (!o.ok) return result(o);
    lines.push(o.line); did = true;
  } else if (to) {
    const n = named(to);
    const cur = useStore.getState().project;
    const target = n.point ? undefined : resolveTarget(n.text, { ...cur, items: cur.items.filter(i => i.id !== item.id) });
    if (!n.point && !target) return result(settle({ ok: false, line: 'Target not found.', detail: `Nothing called "${to}" in this layout.` }));
    const o = await runLayout({ kind: 'move', itemId: item.id, target }, n.point);
    if (!o.ok) return result(o);
    lines.push(o.line); did = true;
  }
  if (rot) {
    const o = await runLayout({ kind: 'rotate', itemId: item.id, angle: rot });
    if (!o.ok) return result(o);
    lines.push(o.line); did = true;
  }
  if (!did) return result(settle({ ok: false, line: 'No destination given.' }));
  const line = [...new Set(lines)].join(' ');
  return { ok: true, line, text: line, edit: true };
}

async function runRemove(input: Record<string, unknown>): Promise<ExecResult> {
  const p = useStore.getState().project;
  const item = findItem(named(str(input.target)).text, p);
  if (!item) return result(settle({ ok: false, line: 'Item not found.', detail: `Nothing called "${str(input.target)}" in this layout.` }));
  return result(await runLayout({ kind: 'delete', itemIds: [item.id] }), true);
}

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
  if (!phrase) return result(settle({ ok: false, line: 'Nothing to show.' }));
  const places = jumpPlaces(p);
  const t = resolveTarget(phrase, p);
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
    if (!z) return result(settle({ ok: false, line: 'Not found.' }));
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
  return result(settle({ ok: false, line: 'Not found.', detail: `Nothing called "${str(input.target)}".` }));
}

/** Execute one brain tool call. Never throws: failures come back as { ok: false, text }. */
export async function execute(tool: ToolCall): Promise<ExecResult> {
  const input = tool.input ?? {};
  try {
    switch (tool.name) {
      case 'command': return await runCommand(str(input.phrase));
      case 'place': return await runPlace(input);
      case 'move': return await runMove(input);
      case 'remove': return await runRemove(input);
      case 'focus': return await runFocus(input);
      default: return result(settle({ ok: false, line: 'Unknown tool.', detail: `No tool named ${tool.name}.` }));
    }
  } catch (e) {
    return result(settle({ ok: false, line: 'That failed.', detail: e instanceof Error ? e.message : String(e) }));
  }
}
