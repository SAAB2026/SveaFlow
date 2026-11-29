import type { AssetDef, Id, Item, Opening, Project, ViewMode, Zone } from '../core/types';
import { CATALOG } from '../catalog/catalog';
import { parseSite, siteExamples } from './siteParse';

// Deterministic command parser: plain English (and common Swedish words) to a layout intent.
// It never guesses geometry; the planner decides where things can go.

export type TargetRef =
  | { kind: 'item'; id: Id; name: string }
  | { kind: 'zone'; id: Id; name: string }
  | { kind: 'opening'; id: Id; name: string };

export type Intent =
  | {
      kind: 'place';
      assetId: Id;
      assetName: string;
      /** Footprint override from the text, e.g. "a 15 m jig" or "6 x 3.5 m". */
      size?: { w: number; d: number };
      target?: TargetRef;
      /** "in Zone 4": stay inside the target zone instead of near it. */
      within?: boolean;
      keepCorridor: boolean;
      minCorridor?: number;
    }
  | { kind: 'move'; itemId: Id; target?: TargetRef }
  | { kind: 'rotate'; itemId: Id; angle: number }
  | { kind: 'align'; itemIds: Id[] }
  | { kind: 'delete'; itemIds: Id[] }
  | { kind: 'duplicate'; itemIds: Id[] }
  /** Line up and evenly space items, turned to face the nearest aisle. Without ids the planner uses the selection. */
  | { kind: 'tidy'; itemIds?: Id[]; zoneId?: Id }
  | { kind: 'optimiseFlow'; flowId?: Id }
  | { kind: 'checkCorridor'; zoneId?: Id }
  | { kind: 'sitePlace'; template: string; noun: string; target?: SiteTarget }
  | { kind: 'siteMove'; buildingId: Id; target?: SiteTarget }
  | { kind: 'siteRotate'; buildingId: Id; face?: SiteTarget; angle?: number }
  | { kind: 'siteShorten'; flowIds: Id[]; label: string }
  | { kind: 'siteCrossings' }
  | { kind: 'unknown'; text: string; reason: string; suggestions: string[]; site?: boolean };

/** Something on the site a building can go near or face. */
export type SiteTarget = { kind: 'building' | 'element'; id: Id; name: string } | { kind: 'road'; name: string };

export type IntentKind = Intent['kind'];

// ---------------------------------------------------------------- text helpers

export function norm(text: string): string {
  return text
    .toLowerCase()
    .replace(/(\d),(\d)/g, '$1.$2')
    .replace(/[×✕]/g, ' x ')
    .replace(/[-–—_/]/g, ' ')
    .replace(/[^a-z0-9åäöé.\s]/g, ' ')
    .replace(/\.(?!\d)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const STOP = new Set(['a', 'an', 'the', 'one', 'new', 'another', 'some', 'my', 'our', 'en', 'ett', 'den', 'det', 'nya', 'of', 'to', 'and', 'och', 'please', 'it', 'there', 'here']);
const tokens = (s: string) => norm(s).split(' ').filter(t => t && !STOP.has(t));
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordRe = (w: string) => new RegExp(`(^|[^a-z0-9åäö])${esc(w)}(?=$|[^a-z0-9åäö])`);

/** Assets the assistant may place: imported library first, then the catalog. */
export function knownAssets(project: Project): AssetDef[] {
  const seen = new Set(project.library.map(a => a.id));
  return [...project.library, ...CATALOG.filter(a => !seen.has(a.id) && a.category !== 'generic' && a.id !== 'person')];
}

// Longest phrase wins, so "sub-assembly jig" beats "assembly jig" beats "jig".
const ASSET_ALIASES: [string, Id][] = ([
  ['sub assembly jig', 'jig-small'], ['subassembly jig', 'jig-small'], ['small jig', 'jig-small'], ['sub assembly fixture', 'jig-small'], ['liten fixtur', 'jig-small'], ['delmonteringsfixtur', 'jig-small'],
  ['assembly jig', 'jig-fuselage'], ['fuselage jig', 'jig-fuselage'], ['section jig', 'jig-fuselage'], ['large jig', 'jig-fuselage'], ['big jig', 'jig-fuselage'], ['monteringsfixtur', 'jig-fuselage'], ['fixtur', 'jig-fuselage'], ['jig', 'jig-fuselage'],
  ['wing jig', 'jig-wing'], ['wing panel jig', 'jig-wing'],
  ['robot cell', 'robot'], ['robot arm', 'robot'], ['robotcell', 'robot'], ['robot', 'robot'],
  ['cnc mill', 'cnc-mill'], ['cnc', 'cnc-mill'], ['milling machine', 'cnc-mill'], ['mill', 'cnc-mill'], ['fräs', 'cnc-mill'],
  ['lathe', 'lathe'], ['svarv', 'lathe'],
  ['workbench', 'bench'], ['work bench', 'bench'], ['arbetsbänk', 'bench'], ['bench', 'bench'], ['bänk', 'bench'],
  ['assembly table', 'assembly-table'], ['monteringsbord', 'assembly-table'],
  ['welding table', 'welding-table'], ['svetsbord', 'welding-table'],
  ['qc table', 'qc-table'], ['inspection table', 'qc-table'], ['quality control table', 'qc-table'],
  ['storage rack', 'rack'], ['pallet rack', 'rack'], ['rack', 'rack'], ['shelf', 'rack'], ['hylla', 'rack'], ['pallställ', 'rack'],
  ['parts rack', 'parts-rack'],
  ['pallet', 'pallet'], ['pall', 'pallet'],
  ['cabinet', 'cabinet'], ['skåp', 'cabinet'],
  ['tool trolley', 'trolley'], ['trolley', 'trolley'], ['vagn', 'trolley'], ['tool cart', 'tool-cart'],
  ['pillar drill', 'drill'], ['drill', 'drill'], ['borr', 'drill'], ['pelarborr', 'drill'],
  ['band saw', 'bandsaw'], ['bandsaw', 'bandsaw'], ['saw', 'bandsaw'], ['såg', 'bandsaw'], ['bandsåg', 'bandsaw'],
  ['press brake', 'press-brake'], ['kantpress', 'press-brake'],
  ['hydraulic press', 'press'], ['press', 'press'],
  ['parts washer', 'washer'], ['washer', 'washer'], ['tvätt', 'washer'],
  ['compressor', 'compressor'], ['kompressor', 'compressor'],
  ['air tank', 'tank'], ['tank', 'tank'],
  ['welder', 'welder'], ['svets', 'welder'],
  ['desk', 'desk'], ['skrivbord', 'desk'],
  ['work platform', 'work-platform'], ['platform', 'work-platform'],
  ['forklift', 'forklift'], ['truck', 'forklift'],
  ['agv', 'agv'],
  ['bin', 'bin'],
] as [string, Id][]).sort((a, b) => b[0].length - a[0].length);

/** Every phrase that names an asset: its catalogue name and the aliases that lead to it. */
export function assetPhrases(assetId: Id, project: Project): string[] {
  const a = knownAssets(project).find(x => x.id === assetId);
  return [...(a ? [norm(a.name)] : []), ...ASSET_ALIASES.filter(([, id]) => id === assetId).map(([alias]) => alias)];
}

export function resolveAsset(phrase: string, project: Project): AssetDef | undefined {
  const t = norm(phrase);
  const assets = knownAssets(project);
  // Imported assets by name first: these are the user's own models.
  for (const a of project.library) if (t.includes(norm(a.name))) return a;
  for (const [alias, id] of ASSET_ALIASES) {
    if (!wordRe(alias).test(t)) continue;
    const a = assets.find(x => x.id === id);
    if (a) return a;
  }
  const tk = tokens(t).filter(w => !/^\d/.test(w) && w !== 'm' && w !== 'x');
  let best: { a: AssetDef; s: number } | undefined;
  for (const a of assets) {
    const words = new Set([...tokens(a.name), a.category, ...tokens(a.id)]);
    const s = tk.filter(w => words.has(w) || (w.length > 3 && [...words].some(x => x.startsWith(w.slice(0, 4))))).length;
    if (s > 0 && (!best || s > best.s)) best = { a, s };
  }
  return best?.a;
}

// ---------------------------------------------------------------- targets

const findLabels = (text: string, items: Item[]): Item[] => {
  const t = norm(text);
  const hits: { item: Item; at: number }[] = [];
  for (const it of items) {
    if (!it.label) continue;
    const m = wordRe(norm(it.label)).exec(t);
    if (m) hits.push({ item: it, at: m.index });
  }
  return hits.sort((a, b) => a.at - b.at).map(h => h.item);
};

const ZONE_WORDS: [RegExp, (z: Zone) => boolean][] = [
  [/stor(age|e)|förråd|lager|verktygsförråd/, z => z.kind === 'storage' || /stor|förråd|lager/i.test(z.name)],
  [/load|lastning|dispatch|shipping|goods in|inleverans/, z => z.kind === 'loading' || /load|lastning/i.test(z.name)],
  [/weld|svets|sheet metal|plåt/, z => /weld|svets/i.test(z.name)],
  [/machin|bearbetning/, z => /machin|bearbetning/i.test(z.name)],
  [/assembl|montering|service/, z => /assembl|montering/i.test(z.name)],
  [/office|staff|kontor|personal/, z => /office|staff|kontor/i.test(z.name)],
  [/compress|tryckluft|\bair\b/, z => /compress|air|tryckluft/i.test(z.name)],
  [/corridor|aisle|gangway|korridor|gång/, z => z.kind === 'corridor'],
];

const OPEN: [RegExp, Opening['kind']][] = [[/gate|port\b|portar/, 'gate'], [/emergency|exit|nödutgång/, 'emergency'], [/door|dörr/, 'door']];

/** The words an item answers to: its tag and the words of its name. */
export const itemWords = (it: Item): string[] => [...(it.label ? [norm(it.label)] : []), ...norm(it.name).split(' ').filter(Boolean)];

/** A word of a request that names this target: its tag or name, or the word for its kind ("storage" for the tool store). */
export function namesTarget(word: string, target: TargetRef, project: Project): boolean {
  if (target.kind === 'item') {
    const it = project.items.find(i => i.id === target.id);
    return !!it && itemWords(it).includes(word);
  }
  if (target.kind === 'zone') {
    const z = project.zones.find(x => x.id === target.id);
    return !!z && (norm(z.name).split(' ').includes(word) || ZONE_WORDS.some(([re, pred]) => re.test(word) && pred(z)));
  }
  const o = project.hall.openings.find(x => x.id === target.id);
  return !!o && (norm(o.name).split(' ').includes(word) || OPEN.some(([re, kind]) => kind === o.kind && re.test(word)));
}

function itemByName(t: string, items: Item[]): { item: Item; s: number } | undefined {
  const tk = tokens(t).filter(w => w.length > 2);
  let best: { item: Item; s: number } | undefined;
  for (const it of items) {
    const words = tokens(it.name);
    const s = tk.filter(w => words.some(x => x === w || (w.length > 3 && x.startsWith(w.slice(0, 4))))).length;
    if (s > 0 && (!best || s > best.s)) best = { item: it, s };
  }
  return best;
}

export function resolveTarget(phrase: string, project: Project): TargetRef | undefined {
  const t = norm(phrase);
  if (!t) return undefined;
  const lab = findLabels(t, project.items)[0];
  if (lab) return { kind: 'item', id: lab.id, name: lab.label };

  const zn = /\bzon(?:e)?\s*(\d+)/.exec(t);
  if (zn) {
    const z = project.zones.find(z => new RegExp(`^zon(e)?\\s*${zn[1]}\\b`, 'i').test(z.name));
    if (z) return { kind: 'zone', id: z.id, name: z.name };
  }
  for (const z of project.zones) if (norm(z.name) && t.includes(norm(z.name))) return { kind: 'zone', id: z.id, name: z.name };

  const byName = itemByName(t, project.items);
  if (byName && byName.s >= 2) return { kind: 'item', id: byName.item.id, name: byName.item.label || byName.item.name };

  for (const [re, pred] of ZONE_WORDS) {
    if (!re.test(t)) continue;
    const z = project.zones.find(pred);
    if (z) return { kind: 'zone', id: z.id, name: z.name };
  }
  for (const [re, kind] of OPEN) {
    if (!re.test(t)) continue;
    const o = project.hall.openings.find(o => o.kind === kind && (kind !== 'door' || tokens(o.name).some(w => t.includes(w) && w !== 'door'))) ?? project.hall.openings.find(o => o.kind === kind);
    if (o) return { kind: 'opening', id: o.id, name: o.name };
  }
  let bestZone: { z: Zone; s: number } | undefined;
  const tk = tokens(t).filter(w => w.length > 2 && w !== 'zone');
  for (const z of project.zones) {
    const words = tokens(z.name);
    const s = tk.filter(w => words.includes(w)).length;
    if (s > 0 && (!bestZone || s > bestZone.s)) bestZone = { z, s };
  }
  if (bestZone) return { kind: 'zone', id: bestZone.z.id, name: bestZone.z.name };
  if (byName) return { kind: 'item', id: byName.item.id, name: byName.item.label || byName.item.name };
  return undefined;
}

// ---------------------------------------------------------------- verbs

const VERBS: [IntentKind, RegExp][] = [
  ['place', /\b(add|place|fit|put|insert|install|position|lägg till|lägg|placera|sätt in|sätt|ställ|passa in)\b/],
  ['move', /\b(move|shift|relocate|flytta)\b/],
  ['rotate', /\b(rotate|turn|spin|rotera|vrid|vänd)\b/],
  ['align', /\b(align|line up|straighten|justera|rikta|linjera)\b/],
  ['delete', /\b(delete|remove|ta bort|radera)\b/],
  ['duplicate', /\b(duplicate|copy|clone|kopiera|duplicera)\b/],
  ['tidy', /\b(tidy|neaten|clean up|organi[sz]e|arrange|space evenly|evenly space|städa|ordna)\b/],
  ['optimiseFlow', /\b(shorten|shorter|optimi[sz]e|improve|minimi[sz]e|reduce|förkorta|korta|kortare|optimera|förbättra)\b/],
  ['checkCorridor', /\b(check|what|which|whats|is anything|vad|vilka|kontrollera)\b|block/],
];

const CONNECT = /\b(next to|close to|beside|alongside|near|nearby|by|towards|toward|bredvid|intill|nära|vid|mot)\b/;
const INSIDE = /\b(in|inside|within|into|inuti|inom)\b/;
const CONSTRAINT_TAIL = /\b(without|while|keeping|keep|but|so that|utan|behåll|och behåll)\b.*$/;

function examples(project: Project): string[] {
  const machines = project.items.filter(i => i.label && /^[A-Z]+\d+$/.test(i.label));
  const a = machines[3] ?? machines[0], b = machines[2] ?? machines[1];
  const out = ['Fit a sub-assembly jig near storage without reducing the corridor'];
  if (a && b) out.push(`Move ${a.label} next to ${b.label}`);
  out.push('Shorten the flow', 'What blocks the corridor?');
  return out;
}

const unknown = (text: string, project: Project, reason: string, suggestions?: string[]): Intent => ({
  kind: 'unknown', text, reason, suggestions: suggestions ?? examples(project),
});

// ---------------------------------------------------------------- parse

/** Site commands first (in the site view, or when the text names buildings), then equipment commands. */
export function parseCommand(text: string, project: Project, opts: { view?: ViewMode } = {}): Intent {
  const site = parseSite(text, project, opts.view);
  if (site) return site;
  const res = parseBuildingCommand(text, project);
  if (res.kind === 'unknown' && (opts.view === 'site' || opts.view === 'world') && project.buildings?.length) {
    return { ...res, reason: 'Name a building, route or crossings.', suggestions: siteExamples(project), site: true };
  }
  return res;
}

export function parseBuildingCommand(text: string, project: Project): Intent {
  const raw = text.trim();
  const t = norm(raw);
  if (!t) return unknown(raw, project, 'Describe a change, for example one of these.');

  let kind: IntentKind | undefined, at = Infinity, verbEnd = 0;
  for (const [k, re] of VERBS) {
    const m = re.exec(t);
    if (m && m.index < at) { kind = k; at = m.index; verbEnd = m.index + m[0].length; }
  }
  // Bare nouns: "corridor", "flow".
  if (!kind && /corridor|aisle|korridor/.test(t)) kind = 'checkCorridor';
  if (!kind && /\bflow|flöde/.test(t)) kind = 'optimiseFlow';
  if (kind === 'optimiseFlow' && !/flow|flöde|travel|transport|distance|walk|route/.test(t)) {
    kind = /corridor|aisle|korridor/.test(t) ? 'checkCorridor' : undefined;
  }
  if (kind === 'checkCorridor' && /\bflow|flöde/.test(t) && !/corridor|aisle|korridor|block/.test(t)) kind = 'optimiseFlow';

  const rest = t.slice(verbEnd).trim();
  const items = project.items;

  switch (kind) {
    case 'place': {
      let minCorridor: number | undefined;
      const keep = /(?:keep|behåll|at least|minst)[a-zåäö\s]*?(\d+(?:\.\d+)?)\s*m\b/.exec(t) ?? /(\d+(?:\.\d+)?)\s*m\s*(?:corridor|aisle|korridor)/.exec(t);
      let body = rest;
      if (keep) { minCorridor = parseFloat(keep[1]); body = body.replace(keep[0], ' '); }
      const keepCorridor = true; // corridors are always protected; the phrase only changes the wording
      body = body.replace(CONSTRAINT_TAIL, '').trim();

      let size: { w: number; d: number } | undefined;
      const two = /(\d+(?:\.\d+)?)\s*(?:m\s*)?(?:x|by|gånger)\s*(\d+(?:\.\d+)?)\s*m?\b/.exec(body);
      const one = /(\d+(?:\.\d+)?)\s*(?:m|metre|meter|metres|meters)\b/.exec(body);
      if (two) body = body.replace(two[0], ' ');
      else if (one) body = body.replace(one[0], ' ');

      let assetPart = body, targetPart = '', within = false;
      const c = CONNECT.exec(body), i = INSIDE.exec(body);
      const split = c && (!i || c.index <= i.index) ? c : i;
      if (split) {
        assetPart = body.slice(0, split.index);
        targetPart = body.slice(split.index + split[0].length);
        within = split === i;
      }
      const asset = resolveAsset(assetPart, project) ?? (split ? undefined : resolveAsset(body, project));
      if (!asset) {
        const names = knownAssets(project).filter(a => ['jig', 'bench', 'robot', 'machine'].includes(a.category)).slice(0, 3);
        return unknown(raw, project, 'I could not tell which equipment to place.', names.map(a => `Fit a ${a.name.toLowerCase()}${targetPart ? ` near ${targetPart.trim()}` : ''}`));
      }
      if (two) size = { w: parseFloat(two[1]), d: parseFloat(two[2]) };
      else if (one) size = { w: parseFloat(one[1]), d: asset.size.d };
      const target = targetPart ? resolveTarget(targetPart, project) : undefined;
      if (targetPart.trim() && !target) {
        return unknown(raw, project, `I could not find "${targetPart.trim()}" in this layout.`, [
          `Fit a ${asset.name.toLowerCase()}`,
          ...project.zones.filter(z => z.kind !== 'corridor').slice(0, 2).map(z => `Fit a ${asset.name.toLowerCase()} near ${z.name}`),
        ]);
      }
      return { kind: 'place', assetId: asset.id, assetName: asset.name, size, target, within: within && target?.kind === 'zone', keepCorridor, minCorridor };
    }

    case 'move': {
      const c = CONNECT.exec(rest) ?? /\b(to)\b/.exec(rest);
      const subj = c ? rest.slice(0, c.index) : rest;
      const obj = c ? rest.slice(c.index + c[0].length) : '';
      const item = findLabels(subj, items)[0] ?? itemByName(subj, items)?.item;
      if (!item) return unknown(raw, project, 'Which item should move? Use its tag, for example M4.', examples(project).slice(1, 2));
      const target = obj ? resolveTarget(obj, { ...project, items: items.filter(x => x.id !== item.id) }) : undefined;
      if (obj.trim() && !target) return unknown(raw, project, `I could not find "${obj.trim()}" in this layout.`, [`Move ${item.label}`]);
      return { kind: 'move', itemId: item.id, target };
    }

    case 'rotate': {
      const item = findLabels(rest, items)[0] ?? itemByName(rest, items)?.item;
      if (!item) return unknown(raw, project, 'Which item should turn? Use its tag, for example M4.');
      const n = /(\d+)\s*(?:°|deg|degrees|grader)?/.exec(rest.replace(norm(item.label), ' '));
      let angle = n ? parseInt(n[1], 10) : 90;
      // norm() drops the minus sign: read it from the raw text ("-90", "minus 90").
      if (n && new RegExp(`(?:minus|negative|[-−])\\s*${n[1]}\\b`, 'i').test(raw)) angle = -angle;
      if (/clockwise|medurs/.test(rest) && !/counter|anti|moturs/.test(rest)) angle = -Math.abs(angle);
      return { kind: 'rotate', itemId: item.id, angle };
    }

    case 'align': {
      const found = findLabels(rest, items);
      // "Line up these" without tags means the selection.
      if (found.length < 2 && /\b(these|them|selected|selection|this|room|all)\b/.test(rest)) return { kind: 'tidy' };
      if (found.length < 2) return unknown(raw, project, 'Name at least two items to align, for example "Align A2 A3 A5".');
      return { kind: 'align', itemIds: found.map(i => i.id) };
    }

    case 'duplicate': {
      const found = findLabels(rest, items);
      const item = found[0] ?? itemByName(rest, items)?.item;
      if (!item) return unknown(raw, project, 'Which item should be copied? Use its tag, for example A2.');
      return { kind: 'duplicate', itemIds: found.length ? found.map(i => i.id) : [item.id] };
    }

    case 'tidy': {
      const found = findLabels(rest, items);
      if (found.length >= 2) return { kind: 'tidy', itemIds: found.map(i => i.id) };
      const bare = rest.replace(/\b(the|this|these|selected|selection|them|up|room|area|items?|please)\b/g, ' ').trim();
      const named = bare ? resolveTarget(bare, project) : undefined;
      return { kind: 'tidy', zoneId: named?.kind === 'zone' ? named.id : undefined };
    }

    case 'delete': {
      const found = findLabels(rest, items);
      if (!found.length) return unknown(raw, project, 'Which item should go? Use its tag, for example P3.');
      return { kind: 'delete', itemIds: found.map(i => i.id) };
    }

    case 'optimiseFlow': {
      let flowId: Id | undefined;
      for (const f of project.flows) {
        const words = tokens(f.name).filter(w => w.length > 3);
        if (words.some(w => t.includes(w))) { flowId = f.id; break; }
      }
      if (!project.flows.length) return unknown(raw, project, 'This layout has no material flows yet.');
      return { kind: 'optimiseFlow', flowId };
    }

    case 'checkCorridor': {
      const corridors = project.zones.filter(z => z.kind === 'corridor');
      if (!corridors.length) return unknown(raw, project, 'This layout has no corridor zone to check.');
      const named = corridors.find(z => tokens(z.name).some(w => w.length > 3 && w !== 'corridor' && t.includes(w)));
      return { kind: 'checkCorridor', zoneId: named?.id };
    }
  }
  return unknown(raw, project, 'I can place, move, rotate, copy, tidy or remove equipment, shorten flows and check corridors.');
}
