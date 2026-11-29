import type { Building, Id, Mover, Project, SiteElement, ViewMode } from '../core/types';
import { resolvedBuildings } from '../core/site';
import { norm, type Intent, type SiteTarget } from './parse';

// Site-scale commands: buildings, site gates, parking, roads and the routes between them.
// Returns null when the text is not about the site, so the building-level parser takes over.

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const has = (t: string, w: string) => new RegExp(`(^|[^a-z0-9åäö])${esc(w)}(?=$|[^a-z0-9åäö])`).test(t);

/** Building words: template for a new one, kinds that match an existing one. */
const KINDS: { re: RegExp; template: string; kinds: Building['kind'][]; noun: string }[] = [
  { re: /\bhangar/, template: 'hangar', kinds: ['hangar'], noun: 'hangar' },
  { re: /\bpaint(?:ing)?(?: ?(?:shop|hall|building))?\b|surface shop|spray shop|målning|lackering/, template: 'paint', kinds: ['paint'], noun: 'paint shop' },
  { re: /\bwarehouse|lagerbyggnad|\bstorehouse/, template: 'warehouse', kinds: ['warehouse'], noun: 'warehouse' },
  { re: /\boffices?\b|kontor|staff building/, template: 'office', kinds: ['office'], noun: 'office' },
  { re: /\bassembly(?: hall| building)?\b|monteringshall/, template: 'assembly', kinds: ['assembly'], noun: 'assembly hall' },
  { re: /\b(?:machining |mechanical )?workshop|verkstad/, template: 'machining', kinds: ['workshop'], noun: 'workshop' },
  { re: /\bcomposites?\b/, template: 'blank', kinds: ['composite'], noun: 'composite shop' },
  { re: /\b(?:empty |new )?(?:hall|building|byggnad)\b/, template: 'blank', kinds: ['utility'], noun: 'building' },
];

/** Words that only make sense at the site scale, used outside the site view. */
const STRONG = /\bhangar|warehouse|paint ?shop|truck|crossings?\b|\broad\b|building|byggnad|parking/;

const MOVERS: [RegExp, Mover][] = [
  [/\btrucks?\b|lorr(?:y|ies)|lastbil/, 'truck'],
  [/forklift|gaffeltruck/, 'forklift'],
  [/\bagvs?\b/, 'agv'],
  [/tugger|tåg/, 'tugger'],
  [/\bwalk|people|staff|pedestrian|shift change|gång/, 'person'],
  [/aircraft|plane|flygplan/, 'aircraft'],
];

const CONNECT = /\b(next to|close to|beside|alongside|near|nearby|by|towards|toward|at|bredvid|intill|nära|vid)\b/;

function templateIn(t: string): (typeof KINDS)[number] | undefined {
  let best: { k: (typeof KINDS)[number]; at: number } | undefined;
  for (const k of KINDS) {
    const m = k.re.exec(t);
    if (m && (!best || m.index < best.at)) best = { k, at: m.index };
  }
  return best?.k;
}

/** Words that may stand between the verb and the building it adds: "a new", "another big empty", "a 30 x 20 m". */
const LEAD_IN = /^(?:(?:should|would|could|can|shall|do|does|to|i|we|you|me|us|a|an|the|another|new|second|third|one|more|extra|small|smaller|big|bigger|large|larger|wide|empty|en|ett|ny|nytt|\d+(?:\.\d+)?|m|x|by|metres?|meters?)\s+)*/;

/** The kind's word is the first thing after the verb, so the request adds that building. */
function objectIs(k: (typeof KINDS)[number], afterVerb: string): boolean {
  const rest = afterVerb.trim().replace(LEAD_IN, '');
  const m = k.re.exec(rest);
  return !!m && m.index === 0;
}

/** An existing building named in the phrase: full name first, then its kind. */
export function resolveBuilding(phrase: string, p: Project): Building | undefined {
  const t = norm(phrase);
  if (!t) return undefined;
  const all = resolvedBuildings(p);
  const named = all
    .map(b => ({ b, n: norm(b.name) }))
    .filter(x => x.n && t.includes(x.n))
    .sort((a, b) => b.n.length - a.n.length)[0];
  if (named) return named.b;
  const k = templateIn(t);
  if (!k) return undefined;
  return all.find(b => k.kinds.includes(b.kind)) ?? all.find(b => k.re.test(norm(b.name)));
}

const ELEMENT_WORDS: [RegExp, SiteElement['kind']][] = [
  [/\bgate\b|grind|infart/, 'gate'],
  [/parking|parkering/, 'parking'],
  [/\bdocks?\b|lastkaj/, 'dock'],
  [/\byard\b|gård/, 'yard'],
  [/runway|bana/, 'runway'],
  [/taxiway/, 'taxiway'],
  [/\bapron\b/, 'apron'],
];

/** A building, a named site element, or "the road". */
export function resolveSiteTarget(phrase: string, p: Project, excludeId?: Id): SiteTarget | undefined {
  const t = norm(phrase);
  if (!t) return undefined;
  const els = p.site.elements
    .filter(e => e.name && e.kind !== 'tree' && e.kind !== 'lawn' && e.kind !== 'fence')
    .map(e => ({ e, n: norm(e.name!) }))
    .filter(x => x.n.length > 2 && has(t, x.n))
    .sort((a, b) => b.n.length - a.n.length);
  const all = resolvedBuildings(p).filter(x => x.id !== excludeId);
  const full = all.map(b => ({ b, n: norm(b.name) })).filter(x => x.n && t.includes(x.n)).sort((a, b) => b.n.length - a.n.length)[0];
  // "Truck yard" beats "truck"; "Aircraft assembly hall" beats "assembly".
  if (els[0] && els[0].n.includes(' ') && (!full || els[0].n.length > full.n.length)) return { kind: 'element', id: els[0].e.id, name: els[0].e.name! };
  if (full) return { kind: 'building', id: full.b.id, name: full.b.name };
  const k = templateIn(t);
  const byKind = k && (all.find(b => k.kinds.includes(b.kind)) ?? all.find(b => k.re.test(norm(b.name))));
  if (byKind) return { kind: 'building', id: byKind.id, name: byKind.name };
  if (els[0]) return { kind: 'element', id: els[0].e.id, name: els[0].e.name! };
  if (/\broads?\b|street|väg/.test(t) && p.site.elements.some(e => e.kind === 'road')) return { kind: 'road', name: 'the road' };
  for (const [re, kind] of ELEMENT_WORDS) {
    if (!re.test(t)) continue;
    const e = p.site.elements.find(x => x.kind === kind);
    if (e) return { kind: 'element', id: e.id, name: e.name ?? kind };
  }
  return undefined;
}

const article = (w: string) => (/^[aeiou]/.test(w) ? `an ${w}` : `a ${w}`);

/** Site examples that refer to things this site actually has. */
export function siteExamples(p: Project): string[] {
  const out: string[] = [];
  const gate = p.site.elements.find(e => e.kind === 'gate');
  const parking = p.site.elements.find(e => e.kind === 'parking');
  out.push(`Add an office${gate ? ' near the gate' : parking ? ' near parking' : ''}`);
  const kinds = new Set(p.buildings.map(b => b.kind));
  out.push(kinds.has('paint') && kinds.has('assembly') ? 'Move the paint shop next to assembly' : 'Where should a new hangar go?');
  if (p.site.flows.some(f => f.mover === 'truck')) out.push('Shorten the truck route');
  else if (p.site.flows.length) out.push('Fix the crossings');
  return out;
}

const unknown = (text: string, p: Project, reason: string, suggestions?: string[]): Intent =>
  ({ kind: 'unknown', text, reason, suggestions: suggestions ?? siteExamples(p), site: true });

export function parseSite(text: string, p: Project, view?: ViewMode): Intent | null {
  const raw = text.trim();
  const t = norm(raw);
  if (!t || !p.buildings?.length) return null;
  const atSite = view === 'site' || view === 'world';
  if (!atSite && !STRONG.test(t)) return null;

  // Crossings between vehicles and people.
  if (/crossings?\b|korsning|conflicts? between|pedestrian conflict/.test(t)) {
    if (!p.site.flows.length) return unknown(raw, p, 'This site has no routes yet.');
    return { kind: 'siteCrossings' };
  }

  // Shorter routes.
  if (/\b(shorten|shorter|reduce|cut|optimi[sz]e|minimi[sz]e|improve|förkorta|kortare|korta)\b/.test(t)
    && /route|truck|lorr|forklift|agv|tugger|traffic|driv|transport|trip|walk|rutt|körning/.test(t)) {
    const movers = MOVERS.filter(([re]) => re.test(t)).map(([, m]) => m);
    let flows = p.site.flows.filter(f => movers.includes(f.mover));
    if (!flows.length) flows = p.site.flows.filter(f => norm(f.name).split(' ').some(w => w.length > 3 && has(t, w)));
    if (!flows.length && !movers.length) flows = p.site.flows.filter(f => f.mover !== 'person');
    if (!flows.length) return unknown(raw, p, movers.length ? `No ${movers[0]} route on this site.` : 'This site has no routes yet.');
    const label = movers.length === 1 ? (movers[0] === 'person' ? 'walk' : `${movers[0]} route`) : flows.length === 1 ? flows[0].name.toLowerCase() : 'routes';
    return { kind: 'siteShorten', flowIds: flows.map(f => f.id), label };
  }

  // Turn a building, optionally to face something.
  if (/\b(turn|rotate|spin|face|vrid|vänd|rotera)\b/.test(t)) {
    const face = /\b(?:to )?fac(?:e|ing)\b\s*(.*)$/.exec(t) ?? /\btowards?\b\s*(.*)$/.exec(t);
    const subj = face ? t.slice(0, face.index) : t;
    const b = resolveBuilding(subj, p);
    if (!b) return null; // equipment inside the active building
    let target: SiteTarget | undefined;
    if (face) {
      target = resolveSiteTarget(face[1], p, b.id);
      if (!target) return unknown(raw, p, `No "${face[1].trim()}" on this site.`, [`Turn the ${b.name.toLowerCase()} to face the road`]);
    }
    const n = /(-?\d+)\s*(?:deg|degrees|grader)?/.exec(subj);
    let angle = n ? parseInt(n[1], 10) : undefined;
    if (angle !== undefined && /clockwise|medurs/.test(t) && !/counter|anti|moturs/.test(t)) angle = -Math.abs(angle);
    return { kind: 'siteRotate', buildingId: b.id, face: target, angle };
  }

  // Move a building.
  if (/\b(move|shift|relocate|flytta)\b/.test(t)) {
    const rest = t.replace(/^.*?\b(move|shift|relocate|flytta)\b/, '');
    const c = CONNECT.exec(rest) ?? /\b(to)\b/.exec(rest);
    const subj = c ? rest.slice(0, c.index) : rest;
    const obj = c ? rest.slice(c.index + c[0].length) : '';
    const b = resolveBuilding(subj, p);
    if (!b) return null; // equipment inside the active building
    const target = obj.trim() ? resolveSiteTarget(obj, p, b.id) : undefined;
    if (obj.trim() && !target) return unknown(raw, p, `No "${obj.trim()}" on this site.`, [`Move the ${b.name.toLowerCase()}`]);
    return { kind: 'siteMove', buildingId: b.id, target };
  }

  // Add a building, or ask where one should go.
  const verb = /\b(add|place|put|build|fit|insert|new|where|bygg|lägg|placera)\b/.exec(t);
  if (verb) {
    const c = CONNECT.exec(t);
    const subj = c ? t.slice(0, c.index) : t;
    const obj = c ? t.slice(c.index + c[0].length) : '';
    const k = templateIn(subj);
    // The building is what is added: "put a jet on the office roof" adds a jet, not an office.
    if (!k || !objectIs(k, t.slice(verb.index + verb[0].length))) return null;
    // "add a hall" in a building means a zone, not a new building: only at the site or with a clear building word.
    if (!atSite && k.template === 'blank' && !/building|byggnad/.test(subj)) return null;
    const target = obj.trim() ? resolveSiteTarget(obj, p) : undefined;
    if (obj.trim() && !target) {
      const els = p.site.elements.filter(e => e.kind === 'gate' || e.kind === 'parking');
      return unknown(raw, p, `No "${obj.trim()}" on this site.`, [`Add ${article(k.noun)}`, ...els.slice(0, 2).map(e => `Add ${article(k.noun)} near ${e.name ?? e.kind}`)]);
    }
    return { kind: 'sitePlace', template: k.template, noun: k.noun, target };
  }

  return null;
}
