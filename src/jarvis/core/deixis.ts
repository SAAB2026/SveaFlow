import type { PlanPoint } from '../contract';

// Pointing words ("this", "that", "it", "these", "here", "there") replaced by what the user means:
// the selection, the hovered item, the last thing talked about, or the floor point under the pointer.

export interface Ref { kind: 'item' | 'zone' | 'building'; id: string; label: string; at?: PlanPoint }

export interface DeixisRefs {
  selection: Ref[];
  hover: Ref | null;
  last: Ref | null;
  /** Floor point under the pointer, plan metres, when the pointer is on the canvas. */
  point: PlanPoint | null;
  /** The item closest to `point`, for "this" when nothing is selected or hovered. */
  nearPoint?: Ref | null;
}

export interface Deixis {
  text: string;
  /** A floor point stood in for "here" or "there". */
  point?: PlanPoint;
  /** The referent that replaced a pointing word. */
  used?: Ref;
  changed: boolean;
}

export const NO_REFS: DeixisRefs = { selection: [], hover: null, last: null, point: null };

/** Nouns that may follow "this"/"that" and still mean the referent ("this machine", "that one"). */
const OBJECT_NOUNS = new Set([
  'one', 'item', 'thing', 'machine', 'bench', 'workbench', 'table', 'station', 'unit', 'equipment', 'piece', 'rack', 'cabinet',
  'jig', 'robot', 'mill', 'lathe', 'drill', 'saw', 'press', 'tank', 'desk', 'pallet', 'trolley', 'washer', 'welder', 'compressor', 'bin',
]);
/** "this room", "that way": not an object, left for the parser. */
const PLACE_NOUNS = /^(room|area|zone|hall|building|layout|site|plan|place|floor|view|lens|day|shift|week|flow|corridor|aisle|way|time|morning|afternoon|evening|version)$/;
/** Words after "that" that make it a conjunction ("so that the corridor stays"). */
const THAT_CONJ = /^(the|a|an|it|its|is|was|we|i|you|they|there|this|these|those|my|our|s|will|would|should|can|could|has|have|does|did|nothing|everything|all|no)$/;
/** Verbs and prepositions that take "it" as an object. */
const IT_BEFORE = /^(move|shift|nudge|rotate|turn|spin|remove|delete|drop|copy|duplicate|clone|show|focus|frame|select|find|align|place|put|lock|unlock|to|near|beside|by|from|at|of|around|behind|next|onto|on|toward|towards|against|flip|highlight)$/;
const EXIST_AFTER = /^(is|are|s|was|were|will|be|isn|aren|any|enough|room|space)$/;
const EXIST_BEFORE = /^(is|are|was|were|s)$/;
const GO_VERBS = /^(go|fly|jump|zoom|come|head|walk|take|bring)$/;
const PREPS = /^(to|near|by|beside|at|in|into|from|toward|towards|onto|over)$/;

const tokenize = (t: string) => t.split(/\s+/).filter(Boolean);
const bare = (w: string) => w.toLowerCase().replace(/[^a-z0-9åäö]/g, '');

/** Replace pointing words in one request. Pure: the referents come from `refs`. */
export function resolveDeixis(text: string, refs: DeixisRefs): Deixis {
  const toks = tokenize(text);
  const out: string[] = [];
  let point: PlanPoint | undefined;
  let used: Ref | undefined;
  let changed = false;

  const object = (): Ref | null => refs.selection[0] ?? refs.hover ?? refs.last ?? refs.nearPoint ?? null;
  const spot = (): Ref | null => refs.hover ?? refs.selection[0] ?? refs.last ?? null;

  for (let k = 0; k < toks.length; k++) {
    const raw = toks[k];
    const w = bare(raw);
    const prev = k > 0 ? bare(toks[k - 1]) : '';
    const next = k + 1 < toks.length ? bare(toks[k + 1]) : '';
    const trail = raw.match(/[,.!?;:]+$/)?.[0] ?? '';

    if (w === 'these' || w === 'those' || w === 'them') {
      const many = refs.selection.length >= 2 ? refs.selection : null;
      const one = many ? null : object();
      if (many || one) {
        let skip = 0;
        if (next && (next === 'items' || next === 'ones' || next === 'machines' || next === 'benches' || next === 'things')) skip = 1;
        out.push((many ? many.map(r => r.label).join(' ') : one!.label) + trail);
        used = many ? many[0] : one!;
        changed = true;
        k += skip;
        continue;
      }
    }

    if (w === 'this' || w === 'that') {
      const conj = w === 'that' && (THAT_CONJ.test(next) || /^(so|such|sure|than|like|said|know|think|mean|say)$/.test(prev));
      const placeNoun = PLACE_NOUNS.test(next);
      if (!conj && !placeNoun) {
        const r = object();
        if (r) {
          const nounNext = next && (OBJECT_NOUNS.has(next) || r.label.toLowerCase().split(/\s+/).includes(next));
          out.push(r.label + (nounNext ? (toks[k + 1].match(/[,.!?;:]+$/)?.[0] ?? '') : trail));
          if (nounNext) k++;
          used = r;
          changed = true;
          continue;
        }
      }
    }

    if (w === 'it' && IT_BEFORE.test(prev) && !/^(s|is|was|will|would|looks|fits|blocks)$/.test(next)) {
      const r = object();
      if (r) { out.push(r.label + trail); used = r; changed = true; continue; }
    }

    if ((w === 'here' || w === 'there') && !EXIST_AFTER.test(next) && !EXIST_BEFORE.test(prev)) {
      const dropOver = prev === 'over' && out.length > 0;
      if (refs.point) {
        if (dropOver) out.pop();
        point = refs.point;
        changed = true;
        if (trail && out.length) out[out.length - 1] += trail;
        continue;
      }
      const r = spot();
      if (r) {
        if (dropOver) out.pop();
        const before = out.length ? bare(out[out.length - 1]) : '';
        const lead = GO_VERBS.test(before) ? 'to ' : PREPS.test(before) ? '' : 'near ';
        out.push(`${lead}${r.label}${trail}`);
        used = r;
        changed = true;
        continue;
      }
    }

    out.push(raw);
  }
  return { text: out.join(' '), point, used, changed };
}
