import type { Project } from '../../core/types';

// Repairs for how speech recognisers write spoken commands, applied before the parsers read them:
// hesitation words ("uh", "um"), amounts said as words ("two metres", "forty five degrees"), tags spelled
// out letter by letter ("em four" for M4) or run into the amount ("M490" for "M4 90"), only when that tag
// exists, and sound-alikes of the app's own commands ("shoe traffic", "go too site", "play a die").

const HESITATION = /^(uh+|um+|uhm+|erm+|er+|hmm+|mm+|ah+|eh+)$/i;
const PUNCT = /[,.!?;:]+$/;

/** Drop hesitation words wherever they fall, keeping the punctuation that followed them on the word before. */
export function dropFillers(text: string): string {
  const out: string[] = [];
  for (const w of text.trim().split(/\s+/).filter(Boolean)) {
    if (HESITATION.test(w.replace(PUNCT, ''))) continue;
    out.push(w);
  }
  return out.join(' ')
    .replace(/(^|[\s,])(?:you know|i mean),?(?=\s|$)/gi, '$1')
    .replace(/\blike,?\s+(?=(rotate|move|place|put|show|go|turn|remove|delete|add|play|open|enter|switch|zoom|shift)\b)/gi, '')
    .replace(/^[\s,.;:]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// ---------------------------------------------------------------- amounts

const ONES: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const NUM_WORD = `(?:${[...Object.keys(TENS), ...Object.keys(ONES), 'hundred', 'a', 'an', 'and', 'half'].join('|')})`;
const UNIT = '(?:m|metres?|meters?|cm|centimetres?|centimeters?|degrees?|deg)';
const AMOUNT = new RegExp(`\\b(${NUM_WORD}(?:[\\s-]+${NUM_WORD})*)\\s+(${UNIT})\\b`, 'gi');

/** "forty five" -> 45, "one and a half" -> 1.5, "half a" -> 0.5, "a" -> 1; undefined when it is not one number. */
export function wordsToNumber(phrase: string): number | undefined {
  let s = phrase.toLowerCase().split(/[\s-]+/).filter(Boolean).join(' ');
  if (!s) return undefined;
  if (s === 'a' || s === 'an') return 1;
  if (s === 'half' || s === 'half a' || s === 'half an') return 0.5;
  let half = 0;
  if (/ and (a )?half$/.test(s)) { half = 0.5; s = s.replace(/ and (a )?half$/, ''); }
  let w = s.split(' ');
  if (w[0] === 'a' || w[0] === 'an') { if (w.length === 1) return 1 + half; w = w.slice(1); }
  let i = 0;
  const below100 = (): number | undefined => {
    if (w[i] in TENS) {
      let v = TENS[w[i++]];
      if (i < w.length && ONES[w[i]] > 0 && ONES[w[i]] < 10) v += ONES[w[i++]];
      return v;
    }
    if (w[i] in ONES) return ONES[w[i++]];
    return undefined;
  };
  let v = below100();
  if (v === undefined && w[i] === 'hundred') v = 1;
  if (v === undefined) return undefined;
  if (w[i] === 'hundred') {
    i++;
    v *= 100;
    if (w[i] === 'and') i++;
    if (i < w.length) { const r = below100(); if (r === undefined) return undefined; v += r; }
  }
  return i === w.length ? v + half : undefined;
}

/** Amounts said as words before a unit become digits: "two metres" -> "2 metres", "ninety degrees" -> "90 degrees". */
export function numerals(text: string): string {
  return text.replace(AMOUNT, (whole, words: string, unit: string) => {
    // Only the number words right before the unit, not a leading article ("move it a metre" keeps "a" -> 1).
    const parts = words.split(/[\s-]+/);
    for (let k = 0; k < parts.length; k++) {
      const n = wordsToNumber(parts.slice(k).join(' '));
      if (n !== undefined) return `${[...parts.slice(0, k), String(n)].join(' ')} ${unit}`;
    }
    return whole;
  });
}

// ---------------------------------------------------------------- spelled tags

const LETTER: Record<string, string> = {
  ay: 'a', bee: 'b', be: 'b', see: 'c', sea: 'c', cee: 'c', dee: 'd', ef: 'f', eff: 'f', gee: 'g', aitch: 'h', jay: 'j', kay: 'k',
  el: 'l', ell: 'l', em: 'm', en: 'n', pea: 'p', pee: 'p', cue: 'q', ar: 'r', es: 's', ess: 's', tea: 't', tee: 't', vee: 'v',
  ex: 'x', zed: 'z', zee: 'z',
};
const DIGIT: Record<string, string> = { ...Object.fromEntries(Object.entries(ONES).map(([k, v]) => [k, String(v)])), for: '4', oh: '0' };
const UNIT_WORD = /^(m|metres?|meters?|cm|centimetres?|centimeters?|x|times|degrees?)$/;

const bareTok = (w: string) => w.toLowerCase().replace(/[^a-z0-9åäö]/g, '');
const letterOf = (w: string, first: boolean): string | undefined => {
  if (/^[a-z]$/.test(w)) return w;
  if (LETTER[w]) return LETTER[w];
  // "tc one", "ndt": a short run of letters, only as the start of a tag.
  if (first && /^[a-z]{2,3}$/.test(w)) return w;
  return undefined;
};
const digitOf = (w: string) => (/^\d{1,3}$/.test(w) ? w : DIGIT[w]);

/**
 * Tags spelled out by the recogniser joined back into the tag: "em four" -> "M4", "tee see one" -> "TC1",
 * "n d t" -> "NDT". Only tags that exist in the layout are formed, longest first.
 */
export function joinTags(text: string, project: Pick<Project, 'items'>): string {
  const labels = new Map<string, string>();
  for (const it of project.items) if (it.label && /^[A-Za-z]{1,3}\d{0,3}$/.test(it.label)) labels.set(it.label.toLowerCase(), it.label);
  if (!labels.size) return text;
  const toks = text.split(/\s+/).filter(Boolean);
  const words = toks.map(bareTok);
  const out: string[] = [];
  for (let i = 0; i < toks.length; i++) {
    let best: { end: number; label: string } | null = null;
    // Spans of two or more tokens only: a tag already written as one word needs no repair.
    const consider = (cand: string, end: number) => {
      const hit = labels.get(cand);
      if (!hit || end - i < 2) return;
      if (end < words.length && UNIT_WORD.test(words[end])) return; // "a 5 m": an amount, not tag A5
      if (!best || end > best.end) best = { end, label: hit };
    };
    let letters = '';
    for (let j = i; j < Math.min(toks.length, i + 3); j++) {
      const l = letterOf(words[j], j === i);
      if (!l || (j > i && l.length > 1)) break;
      letters += l;
      consider(letters, j + 1);
      let digits = '';
      for (let k = j + 1; k < Math.min(toks.length, j + 4); k++) {
        const d = digitOf(words[k]);
        if (!d) break;
        digits += d;
        consider(letters + digits, k + 1);
      }
    }
    const b = best as { end: number; label: string } | null;
    if (b) {
      out.push(b.label + (toks[b.end - 1].match(PUNCT)?.[0] ?? ''));
      i = b.end - 1;
    } else out.push(unglue(toks[i], labels));
  }
  return out.join(' ');
}

/** "Rotate M490": the recogniser ran the tag into the amount. Split after the longest tag that exists. */
function unglue(tok: string, labels: Map<string, string>): string {
  const w = bareTok(tok);
  if (!/^[a-z]{1,3}\d{2,6}$/.test(w) || labels.has(w)) return tok;
  for (let k = w.length - 1; k > 1; k--) {
    const head = w.slice(0, k), rest = w.slice(k);
    if (labels.has(head) && /^[1-9]\d*$/.test(rest)) return `${labels.get(head)} ${rest}${tok.match(PUNCT)?.[0] ?? ''}`;
  }
  return tok;
}

// ---------------------------------------------------------------- sound-alikes

const SLIPS: [RegExp, string][] = [
  [/^shoe\b/i, 'show'],
  [/^(go|fly|jump|take me|back) (too|two)\b/i, '$1 to'],
  [/^((?:go|come|head|take me|bring me|fly)(?: back)? to|back to) (?:the )?side[.!?]*$/i, '$1 the site'],
  [/\b(play|run|simulate) (a|the) (die|dye|data)\b/i, '$1 $2 day'],
  [/\b(three|3) d\b/i, '3d'],
  [/\b(two|2) d\b/i, '2d'],
  [/\bplan few\b/i, 'plan view'],
  [/\bwork bench\b/i, 'workbench'],
];

export function fixSlips(text: string): string {
  let t = text;
  for (const [re, to] of SLIPS) t = t.replace(re, to);
  return t;
}

/** "Turn it around" means half a turn. */
const AROUND = /^((?:turn|rotate|spin|flip)\b.*?)\s+around[.!?]*$/i;

/** All repairs that need no layout: hesitations, sound-alikes, amounts. */
export function cleanSpeech(text: string): string {
  const t = numerals(fixSlips(dropFillers(text)));
  return t.replace(AROUND, '$1 180 degrees');
}

/** Every repair, tags included (they need the layout's tags). */
export function repairSpeech(text: string, project: Pick<Project, 'items'>): string {
  return joinTags(cleanSpeech(text), project);
}
