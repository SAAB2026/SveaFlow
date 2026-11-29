import type { Id, Project, ViewMode } from '../../core/types';
import type { PlanPoint } from '../contract';
import { closest, parseAppCommand, type AppCommand } from '../../ai/commands';
import { norm, parseCommand, resolveTarget, type Intent } from '../../ai/parse';
import { appExplains, arranged, askExplains, assetNamed, intentExplains, leftover, names, nudgeExplains, type Explains } from '../../ai/coverage';
import { NO_REFS, resolveDeixis, type DeixisRefs, type Ref } from './deixis';
import { isQuestion, plain, splitCompound, stripWake } from './text';
import { dropFillers, repairSpeech, wordsToNumber } from './asr';
import { assetGrounded } from './grounded';
import type { Arrange, Side } from './arrange';

// The routing decision for one utterance, made by the app's own deterministic parsers.
// Pure: no stores are read, so the same text and project always route the same way.
// A reflex is exact when the parsers account for every word and do just what was asked. With the brain available
// only exact reflexes run here; anything uncertain, compound, oddly counted, questioning or vague goes to the brain.

export type AskTopic = 'score' | 'bottleneck' | 'weather' | 'status';

export type Act =
  | { kind: 'app'; cmd: AppCommand; text: string }
  | { kind: 'layout'; intent: Exclude<Intent, { kind: 'unknown' }>; text: string; point?: PlanPoint; count?: number; arrange?: Arrange; side?: Side }
  | { kind: 'history'; steps: number; redo: boolean; text: string }
  | { kind: 'nudge'; itemId: Id; label: string; dx: number; dy: number; text: string }
  | { kind: 'ask'; topic: AskTopic; text: string; itemId?: Id };

/**
 * Why the parsers did not take a request: `question` asks something they cannot answer, `vague` has no clear
 * target, `count` asks for a number of things they cannot place as asked (minus, zero, half, "a few", a billion),
 * `partial` would drop part of what was said, `unknown` is not theirs at all.
 */
export type NotUnderstood = 'empty' | 'question' | 'unknown' | 'vague' | 'count' | 'partial';

/**
 * `exact`: the acts do the whole request, just as said. A reflex that is not exact (only without the brain) is the
 * parsers' best safe reading of a vague request, such as moving M4 when no destination was named.
 */
export type Decision =
  | { route: 'reflex'; acts: Act[]; exact: boolean }
  | { route: 'brain'; why: NotUnderstood }
  | { route: 'none'; why: NotUnderstood; suggestions: string[] };

export interface ClassifyContext {
  view?: ViewMode;
  theme?: 'light' | 'dark';
  /** The model is available: questions and vague requests go to it instead of a local guess. */
  smart?: boolean;
  refs?: DeixisRefs;
}

type One = { ok: true; act: Act; exact: boolean; subject?: Ref } | { ok: false; why: NotUnderstood };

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

// ---------------------------------------------------------------- counts

const NUMBER_WORD = /^(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)$/;
const ODD_WORD = /^(minus|negative|zero|none|half|dozens?|hundreds?|thousands?|millions?|billions?|trillions?|zillions?|gazillions?|infinite|infinity|countless|unlimited|endless|umpteen|myriad)$/;
const VAGUE_WORD = /^(few|several|many|some|lots|lot|loads|bunch|plenty|multiple|numerous|more|enough|all|every|each|various)$/;
/** A number before one of these is a size or a time, not a count: "a 15 m jig", "6 x 3 m". */
const MEASURE = /^(m|mm|cm|metres?|meters?|centimet\w*|millimet\w*|x|by|gånger|degrees?|deg|grader|percent|minutes?|hours?|days?|times?|shifts?|am|pm|h|tonnes?|t|kg)$/;
/** A number after one of these is a name or an amount of something else: "zone 4", "keep 2 m", "6 x 3". */
const NUMBER_HEAD = /^(zone|dock|bay|level|deck|floor|line|cell|row|column|aisle|gate|door|hall|warehouse|room|area|plot|version|step|keep|least|minst|x|by)$/;

/** Counted placements the arranger runs here: a dozen while the brain can take bigger jobs, more when it cannot. */
const LOCAL_MAX = 12, OFFLINE_MAX = 50;

type Quantity = { n: number; words: string[] } | { odd: true };

/**
 * How many of an item a placement asks for. "A bench" is one, "two benches" two; minus, zero, half, "a few",
 * a billion or a plural with no number are odd, never read as some other number.
 */
export function quantity(raw: string, p: string, plural: boolean): Quantity {
  if (/(^|\s)[-−]\s?\d/.test(raw)) return { odd: true };
  const w = p.split(' ');
  const found: { n: number; words: string[]; end: number }[] = [];
  for (let k = 0; k < w.length; k++) {
    const x = w[k], prev = w[k - 1] ?? '', next = w[k + 1] ?? '';
    if (ODD_WORD.test(x)) return { odd: true };
    if (VAGUE_WORD.test(x)) {
      // "two more benches", "one more": more of a stated number.
      const last = found[found.length - 1];
      if (x === 'more' && last?.end === k) { last.words.push(x); continue; }
      return { odd: true };
    }
    if (/^\d+(\.\d+)?$/.test(x)) {
      if (MEASURE.test(next) || NUMBER_HEAD.test(prev)) continue;
      const n = Number(x);
      if (!Number.isInteger(n) || n < 1) return { odd: true };
      found.push({ n, words: [x], end: k + 1 });
      continue;
    }
    if (NUMBER_WORD.test(x)) {
      let e = k + 1;
      while (e < w.length && NUMBER_WORD.test(w[e])) e++;
      if (!MEASURE.test(w[e] ?? '')) {
        const n = wordsToNumber(w.slice(k, e).join(' '));
        if (n === undefined || n < 1) return { odd: true };
        found.push({ n, words: w.slice(k, e), end: e });
      }
      k = e - 1;
      continue;
    }
    if ((x === 'couple' || x === 'pair') && next === 'of') found.push({ n: 2, words: [x], end: k + 2 });
  }
  if (found.length > 1) return { odd: true };
  if (found.length) return { n: found[0].n, words: found[0].words };
  return plural ? { odd: true } : { n: 1, words: [] };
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

/** A corridor check the user asked for; "keep the corridor clear" is a condition on something else. */
const CHECK_ASKED = /^(check|what|which|whats|is|are|any|anything|does|do|how)\b|\b(block|blocks|blocking|blocked)\b/;

function classifyOne(text: string, project: Project, ctx: ClassifyContext, refs: DeixisRefs): One {
  const raw = plain(text);
  const u = UNDO_ONE.exec(raw);
  if (u) return { ok: true, act: { kind: 'history', steps: 1, redo: u[1] === 'redo', text: raw }, exact: true };
  const d = resolveDeixis(rephrase(text), refs);
  const p = plain(d.text);
  if (!p) return { ok: false, why: 'empty' };
  const question = isQuestion(d.text);
  /** The reading stands only when it accounts for every word; `sure` is false for a vague but safe reading. */
  const read = (act: Act, explains: Explains[], subject?: Ref, sure = true): One =>
    (leftover(p, ...explains).length ? { ok: false, why: question ? 'question' : 'partial' } : { ok: true, act, exact: sure, subject });

  const topic = askTopic(p, question);
  if (topic) {
    const itemId = topic === 'status' ? askedItem(p, project, d.used) : undefined;
    return read({ kind: 'ask', topic, text: p, ...(itemId ? { itemId } : {}) }, askExplains(project, itemId));
  }

  if (!question) {
    const h = parseHistory(p);
    if (h) return { ok: true, act: { kind: 'history', ...h, text: p }, exact: true };
    const nudge = parseNudge(p, project);
    if (nudge) return read(nudge, nudgeExplains(project, nudge.itemId), { kind: 'item', id: nudge.itemId, label: nudge.label });
  }

  const cmd = parseAppCommand(d.text, project, { view: ctx.view, theme: ctx.theme });
  if (cmd) {
    if (question && !(cmd.kind === 'goto' && /^where\b/.test(p))) return { ok: false, why: 'question' };
    const subject: Ref | undefined = cmd.kind === 'goto' && cmd.place.kind === 'item'
      ? { kind: 'item', id: cmd.place.id, label: cmd.place.tag || cmd.place.label } : undefined;
    // A route without both stops only opens a draft to finish by hand.
    return read({ kind: 'app', cmd, text: p }, appExplains(cmd), subject, cmd.kind !== 'route' || !!(cmd.from && cmd.to));
  }

  // "Four benches along the north wall": the parsers read the item and the anchor, the arranger the layout words.
  const arr = question ? { text: p } : arrangement(p);
  const laid = arr.text !== p ? parseCommand(arr.text, project, { view: ctx.view }) : null;
  const intent = laid?.kind === 'place' ? laid : parseCommand(d.text, project, { view: ctx.view });
  if (intent.kind === 'unknown') {
    const byName = question ? undefined : removeByName(p, project);
    if (!byName) return { ok: false, why: question ? 'question' : 'unknown' };
    const del = { kind: 'delete' as const, itemIds: [byName.id] };
    return read({ kind: 'layout', intent: del, text: p }, intentExplains(del, project), { kind: 'item', id: byName.id, label: byName.label || byName.name });
  }
  if (intent.kind === 'checkCorridor') {
    if (!CORRIDOR_WORDS.test(p)) return { ok: false, why: question ? 'question' : 'unknown' };
  } else if (question) return { ok: false, why: 'question' };

  const explains = intentExplains(intent, project);
  let count: number | undefined;
  let layout: { arrange?: Arrange; side?: Side } = {};
  if (intent.kind === 'place') {
    // The catalogue lookup is loose: "a crane on the roof" must not become whatever shares the word "on".
    if (!assetGrounded(d.text, intent.assetId, project)) return { ok: false, why: 'unknown' };
    const asset = assetNamed(p, intent.assetId, project);
    const q = quantity(d.text, p, asset.plural);
    if ('odd' in q || q.n > (ctx.smart ? LOCAL_MAX : OFFLINE_MAX)) return { ok: false, why: 'count' };
    if (q.n > 1) count = q.n;
    explains.push(names([...asset.said, ...q.words]));
    if (laid === intent) {
      layout = { ...(arr.arrange ? { arrange: arr.arrange } : {}), ...(arr.side ? { side: arr.side } : {}) };
      explains.push(arranged);
    }
  }

  const point = d.point;
  const usesPoint = point && ((intent.kind === 'place' && !intent.target) || (intent.kind === 'move' && !intent.target));
  // The planner's own guess is safe but not what was asked: a move with nowhere named, a tidy with nothing named
  // or selected, a corridor check nobody asked for.
  const sure = !((intent.kind === 'move' && !intent.target && !point)
    || (intent.kind === 'siteMove' && !intent.target)
    || (intent.kind === 'tidy' && !intent.itemIds?.length && !intent.zoneId && !refs.selection.length)
    || (intent.kind === 'checkCorridor' && !CHECK_ASKED.test(p)));
  const act: Act = { kind: 'layout', intent, text: p, ...(usesPoint ? { point } : {}), ...(count ? { count } : {}), ...layout };
  return read(act, explains, subjectOf(intent, project), sure);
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

const isBareGoto = (a: Act) => a.kind === 'app' && a.cmd.kind === 'goto' && !NAV_VERB.test(a.text);

const NEW_THING = /\b(?:create|add|make|define|set up|draw|pin|put|mark|leave)\s+(?:an?\s+|the\s+|another\s+|new\s+|one\s+)?(?:[a-z-]+\s+){0,2}?(?:flow|process|zone|note|comment|door|gate|opening)s?\b|\b(?:make|extend|enlarge|grow|shrink|widen|lengthen|resize)\s+(?:the\s+)?(?:hall|building|room|floor)\b/;

/** The words the parsers read: hesitations, the wake word and recogniser slips taken out. */
export function heardText(text: string, project: Pick<Project, 'items'>): string {
  return repairSpeech(stripWake(dropFillers(text)), project);
}

/**
 * Route one utterance. With `smart` (the brain is available) only exact reflexes come back; everything else goes
 * to the brain. Without it, the parsers also take vague requests they can read safely (`exact: false`), and a
 * request they would get wrong (an odd count, a dropped part, a question they cannot answer) gets `none`.
 */
export function classify(text: string, project: Project, ctx: ClassifyContext = {}): Decision {
  const t = heardText(text, project);
  const refs = ctx.refs ?? NO_REFS;
  const miss = (why: NotUnderstood): Decision => (ctx.smart && why !== 'empty'
    ? { route: 'brain', why }
    : { route: 'none', why, suggestions: closest(t, project, { view: ctx.view, theme: ctx.theme }, 2).map(s => s.label) });
  const run = (acts: Act[], exact: boolean): Decision => (exact || !ctx.smart ? { route: 'reflex', acts, exact } : { route: 'brain', why: 'vague' });
  if (!plain(t)) return miss('empty');
  // New flows, zones, notes, doors and hall sizes: the parsers would read these as other edits.
  if (ctx.smart && NEW_THING.test(plain(t))) return { route: 'brain', why: 'unknown' };

  const parts = splitCompound(t);
  if (parts.length >= 2) {
    const acts: Act[] = [];
    let exact = true;
    let r = refs;
    for (const part of parts) {
      const one = classifyOne(part, project, ctx, r);
      if (!one.ok || (acts.length && isBareGoto(one.act))) break;
      acts.push(one.act);
      exact &&= one.exact;
      if (one.subject) r = { ...r, last: one.subject, selection: [], hover: null };
    }
    if (acts.length === parts.length) return run(acts, exact);
  }
  // The whole text as one request ("align A2 and A3"), taken only when it accounts for every word: a part the
  // parsers cannot do ("play a day and make it faster") or a question ("and tell me which roof") is never dropped.
  const one = classifyOne(t, project, ctx, refs);
  return one.ok ? run([one.act], one.exact) : miss(one.why);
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
  if (!cmd || leftover(plain(t), ...appExplains(cmd)).length) return null;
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
