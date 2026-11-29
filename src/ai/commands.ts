import type { Mover, Project, SiteFlow, SiteStop, ViewMode } from '../core/types';
import type { LensId } from '../render/look/lensStore';
import { indexPlaces, rank, score, type Place } from '../nav/place';
import { PRESETS } from '../data/presets';
import { allPlaces } from '../ui/flow/places';
import { moverMeta } from '../ui/flow/meta';
import { routeSite } from '../analysis/siteRoute';
import { norm } from './parse';
import type { Check, PlanProposal, PlanResult } from './planner';

// App commands typed into the Ask bar: navigation, views, lenses, the day simulation, sun and climate,
// presets, flows, exports, versions and theme. Deterministic and instant; layout edits stay with parse.ts.

export type ExportKind = 'step' | 'sitePdf' | 'siteSvg' | 'planPdf' | 'planPng' | 'glb' | 'csv' | 'json' | 'link';
export type EnvKind = 'sun' | 'wind' | 'solar' | 'climate';

export type AppCommand =
  | { kind: 'goto'; place: Place }
  | { kind: 'view'; view: 'plan' | 'orbit' | 'walk' | 'front' }
  | { kind: 'lens'; lens: LensId }
  | { kind: 'sim'; run: 'play' | 'stop'; demand?: 1 | 2 | 3; extraShift?: boolean }
  | { kind: 'env'; overlay: EnvKind | null; hour?: number; minute?: number; month?: number }
  | { kind: 'presets'; id?: string }
  | { kind: 'flows'; on: boolean }
  | { kind: 'route'; mover: Mover; from?: SiteStop; to?: SiteStop }
  | { kind: 'export'; what: ExportKind }
  | { kind: 'version'; act: 'save' | 'compare' | 'open' }
  | { kind: 'theme'; theme: 'light' | 'dark' }
  | { kind: 'xray' }
  | { kind: 'undo' }
  | { kind: 'redo' }
  | { kind: 'present' }
  | { kind: 'importDrawing' }
  | { kind: 'newBuilding' };

export interface CommandContext { view?: ViewMode; theme?: 'light' | 'dark' }

const atSite = (v?: ViewMode) => v === 'site' || v === 'world';

// ---------------------------------------------------------------- text

const LEAD = /^(please |can you |could you |would you |i want to |i d like to |id like to |let me |lets |let s |now |just )+/;
const FILLER = new Set(['the', 'a', 'an', 'to', 'me', 'us', 'of', 'please', 'my', 'our', 'this', 'that', 'into', 'over', 'on', 'for']);
const clean = (t: string) => t.replace(LEAD, '').replace(/\s+please$/, '').trim();
const strip = (t: string) => t.split(' ').filter(w => w && !FILLER.has(w)).join(' ');

const MONTHS: [RegExp, number][] = [
  [/\b(january|januari|jan)\b/, 0], [/\b(february|februari|feb)\b/, 1], [/\b(march|mars|mar)\b/, 2], [/\b(april|apr)\b/, 3],
  [/\bin (may|maj)\b|\bmaj\b/, 4], [/\b(june|juni|jun|midsummer|summer solstice|midsommar)\b/, 5], [/\b(july|juli|jul)\b/, 6],
  [/\b(august|augusti|aug)\b/, 7], [/\b(september|sept|sep)\b/, 8], [/\b(october|oktober|oct|okt)\b/, 9],
  [/\b(november|nov)\b/, 10], [/\b(december|dec|midwinter|winter solstice)\b/, 11],
  [/\bsummer\b/, 6], [/\bwinter\b/, 0], [/\bspring\b/, 3], [/\b(autumn|fall)\b/, 9],
];

function clock(t: string): { hour: number; minute: number } | undefined {
  if (/\b(noon|midday|lunch)\b/.test(t)) return { hour: 12, minute: 0 };
  if (/\bmidnight\b/.test(t)) return { hour: 0, minute: 0 };
  const m = /\b(?:at |kl )?(\d{1,2})(?:[.\s](\d{2}))?\s*(am|pm|o clock|h)?\b(?!\s*(?:m\b|x\b|%))/.exec(t.replace(/\b(19|20)\d{2}\b/g, ' '));
  if (m) {
    let hour = parseInt(m[1], 10);
    const minute = m[2] ? Math.min(59, parseInt(m[2], 10)) : 0;
    if (m[3] === 'pm' && hour < 12) hour += 12;
    if (m[3] === 'am' && hour === 12) hour = 0;
    if (hour <= 24) return { hour: hour % 24, minute };
  }
  if (/\b(sunrise|dawn)\b/.test(t)) return { hour: 6, minute: 0 };
  if (/\bmorning\b/.test(t)) return { hour: 8, minute: 0 };
  if (/\bafternoon\b/.test(t)) return { hour: 15, minute: 0 };
  if (/\b(evening|sunset|dusk)\b/.test(t)) return { hour: 18, minute: 0 };
  return undefined;
}

const month = (t: string) => MONTHS.find(([re]) => re.test(t))?.[1];

// ---------------------------------------------------------------- places

/** Places a jump can land on: everything the jump palette reaches, minus its own command rows. */
export const jumpPlaces = (p: Project) => indexPlaces(p).filter(x => x.kind !== 'command');

function findPlace(q: string, p: Project, min = 300): Place | undefined {
  const query = strip(q);
  if (!query) return undefined;
  const places = jumpPlaces(p);
  const top = rank(query, places, 1)[0];
  return top && score(query, top) >= min ? top : undefined;
}

// ---------------------------------------------------------------- site routes

const MOVER_WORDS: [RegExp, Mover][] = [
  [/\b(truck|lorry|lastbil|delivery|deliveries)\b/, 'truck'], [/\b(forklift|truck fork|gaffeltruck)\b/, 'forklift'],
  [/\b(agv|robot cart)\b/, 'agv'], [/\b(tugger|train|tug)\b/, 'tugger'],
  [/\b(walk|walking|person|people|staff|pedestrian|foot)\b/, 'person'], [/\b(aircraft|plane|jet|tow)\b/, 'aircraft'],
];

function findStop(phrase: string, p: Project, mover: Mover): SiteStop | undefined {
  // Numbers stay: "dock 3" must not land on Dock 1.
  const words = strip(phrase).split(' ').filter(w => w.length > 1 || /^\d$/.test(w));
  if (!words.length) return undefined;
  let best: { stop: SiteStop; s: number; usable: boolean } | undefined;
  for (const pl of allPlaces(p, mover)) {
    const label = norm(pl.label);
    const lw = label.split(' ');
    let s = 0;
    for (const w of words) if (lw.some(x => x === w || (w.length > 3 && x.startsWith(w.slice(0, 4))))) s++;
    if (!s) continue;
    // "the gate" means the site gate; a building's own gate needs the building named.
    if (pl.group === 'Site') s += 0.3;
    const better = !best || s > best.s || (s === best.s && pl.usable && !best.usable);
    if (better) best = { stop: pl.stop, s, usable: pl.usable };
  }
  return best && best.s >= Math.min(words.length, 1) ? best.stop : undefined;
}

function parseRoute(t: string, p: Project): AppCommand | null {
  if (!/\b(route|path|trip|lane)\b/.test(t) || !/\b(add|new|create|make|draw|set up)\b/.test(t)) return null;
  const mover = MOVER_WORDS.find(([re]) => re.test(t))?.[1] ?? 'truck';
  const m = /\bfrom (.+?) to (.+)$/.exec(t) ?? /\bbetween (.+?) and (.+)$/.exec(t);
  if (!m) return { kind: 'route', mover };
  return { kind: 'route', mover, from: findStop(m[1], p, mover), to: findStop(m[2], p, mover) };
}

let routeSeq = 0;

/** A new site route as a previewable proposal, routed and checked like the ones in the Flow panel. */
export function proposeRoute(cmd: Extract<AppCommand, { kind: 'route' }>, p: Project): PlanResult {
  if (!cmd.from || !cmd.to) return { proposals: [], site: true };
  const meta = moverMeta(cmd.mover);
  const flow: SiteFlow = {
    id: `sf_ask_${Date.now().toString(36)}_${(routeSeq++).toString(36)}`,
    name: `${cmd.from.label ?? 'Start'} → ${cmd.to.label ?? 'End'}`,
    mover: cmd.mover, color: meta.color, tripsPerDay: cmd.mover === 'person' ? 30 : 12,
    stops: [cmd.from, cmd.to],
  };
  const r = routeSite({ ...p, site: { ...p.site, flows: [flow] } })[0];
  const checks: Check[] = [];
  if (!r || r.blocked) checks.push({ status: 'fail', text: 'No way through' });
  else if (r.status === 'tight') checks.push({ status: 'warn', text: 'Leaves paved ground' });
  else checks.push({ status: 'pass', text: 'Clear' });
  if (r && !r.blocked) checks.push({ status: 'pass', text: `${Math.round(r.length)} m` });
  const feasible = !checks.some(c => c.status === 'fail');
  const pr: PlanProposal = {
    id: flow.id, title: `${meta.label}: ${flow.name}`, ops: [{ t: 'setSite', site: { ...p.site, flows: [...p.site.flows, flow] } }],
    ghostItems: [], score: feasible ? 80 : 0, facts: checks.map(c => c.text), checks, feasible, focusIds: [], scale: 'site', openPanel: 'flow',
  };
  return { proposals: [pr], site: true };
}

// ---------------------------------------------------------------- parse

const GENERIC = new Set(['plant', 'parts', 'test', 'flight', 'assembly', 'hangar']);

/** The preset a "load …" request names: its id, or a distinctive word of its name. */
function presetIn(t: string): string | undefined {
  for (const pr of PRESETS) {
    const words = [pr.id, ...norm(pr.name).split(' ').filter(w => w.length > 3 && !GENERIC.has(w))];
    if (words.some(w => new RegExp(`\\b${w}`).test(t))) return pr.id;
  }
  return undefined;
}

function parseExport(t: string, view?: ViewMode): ExportKind | undefined {
  const verb = /\b(export|download|save as|get|give me|make|create|print)\b/.test(t);
  const short = t.split(' ').length <= 4;
  if (!verb && !short) return undefined;
  if (/\b(step|stp|cad model|cad file)\b/.test(t)) return 'step';
  if (/\bsvg\b/.test(t)) return 'siteSvg';
  if (/\bpdf\b/.test(t)) return /\bsite\b/.test(t) || (atSite(view) && !/\b(hall|building|floor)\b/.test(t)) ? 'sitePdf' : 'planPdf';
  if (/\b(glb|gltf|3d model|3d file)\b/.test(t)) return 'glb';
  if (/\b(png|image|picture|screenshot)\b/.test(t) && verb) return 'planPng';
  if (/\b(csv|equipment list|schedule|bill of materials|bom)\b/.test(t)) return 'csv';
  if (/\b(json|project file)\b/.test(t)) return 'json';
  if (/\b(copy|share) (a )?link\b|^share$|^link$/.test(t)) return 'link';
  return undefined;
}

const VIEW_RE = /^(?:switch to |go to |show |open |change to |enter |start |use )?(?:the )?(plan|top|2d|top down|overhead|3d|orbit|perspective|walk|walking|first person|operator|front|elevation|side)(?: view| mode| around| through)?$/;

const LENS_RE: [RegExp, LensId][] = [
  [/^(?:show |switch to |use |turn on )?(?:the )?(traffic|heat ?map|heat|congestion|busy areas?|flow lens)(?: lens| view| map)?$/, 'flow'],
  [/^(?:show |switch to |use |turn on )?(?:the )?(safety|escape routes?|exits|evacuation|egress)(?: lens| view| map)?$/, 'safety'],
  [/^(?:show |switch to |use |turn on )?(?:the )?(blueprint|drawing style|technical)(?: lens| view| mode| look)?$/, 'blueprint'],
  [/^(?:show |switch to |use |turn on )?(?:the )?(status|conflicts|problems|issues)(?: lens| view| map)$|^status lens$/, 'status'],
  [/^(?:switch to |use |back to )?(?:the )?(normal|default|plain|no) (lens|view|look|colou?rs)$/, 'normal'],
];

/** An app command for the text, or null when the text is a layout request (or not understood). */
export function parseAppCommand(text: string, project: Project, ctx: CommandContext = {}): AppCommand | null {
  const t = clean(norm(text));
  if (!t) return null;

  if (/^(undo|undo that|undo last|go back one step|ångra)$/.test(t)) return { kind: 'undo' };
  if (/^(redo|redo that|gör om)$/.test(t)) return { kind: 'redo' };

  // Theme
  if (/\b(dark|night) (mode|theme)\b|^dark$|^(go|switch to|turn on) dark\b|\bmörkt läge\b/.test(t)) return { kind: 'theme', theme: 'dark' };
  if (/\b(light|day) (mode|theme)\b|^light$|^(go|switch to|turn on) light\b|\bljust läge\b/.test(t)) return { kind: 'theme', theme: 'light' };
  if (/^(toggle|switch|change) (the )?theme$/.test(t)) return { kind: 'theme', theme: ctx.theme === 'dark' ? 'light' : 'dark' };

  if (/^(x ?ray|toggle x ?ray|see through( walls)?|xray mode|x ray mode)$/.test(t)) return { kind: 'xray' };

  // Site routes before exports and places ("add a truck route from the gate to the dock").
  const route = parseRoute(t, project);
  if (route) return route;

  // Imports and exports
  if (/\bimport\b/.test(t) && /\b(drawing|plan|pdf|image|dwg|dxf|underlay|sketch|blueprint)\b/.test(t)) return { kind: 'importDrawing' };
  const ex = parseExport(t, ctx.view);
  if (ex) return { kind: 'export', what: ex };

  // Versions
  if (/\b(save|snapshot|keep|store|spara)\b.*\b(version|snapshot|variant|state)\b|^(save|snapshot)( it| this)?$/.test(t)) return { kind: 'version', act: 'save' };
  if (/\bcompare\b|\bjämför\b|\bdiff\b/.test(t)) return { kind: 'version', act: 'compare' };
  if (/^(show |open )?(the )?(versions?|history|saved versions)$/.test(t)) return { kind: 'version', act: 'open' };

  // Presets
  if (/^(load|try|switch to|start from|start with)\b/.test(t) || /\b(preset|example)\b/.test(t)) {
    const id = presetIn(t);
    if (id) return { kind: 'presets', id };
  }
  if (/^(show |open |browse )?(the )?(presets?|examples?|gallery|templates?|sample sites?)$/.test(t)) return { kind: 'presets' };

  // Day simulation
  const demand: 1 | 2 | 3 | undefined = /\b(triple|three times|3 ?x|x ?3|trippel)\b/.test(t) ? 3
    : /\b(double|twice|two times|2 ?x|x ?2|dubbel)\b/.test(t) ? 2
    : /\b(normal|base|usual|single) demand\b/.test(t) ? 1 : undefined;
  const extraShift = /\b(two shifts|extra shift|second shift|double shift|2 shifts)\b/.test(t) || undefined;
  if (/\b(stop|end|close|hide|exit|turn off|pause|quit)\b.*\b(day|sim|simulation|shift|reel|clock)\b/.test(t)) return { kind: 'sim', run: 'stop' };
  if (/\b(play|run|simulate|start|watch|replay)\b.*\b(day|shift|simulation|sim|reel|demand)\b|^(simulate|simulation|day simulation|play)$/.test(t)
    || (demand && /\bdemand\b/.test(t)) || (extraShift && !/\b(add|place|move)\b/.test(t))) {
    return { kind: 'sim', run: 'play', demand: /\bdemand\b/.test(t) ? demand : undefined, extraShift };
  }

  // Sun and climate
  const envWord: EnvKind | undefined = /\b(sun|sunlight|shadows?|shade|daylight|sol|skugga)\b/.test(t) ? 'sun'
    : /\b(wind|winds|breeze|vind)\b/.test(t) ? 'wind'
    : /\b(solar|pv|photovoltaic|solar panels?|solceller)\b|\broofs?\b/.test(t) ? 'solar'
    : /\b(climate|weather|temperature|rain|rainfall|snow|klimat|väder)\b/.test(t) ? 'climate' : undefined;
  if (envWord && !/\b(add|place|fit|move|put)\b/.test(t)) {
    if (/\b(hide|off|stop|remove|clear|no)\b/.test(t)) return { kind: 'env', overlay: null };
    const c = envWord === 'sun' ? clock(t) : undefined;
    return { kind: 'env', overlay: envWord, hour: c?.hour, minute: c?.minute, month: envWord === 'sun' ? month(t) : undefined };
  }

  // Flows
  if (/^(show|display|turn on|see|open|view|animate|play)?\s*(the )?(all )?(material )?(flows?|routes?|flow panel|processes)( panel)?$/.test(t)) return { kind: 'flows', on: true };
  if (/^(hide|turn off|close|stop)\s*(the )?(all )?(material )?(flows?|routes?|flow panel)( panel)?$/.test(t)) return { kind: 'flows', on: false };

  // Lenses and views
  for (const [re, lens] of LENS_RE) if (re.test(t)) return { kind: 'lens', lens };
  const v = VIEW_RE.exec(t);
  if (v) {
    const w = v[1];
    const view = /plan|top|2d|overhead/.test(w) ? 'plan' : /walk|first|operator/.test(w) ? 'walk' : /front|elevation|side/.test(w) ? 'front' : 'orbit';
    return { kind: 'view', view };
  }
  if (/^(present|presentation|start (the )?tour|tour|slideshow|present (this|it|the layout))$/.test(t)) return { kind: 'present' };
  if (/^(add |create |new |make )(a )?(new )?(building|hall)$/.test(t)) return { kind: 'newBuilding' };

  // Navigation
  const places = jumpPlaces(project);
  const world = places.find(x => x.kind === 'world'), site = places.find(x => x.kind === 'site');
  if (world && /\b(globe|earth|world( map| view)?|map view)\b/.test(t) && t.split(' ').length <= 5) return { kind: 'goto', place: world };
  if (site && (/^(go )?back( to (the )?(site|overview|compound|yard|outside))?$/.test(t) || /\b(back to|return to|zoom out to) (the )?(site|overview|compound)\b/.test(t)
    || /^(show |open |go to )?(the )?(whole )?(site|overview|compound|site view|site plan)$/.test(t) || /^(leave|exit) (the )?(building|hall)$/.test(t))) {
    return { kind: 'goto', place: site };
  }
  const nav = /^(go to|go into|jump to|fly to|fly over to|take me to|bring me to|show me|show|open|find|where is|where s|wheres|zoom to|zoom in on|focus on|focus|frame|enter|visit|navigate to|look at|select|gå till|visa)\s+(.+)$/.exec(t);
  if (nav) {
    const place = findPlace(nav[2], project);
    if (place) return { kind: 'goto', place };
    return null;
  }
  // A bare name or tag: "M4", "assembly hall".
  if (t.split(' ').length <= 4) {
    const place = findPlace(t, project, 700);
    if (place) return { kind: 'goto', place };
  }
  return null;
}

// ---------------------------------------------------------------- suggestions

/** One row under the input: a command phrase to run, or a place to jump to. */
export interface Suggestion { key: string; label: string; hint: string; icon: string; phrase: string; place?: Place }

interface Entry { label: string; phrase: string; icon: string; hint: string; keywords: string; site?: boolean; hall?: boolean }

function entries(p: Project, ctx: CommandContext): Entry[] {
  const site = atSite(ctx.view);
  const list: Entry[] = [
    { label: 'Plan view', phrase: 'Plan view', icon: 'plan', hint: 'View', keywords: '2d top drawing overhead' },
    { label: '3D view', phrase: '3D', icon: 'orbit', hint: 'View', keywords: 'orbit perspective three' },
    { label: 'Walk', phrase: 'Walk', icon: 'walk', hint: 'View', keywords: 'first person operator stroll' },
    { label: 'Front view', phrase: 'Front view', icon: 'orbit', hint: 'View', keywords: 'elevation side facade' },
    { label: 'Back to site', phrase: 'Back to the site', icon: 'site', hint: 'Go', keywords: 'overview compound outside leave' },
    { label: 'Globe', phrase: 'Open the globe', icon: 'world', hint: 'Go', keywords: 'world earth map location' },
    { label: 'Show traffic', phrase: 'Show traffic', icon: 'lens', hint: 'Lens', keywords: 'heat busy congestion flow lens' },
    { label: 'Safety view', phrase: 'Safety view', icon: 'lens', hint: 'Lens', keywords: 'exits escape evacuation egress' },
    { label: 'Blueprint', phrase: 'Blueprint', icon: 'lens', hint: 'Lens', keywords: 'drawing technical lines look' },
    { label: 'Status lens', phrase: 'Status lens', icon: 'lens', hint: 'Lens', keywords: 'conflicts problems issues' },
    { label: 'Normal view', phrase: 'Normal view', icon: 'lens', hint: 'Lens', keywords: 'default plain clear look' },
    { label: 'Play a day', phrase: 'Play a day', icon: 'sim', hint: 'Simulate', keywords: 'simulate run shift time reel start' },
    { label: 'Run at double demand', phrase: 'Run at double demand', icon: 'sim', hint: 'Simulate', keywords: 'simulate twice 2x busy' },
    { label: 'Run at triple demand', phrase: 'Run at triple demand', icon: 'sim', hint: 'Simulate', keywords: 'simulate three 3x peak' },
    { label: 'Run two shifts', phrase: 'Run two shifts', icon: 'sim', hint: 'Simulate', keywords: 'simulate extra second shift' },
    { label: 'Stop day', phrase: 'Stop the day', icon: 'sim', hint: 'Simulate', keywords: 'end close simulation reel' },
    { label: 'Sun at 8 in December', phrase: 'Show the sun at 8 in December', icon: 'sun', hint: 'Sun', keywords: 'shadow light winter morning daylight' },
    { label: 'Sun at noon in June', phrase: 'Show the sun at noon in June', icon: 'sun', hint: 'Sun', keywords: 'shadow light summer midsummer daylight' },
    { label: 'Wind', phrase: 'Wind', icon: 'wind', hint: 'Climate', keywords: 'breeze rose direction weather' },
    { label: 'Solar roofs', phrase: 'Solar roofs', icon: 'sun', hint: 'Climate', keywords: 'pv panels energy roof photovoltaic' },
    { label: 'Climate', phrase: 'Climate', icon: 'wind', hint: 'Climate', keywords: 'weather temperature rain snow' },
    { label: 'Open presets', phrase: 'Open presets', icon: 'presets', hint: 'Presets', keywords: 'examples gallery templates sample' },
    ...PRESETS.map(pr => ({ label: `Load ${pr.name}`, phrase: `Load ${pr.name}`, icon: 'presets', hint: 'Preset', keywords: `${pr.id} ${pr.tagline} example open` })),
    { label: 'Show flows', phrase: 'Show flows', icon: 'flow', hint: 'Flows', keywords: 'routes material process animate panel' },
    { label: 'Hide flows', phrase: 'Hide flows', icon: 'flow', hint: 'Flows', keywords: 'routes off' },
    { label: 'New truck route', phrase: 'Add a truck route', icon: 'flow', hint: 'Flows', keywords: 'add route path delivery lorry forklift walk' },
    { label: 'Tidy this room', phrase: 'Tidy this room', icon: 'tidy', hint: 'Edit', keywords: 'line up arrange neaten organise space evenly face aisle', hall: true },
    { label: 'Export STEP', phrase: 'Export STEP', icon: 'export', hint: 'Export', keywords: 'cad download model stp' },
    site
      ? { label: 'Site plan PDF', phrase: 'Site plan PDF', icon: 'export', hint: 'Export', keywords: 'print download drawing' }
      : { label: 'Plan PDF', phrase: 'Plan PDF', icon: 'export', hint: 'Export', keywords: 'print download drawing' },
    { label: 'Site plan SVG', phrase: 'Export SVG', icon: 'export', hint: 'Export', keywords: 'vector drawing download', site: true },
    { label: '3D model (GLB)', phrase: 'Export GLB', icon: 'export', hint: 'Export', keywords: '3d download gltf model' },
    { label: 'Equipment list', phrase: 'Export equipment list', icon: 'export', hint: 'Export', keywords: 'csv schedule bom download', hall: true },
    { label: 'Project file', phrase: 'Download project file', icon: 'export', hint: 'Export', keywords: 'json save backup' },
    { label: 'Copy link', phrase: 'Copy link', icon: 'export', hint: 'Share', keywords: 'share url send' },
    { label: 'Save a version', phrase: 'Save a version', icon: 'version', hint: 'Versions', keywords: 'snapshot keep store variant' },
    { label: 'Compare versions', phrase: 'Compare with the last version', icon: 'version', hint: 'Versions', keywords: 'diff before after history' },
    ctx.theme === 'dark'
      ? { label: 'Light mode', phrase: 'Light mode', icon: 'theme', hint: 'Theme', keywords: 'day bright theme light night dark' }
      : { label: 'Dark mode', phrase: 'Dark mode', icon: 'theme', hint: 'Theme', keywords: 'night theme dim dark light' },
    { label: 'X-ray', phrase: 'X-ray', icon: 'xray', hint: 'View', keywords: 'see through walls transparent' },
    { label: 'Present', phrase: 'Present', icon: 'present', hint: 'Tour', keywords: 'tour slideshow show' },
    { label: 'Import drawing', phrase: 'Import drawing', icon: 'import', hint: 'Import', keywords: 'pdf image underlay plan dwg' },
    { label: 'New building', phrase: 'New building', icon: 'add', hint: 'Site', keywords: 'add hall template' },
    { label: 'Undo', phrase: 'Undo', icon: 'undo', hint: 'Edit', keywords: 'back revert' },
  ];
  void p;
  return list.filter(e => !(e.site && !site) && !(e.hall && site));
}

function candidates(p: Project, ctx: CommandContext): { place: Place; s?: Suggestion }[] {
  const cmds = entries(p, ctx).map((e, k): { place: Place; s: Suggestion } => ({
    place: { kind: 'command', id: `ask:${k}`, label: e.label, path: '', icon: e.icon, keywords: e.keywords },
    s: { key: `c:${e.label}`, label: e.label, hint: '', icon: e.icon, phrase: e.phrase },
  }));
  const places = jumpPlaces(p).filter(x => x.kind !== 'world' && x.kind !== 'site').map(place => ({ place }));
  return [...cmds, ...places];
}

const toSuggestion = (c: { place: Place; s?: Suggestion }): Suggestion => c.s ?? {
  key: `p:${c.place.kind}:${c.place.buildingId ?? ''}:${c.place.id}`,
  label: c.place.label,
  hint: c.place.path,
  icon: c.place.kind === 'item' ? 'item' : c.place.kind === 'room' ? 'room' : c.place.kind === 'version' ? 'version' : 'building',
  phrase: `Go to ${c.place.label}`,
  place: c.place,
};

/** Live suggestions for the text typed so far: the best matching commands and places. */
export function suggest(text: string, p: Project, ctx: CommandContext = {}, n = 5): Suggestion[] {
  const q = strip(clean(norm(text)).replace(/^(go to|show me|show|open|find|jump to|take me to)\s+/, ''));
  if (!q) return [];
  const all = candidates(p, ctx);
  const byPlace = new Map(all.map(c => [c.place, c]));
  const hits = rank(q, all.map(c => c.place), 12).map(pl => ({ pl, s: score(q, pl) }));
  // Real matches (name, word, path or keyword) first; loose letter matches only when nothing else fits.
  const strong = hits.filter(h => h.s >= 240);
  const keep = (strong.length ? strong : hits.filter(h => h.s >= 150)).slice(0, n);
  if (keep.length) return keep.map(h => toSuggestion(byPlace.get(h.pl)!));
  return q.includes(' ') ? closest(text, p, ctx, n) : [];
}

const VAGUE = new Set(['are', 'is', 'was', 'where', 'there', 'make', 'want', 'can', 'you', 'how', 'what', 'with', 'and', 'get', 'put', 'see', 'show', 'more', 'some', 'nicer', 'better', 'please', 'all']);

/** A word scoring this much starts a word of a place's name or tag; less is a path or letters inside a word. */
const WORD_START = 560;
/** Words that ask for a preset: only then may a suggestion replace the project. */
const ASKS_PRESET = /\b(preset|presets|example|examples|template|templates|sample|gallery|load)\b/;

/**
 * The nearest commands and places for text nothing understood. A place counts only when a word starts a word of its
 * name ("hall" finds "Assembly hall", not "Kit marshalling"); presets, which replace the project, only when asked for.
 */
export function closest(text: string, p: Project, ctx: CommandContext = {}, n = 3): Suggestion[] {
  const t = strip(clean(norm(text)));
  const words = t.split(' ').filter(w => w.length > 2 && !VAGUE.has(w));
  if (!words.length) return [];
  // Commands carry chosen synonyms, so a keyword hit counts for them; a place must match by the start of a word.
  const wordScore = (w: string, pl: Place) => {
    const v = Math.max(score(w, pl), w.length > 4 && w.endsWith('s') ? score(w.slice(0, -1), pl) : 0);
    return v >= (pl.kind === 'command' ? 240 : WORD_START) ? v : 0;
  };
  const presets = ASKS_PRESET.test(t);
  const scored = candidates(p, ctx).filter(c => presets || c.s?.icon !== 'presets')
    .map(c => ({ c, s: words.reduce((sum, w) => sum + wordScore(w, c.place), 0) })).filter(x => x.s > 0);
  scored.sort((a, b) => b.s - a.s);
  return scored.slice(0, n).map(x => toSuggestion(x.c));
}
