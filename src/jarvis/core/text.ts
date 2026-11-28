import { norm } from '../../ai/parse';

// Text helpers for spoken requests: wake words, question form, and splitting "do X and then Y".

const WAKE = /^\s*(?:(?:hey|hi|ok|okay|yo)[\s,]+)?(?:pilot|jarvis)\b[\s,.!:;?-]*/i;

/** Drop a leading wake word ("Pilot, plan view" -> "plan view"), repeated if the recogniser doubled it. */
export function stripWake(text: string): string {
  let t = text.trim();
  for (let k = 0; k < 2 && WAKE.test(t); k++) t = t.replace(WAKE, '').trim();
  return t;
}

const POLITE = /^(please |can you |could you |would you |will you |i want to |i d like to |id like to |let s |lets |now |just |go ahead and )+/;

/** Lower-case words with polite lead-ins removed, for matching. */
export const plain = (text: string) => norm(text).replace(POLITE, '').replace(/\s+please$/, '').trim();

const QUESTION = /^(what|whats|which|why|how|hows|when|who|whose|is|are|was|were|does|did|should|shall|tell me|explain|any|anything)\b|^(do|have|has|can|could) (you|we|i|they|it|the|this|that|anything|anyone)\b/;

/** A question rather than an order: "what's the score", "should I move M4", "is the corridor clear". */
export const isQuestion = (text: string) => {
  const t = plain(text);
  return QUESTION.test(t) || /\?\s*$/.test(text.trim());
};

const SPLIT = /\s*(?:,\s*(?:and\s+)?then\s+|,\s*and\s+|\s+and\s+then\s+|\s+then\s+|\s+after\s+that\s+|\s+and\s+also\s+|\s+and\s+|;\s*|\.\s+)/i;

/** Candidate parts of a compound request. One part means nothing to split. */
export function splitCompound(text: string): string[] {
  return text.split(SPLIT).map(s => s.trim().replace(/[.!?]+$/, '')).filter(Boolean);
}

/** Natural order for tags: M2 before M10. */
export function naturalCompare(a: string, b: string): number {
  const re = /(\d+|\D+)/g;
  const xa = a.match(re) ?? [], xb = b.match(re) ?? [];
  for (let k = 0; k < Math.min(xa.length, xb.length); k++) {
    const p = xa[k], q = xb[k];
    const np = /^\d/.test(p), nq = /^\d/.test(q);
    if (np && nq) { const d = parseInt(p, 10) - parseInt(q, 10); if (d) return d; continue; }
    if (p !== q) return p < q ? -1 : 1;
  }
  return xa.length - xb.length;
}

/** Keep a spoken line to at most n words. */
export function words(line: string, n = 5): string {
  const w = line.trim().replace(/[.!]+$/, '').split(/\s+/).filter(Boolean);
  return w.length ? `${w.slice(0, n).join(' ')}.` : '';
}

/** "Zone 2 · Welding & sheet metal" -> "Welding and sheet metal". */
export function spokenName(name: string): string {
  const tail = name.includes('·') ? name.split('·').pop()!.trim() : name.trim();
  return tail.replace(/&/g, 'and').replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
}
