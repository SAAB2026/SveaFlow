import type { Id, Project, ViewMode } from '../../core/types';
import type { PlanPoint } from '../contract';
import { closest, parseAppCommand, type AppCommand } from '../../ai/commands';
import { norm, parseCommand, resolveTarget, type Intent } from '../../ai/parse';
import { NO_REFS, resolveDeixis, type DeixisRefs, type Ref } from './deixis';
import { isQuestion, plain, splitCompound, stripWake } from './text';
import { dropFillers, repairSpeech } from './asr';
import { assetGrounded } from './grounded';
import type { Arrange, Side } from './arrange';

// The routing decision for one utterance, made by the app's own deterministic parsers.
// Pure: no stores are read, so the same text and project always route the same way.

export type AskTopic = 'score' | 'bottleneck' | 'weather' | 'status';

export type Act =
  | { kind: 'app'; cmd: AppCommand; text: string }
  | { kind: 'layout'; intent: Exclude<Intent, { kind: 'unknown' }>; text: string; point?: PlanPoint; count?: number; arrange?: Arrange; side?: Side }
  | { kind: 'history'; steps: number; redo: boolean; text: string }
  | { kind: 'nudge'; itemId: Id; label: string; dx: number; dy: number; text: string }
  | { kind: 'ask'; topic: AskTopic; text: string; itemId?: Id };

export type NotUnderstood = 'empty' | 'question' | 'unknown' | 'vague';

export type Decision =
  | { route: 'reflex'; acts: Act[] }
  | { route: 'brain'; why: NotUnderstood }
  | { route: 'none'; why: NotUnderstood; suggestions: string[] };

export interface ClassifyContext {
  view?: ViewMode;
  theme?: 'light' | 'dark';
  /** The model is available: questions and vague requests go to it instead of a local guess. */
  smart?: boolean;
  refs?: DeixisRefs;
}

type One = { ok: true; act: Act; subject?: Ref } | { ok: false; why: NotUnderstood };

// ---------------------------------------------------------------- local answers

const ASK: [AskTopic, RegExp][] = [
  ['bottleneck', /\b(bottleneck|bottlenecks|busiest|slowest|utili[sz]ation|takt)\b/],
  ['score', /\b(score|rating|grade|how good|how well)\b/],
  ['weather', /\b(weather|outdoors?|outside|towing|tow|gusts?|forecast|rain|raining|snow|snowing|windy|wind)\b/],
  ['status', /\b(problems?|issues?|conflicts?|clash(es)?|blocked|tight|wrong|status)\b/],
];

function askTopic(p: string, question: boolean): AskTopic | undefined {
  if (/\b(corridor|aisle|gangway)\b/.test(p)) return undefined; // the corridor check answers these
  if (/^why\b/.test(p)) return undefined; // reasons need the brain
  const short = p.split(' ').length <= 3;
  if (!question && !(short && /\b(score|bottleneck|layout score|weather|forecast)\b/.test(p))) return undefined;
  if (!question && /\b(show|open|turn|hide|play|run)\b/.test(p)) return undefined;
  const topic = ASK.find(([, re]) => re.test(p))?.[0];
  if (topic === 'weather' && ELSEWHERE.test(p)) return undefined;
  return topic;
}

/** Weather asked for somewhere else ("in Paris"): the site's own forecast would be the wrong answer. */
const ELSEWHERE = /\b(in|at|for)\s+(?!(the\s+)?(site|yard|apron|hangar|plant|factory|hall|runway|airfield|compound)\b|here\b|outside\b|now\b|today\b|tonight\b|tomorrow\b|the\s+(morning|afternoon|evening|next)\b|an?\s+(hour|minute|while)\b|\d)[a-z]/;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The one item a status question is about ("is M4 blocked", or "is this blocked" with M4 selected). */
function askedItem(p: string, project: Project, used?: Ref): Id | undefined {
  if (used?.kind === 'item' && project.items.some(i => i.id === used.id)) return used.id;
  const hits = project.items.filter(i => i.label && new RegExp(`(^|\\s)${escapeRe(norm(i.label))}(\\s|$)`).test(p));
  return hits.length === 1 ? hits[0].id : undefined;
}

// ---------------------------------------------------------------- relative moves

const DIR: Record<string, [number, number] | 'fwd' | 'back'> = {
  left: [-1, 0], west: [-1, 0], right: [1, 0], east: [1, 0], up: [0, -1], north: [0, -1], down: [0, 1], south: [0, 1],
  forward: 'fwd', forwards: 'fwd', back: 'back', backward: 'back', backwards: 'back',
};
const UNIT = '(m|metres?|meters?|cm|centimetres?|centimeters?)';
const NUDGE = new RegExp(
  `^(?:move|shift|nudge|slide|push|bump)\\s+(.+?)\\s+(?:(?:by\\s+)?(\\d+(?:\\.\\d+)?)\\s*${UNIT}?\\s+)?(?:to\\s+the\\s+|towards?\\s+(?:the\\s+)?)?` +
  `(left|right|up|down|north|south|east|west|forwards?|backwards?|backward|back)(?:\\s+(?:by\\s+)?(\\d+(?:\\.\\d+)?)\\s*${UNIT}?)?$`,
);

export function parseNudge(p: string, project: Project): Extract<Act, { kind: 'nudge' }> | null {
  const m = NUDGE.exec(p);
  if (!m) return null;
  const t = resolveTarget(m[1], project);
  if (!t || t.kind !== 'item') return null;
  const item = project.items.find(i => i.id === t.id);
  if (!item) return null;
  const amount = m[2] ?? m[5];
  const unit = m[2] ? m[3] : m[6];
  let d = amount ? parseFloat(amount) : 1;
  if (unit?.startsWith('c')) d /= 100;
  const dir = DIR[m[4]];
  let v: [number, number];
  if (dir === 'fwd' || dir === 'back') {
    const r = (item.rotation * Math.PI) / 180, s = dir === 'fwd' ? 1 : -1;
    v = [s * Math.sin(r), s * Math.cos(r)];
  } else v = dir;
  const r3 = (x: number) => Math.round(x * 1000) / 1000 || 0;
  return { kind: 'nudge', itemId: item.id, label: item.label || item.name, dx: r3(v[0] * d), dy: r3(v[1] * d), text: p };
}

// ---------------------------------------------------------------- one request

const CORRIDOR_WORDS = /\b(corridor|corridors|aisle|aisles|gangway|korridor|block|blocks|blocking|blocked)\b/;
const NAV_VERB = /^(go to|go into|jump to|fly to|fly over to|take me to|bring me to|show me|show|open|find|where is|where s|wheres|zoom to|zoom in on|focus on|focus|frame|enter|visit|navigate to|look at|select)\b/;

function subjectOf(intent: Intent, project: Project): Ref | undefined {
  const id = intent.kind === 'move' || intent.kind === 'rotate' ? intent.itemId
    : intent.kind === 'delete' || intent.kind === 'duplicate' || intent.kind === 'align' ? intent.itemIds[0] : undefined;
  const it = id ? project.items.find(i => i.id === id) : undefined;
  return it ? { kind: 'item', id: it.id, label: it.label || it.name, at: { ...it.position } } : undefined;
}

/** Short spoken forms the app parsers have no rule for, said the way they read them. */
const REPHRASE: [RegExp, string][] = [
  [/^(pause|pause it|pause that|hold it|freeze)[.!]?$/i, 'pause the day'],
  [/^(resume|unpause|continue|keep going|carry on)(\s+the\s+(day|simulation|sim))?[.!]?$/i, 'play the day'],
  [/^(add|use|start|run with|give me)\s+(a|an|one|another|one more|the)?\s*(extra|second|additional|more)?\s*shifts?[.!]?$/i, 'run two shifts'],
  [/^(?:come|head|get|go) back (?:in)?to\s+(.+)$/i, 'go to $1'],
  [/^(?:return|head) to\s+(.+)$/i, 'go to $1'],
];
const rephrase = (t: string) => { for (const [re, to] of REPHRASE) if (re.test(t.trim())) return t.trim().replace(re, to); return t; };

const NUMBER: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, twice: 2, thrice: 3 };
const COUNTED = /\b(two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|[2-9]|1[0-2]|a couple of|a pair of)\s+(?!(m|metres?|meters?|cm|centimet\w*|degrees?|minutes?|hours?|days?|times?|percent|shifts?)\b)(?:[a-z-]+\s+){0,2}?[a-z-]+s\b/;

/** "Two workbenches near storage": how many of the item to place (the parsers read one). */
function countOf(p: string): number | undefined {
  const m = COUNTED.exec(p);
  if (!m) return undefined;
  const n = /^\d+$/.test(m[1]) ? parseInt(m[1], 10) : /couple|pair/.test(m[1]) ? 2 : NUMBER[m[1]];
  return n && n > 1 ? n : undefined;
}

const SIDES = '(north ?east|north ?west|south ?east|south ?west|north|south|east|west|left|right|top|bottom|back|front|far)';
const SIDE_OF: Record<string, Side> = {
  north: 'north', south: 'south', east: 'east', west: 'west', left: 'west', right: 'east', top: 'north', bottom: 'south', back: 'north', front: 'south', far: 'north',
  northeast: 'northeast', northwest: 'northwest', southeast: 'southeast', southwest: 'southwest',
};
const WALL_PHRASE = new RegExp(`\\b(?:along|against|on|by|at|next to|lining)\\s+(?:the\\s+)?${SIDES}\\s+(?:side\\s+)?wall\\b`);
const CORNER_PHRASE = new RegExp(`\\b(?:in|into|at|to)\\s+(?:the\\s+)?${SIDES}\\s+(?:corner|side|end|part)(?:\\s+of\\s+the\\s+(?:hall|room|building|floor))?\\b`);
const ARRANGE_WORDS: [RegExp, Arrange][] = [
  [/\bin an? (?:straight )?(?:row|line)\b|\bside by side\b/, 'row'],
  [/\bin an? column\b/, 'column'],
  [/\bin an? (?:grid|block|square)\b/, 'grid'],
  [/\b(?:around|surrounding|in an? (?:circle|ring) around)\b/, 'around'],
];

/** Layout words the parsers do not read: "along the north wall", "in a row", "in the north-east corner". Returns the text without them. */
export function arrangement(p: string): { text: string; arrange?: Arrange; side?: Side } {
  let text = p;
  let arrange: Arrange | undefined;
  let side: Side | undefined;
  const w = WALL_PHRASE.exec(text);
  if (w) { side = SIDE_OF[w[1].replace(' ', '')]; arrange = 'wall'; text = text.replace(w[0], ' '); }
  const c = !w ? CORNER_PHRASE.exec(text) : null;
  if (c) { side = SIDE_OF[c[1].replace(' ', '')]; text = text.replace(c[0], ' '); }
  for (const [re, a] of ARRANGE_WORDS) {
    const m = re.exec(text);
    if (m && !arrange) { arrange = a; if (a !== 'around') text = text.replace(m[0], ' '); }
  }
  return { text: text.replace(/\s+/g, ' ').trim(), arrange, side };
}

/** "Undo the last three changes", "redo twice". Plain "undo" stays an app command. */
const HISTORY = /^(undo|redo|revert|go back)\s+(?:the\s+)?(?:last\s+)?(\d+|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twice|thrice)(?:\s+(?:changes?|steps?|edits?|actions?|things?|moves?|times?))?$/;
export function parseHistory(p: string): { steps: number; redo: boolean } | null {
  const m = HISTORY.exec(p);
  if (!m) return null;
  const steps = /^\d+$/.test(m[2]) ? parseInt(m[2], 10) : NUMBER[m[2]];
  return steps ? { steps: Math.min(50, steps), redo: m[1] === 'redo' } : null;
}

const UNDO_ONE = /^(undo|redo|revert|take back)\s+(?:that|it|this|the last (?:one|change|step|thing|edit))$/;

function classifyOne(text: string, project: Project, ctx: ClassifyContext, refs: DeixisRefs): One {
  const raw = plain(text);
  const u = UNDO_ONE.exec(raw);
  if (u) return { ok: true, act: { kind: 'history', steps: 1, redo: u[1] === 'redo', text: raw } };
  const d = resolveDeixis(rephrase(text), refs);
  const p = plain(d.text);
  if (!p) return { ok: false, why: 'empty' };
  const question = isQuestion(d.text);

  const topic = askTopic(p, question);
  if (topic) {
    const itemId = topic === 'status' ? askedItem(p, project, d.used) : undefined;
    return { ok: true, act: { kind: 'ask', topic, text: p, ...(itemId ? { itemId } : {}) } };
  }

  if (!question) {
    const h = parseHistory(p);
    if (h) return { ok: true, act: { kind: 'history', ...h, text: p } };
    const nudge = parseNudge(p, project);
    if (nudge) return { ok: true, act: nudge, subject: { kind: 'item', id: nudge.itemId, label: nudge.label } };
  }

  const cmd = parseAppCommand(d.text, project, { view: ctx.view, theme: ctx.theme });
  if (cmd) {
    if (question && !(cmd.kind === 'goto' && /^where\b/.test(p))) return { ok: false, why: 'question' };
    const subject: Ref | undefined = cmd.kind === 'goto' && cmd.place.kind === 'item'
      ? { kind: 'item', id: cmd.place.id, label: cmd.place.tag || cmd.place.label } : undefined;
    return { ok: true, act: { kind: 'app', cmd, text: p }, subject };
  }

  // "Four benches along the north wall": the parsers read the item and the anchor, the arranger the layout words.
  const arr = !question && countOf(p) ? arrangement(p) : { text: p };
  const parsedText = arr.text !== p ? arr.text : d.text;
  const intent = parseCommand(parsedText, project, { view: ctx.view });
  if (intent.kind === 'unknown') {
    const byName = question ? undefined : removeByName(p, project);
    if (byName) return { ok: true, act: { kind: 'layout', intent: { kind: 'delete', itemIds: [byName.id] }, text: p }, subject: { kind: 'item', id: byName.id, label: byName.label || byName.name } };
    return { ok: false, why: question ? 'question' : 'unknown' };
  }
  if (intent.kind === 'checkCorridor') {
    if (!CORRIDOR_WORDS.test(p)) return { ok: false, why: question ? 'question' : 'unknown' };
  } else if (question) return { ok: false, why: 'question' };

  // The catalogue lookup is loose: "a crane on the roof" must not become whatever shares the word "on".
  if (intent.kind === 'place' && !assetGrounded(d.text, intent.assetId, project)) return { ok: false, why: 'unknown' };

  const point = d.point;
  if (intent.kind === 'move' && !intent.target && !point && ctx.smart) return { ok: false, why: 'vague' };
  const usesPoint = point && ((intent.kind === 'place' && !intent.target) || (intent.kind === 'move' && !intent.target));
  const count = intent.kind === 'place' ? countOf(p) : undefined;
  const extra = intent.kind === 'place' && count ? { ...(arr.arrange ? { arrange: arr.arrange } : {}), ...(arr.side ? { side: arr.side } : {}) } : {};
  return { ok: true, act: { kind: 'layout', intent, text: p, ...(usesPoint ? { point } : {}), ...(count ? { count } : {}), ...extra }, subject: subjectOf(intent, project) };
}

/** "Remove the swarf bin": the parser wants a tag, so accept a name that fits exactly one item. */
function removeByName(p: string, project: Project) {
  const m = /^(?:remove|delete|take away|get rid of|ta bort|radera)\s+(?:the\s+|that\s+|this\s+)?(.+)$/.exec(p);
  if (!m) return undefined;
  const q = norm(m[1]);
  if (q.length < 3) return undefined;
  const hits = project.items.filter(i => norm(i.name).includes(q));
  return hits.length === 1 ? hits[0] : undefined;
}

/** A part of a compound request that is itself an order, not a name ("the dock", "A3"). */
const ACTION_START = /^(make|let|set|change|play|run|stop|start|show|hide|open|close|go|turn|move|shift|rotate|put|place|add|fit|remove|delete|align|tidy|copy|duplicate|export|save|zoom|switch|find|check|increase|decrease|speed|slow|reduce|shorten|improve|keep|lock|unlock|group|ungroup|swap|replace|rename|pin|note|create|mark|clear|undo|redo|extend|resize|fill|line)\b/;

const isBareGoto = (a: Act) => a.kind === 'app' && a.cmd.kind === 'goto' && !NAV_VERB.test(a.text);

/** Route one utterance: reflex acts when the local parsers are sure, otherwise the brain (or nothing). */
const MANY = /\b(two|three|four|five|six|seven|eight|nine|ten|several|couple of|few|[2-9]|1[0-9])\s+(?!(m|metres?|meters?|cm|centimet\w*|degrees?|minutes?|hours?|days?|times?|percent|shifts?)\b)(?:[a-z-]+\s+){0,2}?[a-z-]+s\b/;

const NEW_THING = /\b(?:create|add|make|define|set up|draw|pin|put|mark|leave)\s+(?:an?\s+|the\s+|another\s+|new\s+|one\s+)?(?:[a-z-]+\s+){0,2}?(?:flow|process|zone|note|comment|door|gate|opening)s?\b|\b(?:make|extend|enlarge|grow|shrink|widen|lengthen|resize)\s+(?:the\s+)?(?:hall|building|room|floor)\b/;

/** The words the parsers read: hesitations, the wake word and recogniser slips taken out. */
export function heardText(text: string, project: Pick<Project, 'items'>): string {
  return repairSpeech(stripWake(dropFillers(text)), project);
}

export function classify(text: string, project: Project, ctx: ClassifyContext = {}): Decision {
  const t = heardText(text, project);
  const refs = ctx.refs ?? NO_REFS;
  const miss = (why: NotUnderstood): Decision => (ctx.smart && why !== 'empty'
    ? { route: 'brain', why }
    : { route: 'none', why, suggestions: closest(t, project, { view: ctx.view, theme: ctx.theme }, 2).map(s => s.label) });
  if (!plain(t)) return miss('empty');
  // New flows, zones, notes, doors and hall sizes: the parsers would read these as other edits.
  if (ctx.smart && NEW_THING.test(plain(t))) return { route: 'brain', why: 'unknown' };
  // Counted requests stay local only when the parsers read one item to place, a count up to twelve and nothing else.
  if (ctx.smart && MANY.test(plain(t))) {
    const one = splitCompound(t).length === 1 ? classifyOne(t, project, ctx, refs) : null;
    const sure = one?.ok && one.act.kind === 'layout' && one.act.intent.kind === 'place' && (one.act.count ?? 0) > 1 && (one.act.count ?? 0) <= 12;
    return sure && one?.ok ? { route: 'reflex', acts: [one.act] } : { route: 'brain', why: 'unknown' };
  }

  const parts = splitCompound(t);
  let partial = false;
  if (parts.length >= 2) {
    const acts: Act[] = [];
    let r = refs;
    for (const part of parts) {
      const one = classifyOne(part, project, ctx, r);
      if (!one.ok || (acts.length && isBareGoto(one.act))) {
        // "Play a day and make it faster": an order the parsers cannot do; running half of it would be wrong.
        partial = !one.ok && one.why !== 'empty' && ACTION_START.test(plain(part));
        acts.length = 0;
        break;
      }
      acts.push(one.act);
      if (one.subject) r = { ...r, last: one.subject, selection: [], hover: null };
    }
    if (acts.length === parts.length) return { route: 'reflex', acts };
  }
  const one = classifyOne(t, project, ctx, refs);
  // One part is an order the parsers cannot do ("rotate A2 and lock M1"): a whole-text match would drop it.
  // Layout parsers read lists of names themselves ("align A2 and A3"), so those keep the whole text.
  const list = one.ok && one.act.kind === 'layout' && 'itemIds' in one.act.intent && (one.act.intent.itemIds?.length ?? 0) >= 2;
  if (partial && ctx.smart && !list) return { route: 'brain', why: 'unknown' };
  return one.ok ? { route: 'reflex', acts: [one.act] } : miss(one.why);
}

/** The command kind of an act, for logs and tests. */
export function kindOf(a: Act): string {
  if (a.kind === 'app') return a.cmd.kind;
  if (a.kind === 'layout') return a.intent.kind;
  if (a.kind === 'ask') return `ask:${a.topic}`;
  if (a.kind === 'history') return a.redo ? 'redo' : 'undo';
  return 'nudge';
}

/** Navigation safe to run on a live transcript: a view, a lens, or a building, the site or the globe. */
export function speculative(text: string, project: Project, ctx: ClassifyContext = {}): AppCommand | null {
  const t = heardText(text, project);
  if (!plain(t) || isQuestion(t) || splitCompound(t).length > 1) return null;
  const cmd = parseAppCommand(t, project, { view: ctx.view, theme: ctx.theme });
  if (!cmd) return null;
  if (cmd.kind === 'view') return cmd.view === 'walk' ? null : cmd;
  if (cmd.kind === 'lens') return cmd;
  if (cmd.kind === 'goto' && (cmd.place.kind === 'building' || cmd.place.kind === 'site' || cmd.place.kind === 'world')) return cmd;
  return null;
}

/** Stable identity of a command, to tell whether a final transcript repeats a speculated one. */
export function commandKey(cmd: AppCommand): string {
  switch (cmd.kind) {
    case 'view': return `view:${cmd.view}`;
    case 'lens': return `lens:${cmd.lens}`;
    case 'goto': return `goto:${cmd.place.kind}:${cmd.place.id}`;
    default: return cmd.kind;
  }
}
