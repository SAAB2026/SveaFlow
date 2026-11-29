import type { Id, Project, SiteFlow } from '../core/types';
import { resolvedBuildings } from '../core/site';
import { PRESETS } from '../data/presets';
import type { AppCommand } from './commands';
import { assetPhrases, itemWords, namesTarget, norm, type Intent, type SiteTarget, type TargetRef } from './parse';

// Which words of a request a reading accounts for. A reading is exact only when every word is grammar for that
// kind of command or names something the reading uses. A word left over is a part of the request the reading
// would drop: "put a jet on the office roof" read as "add an office" leaves "jet" and "roof".

/** Says whether a word of the request is accounted for. */
export type Explains = (word: string) => boolean;

const set = (words: string) => new Set(words.split(/\s+/).filter(Boolean));
const inSet = (s: Set<string>): Explains => w => s.has(w);
const split = (text: string) => norm(text).split(' ').filter(Boolean);

/** Words that carry no request of their own. */
const GLUE = set(`a an the to of in on at for by with from into onto over and also too then me us my our your i we you it its
  this that these those them please now just can could would will let lets s d ll want like ok okay thanks thank`);

const MONTHS = `january jan februari february feb march mars mar april apr may maj june juni jun july juli jul august augusti aug
  september sept sep october oktober oct okt november nov december dec summer winter spring autumn fall midsummer midsommar midwinter
  solstice`;

const NAV = set(`go into jump fly take bring show open find where wheres is zoom focus frame enter visit navigate look select gå till visa
  back return leave exit out whole overview compound yard outside site plan view globe earth world map building hall`);

/** Grammar of each app command, from the patterns in commands.ts. */
const APP: Record<AppCommand['kind'], Set<string>> = {
  goto: NAV,
  view: set('switch go show open change enter start use plan top 2d down overhead 3d orbit perspective walk walking first person operator front elevation side view mode around through'),
  lens: set(`show switch use turn back traffic heat heatmap map congestion busy area areas flow lens view safety escape route routes exits
    evacuation egress blueprint drawing style technical mode look status conflicts problems issues normal default plain no colours colors`),
  sim: set(`play run simulate simulation sim start watch replay stop end close hide exit turn off pause quit day shift shifts reel clock
    demand double triple twice two three times 2x 3x x2 x3 2 3 normal base usual single extra second`),
  env: set(`show turn off hide stop remove clear no set sun sunlight shadow shadows shade daylight sol skugga wind winds breeze vind solar pv
    photovoltaic panel panels solceller roof roofs climate weather temperature rain rainfall snow klimat väder overlay o clock am pm h kl
    noon midday lunch midnight sunrise dawn morning afternoon evening sunset dusk ${MONTHS}`),
  presets: set('load try switch start open browse show preset presets example examples gallery template templates sample site sites'),
  flows: set('show display turn off see open view animate play hide close stop all material flow flows route routes panel processes'),
  route: set(`add new create make draw set up route path trip lane between truck lorry lastbil delivery deliveries forklift gaffeltruck agv
    robot cart tugger train tug walk walking person people staff pedestrian foot aircraft plane jet tow`),
  export: set(`export download save as get give make create print step stp cad model file pdf svg png glb gltf 3d image picture screenshot
    csv equipment list schedule bill materials bom json project copy share link site plan hall building floor drawing`),
  version: set('save snapshot keep store spara version versions variant state compare jämför diff last latest previous show open history saved'),
  theme: set('dark night light day mode theme go switch turn toggle change mörkt ljust läge'),
  xray: set('x ray xray toggle see through walls mode'),
  undo: set('undo last go back one step ångra'),
  redo: set('redo gör om'),
  present: set('present presentation start tour slideshow layout'),
  importDrawing: set('import drawing plan pdf image dwg dxf underlay sketch blueprint'),
  newBuilding: set('add create new make building hall'),
};

/** Grammar of equipment edits inside a building, from the verbs and phrases parse.ts reads. */
const LAYOUT = set(`add place fit put insert install position lägg till placera sätt ställ passa move shift relocate flytta rotate turn
  spin rotera vrid vänd align line up straighten justera rikta linjera delete remove take away get rid ta bort radera duplicate copy
  clone kopiera duplicera tidy neaten clean organise organize arrange space spaced evenly städa ordna shorten shorter optimise optimize
  improve minimise minimize reduce förkorta korta kortare optimera förbättra check what which whats is anything vad vilka kontrollera
  block blocks blocking blocked next close beside alongside near nearby towards toward bredvid intill nära vid mot inside within inuti
  inom keep keeping without while but reducing clear free wide open corridor corridors aisle aisles gangway korridor least minimum minst
  behåll utan new another extra second degrees degree deg grader clockwise counter anti counterclockwise anticlockwise medurs moturs m
  metre metres meter meters cm x gånger flow flows flöde travel distance transport walk route items item selected selection room area
  spot floor`);

/** Layout words a placement reads only through the arranger: "along the north wall", "in a row". */
const ARRANGE = set(`along against lining wall side corner end part row line column grid block square straight around surrounding
  circle ring north south east west northeast northwest southeast southwest left right top bottom back front far`);

/** Directions and amounts of a relative move ("move M4 2 m left"). */
const NUDGE = set('move shift nudge slide push bump by towards toward left right up down north south east west forward forwards back backward backwards m metre metres meter meters cm centimetre centimetres centimeter centimeters');

/** Grammar of building-scale site commands, from siteParse.ts. */
const SITE = set(`add place put build fit insert new where should would could go bygg lägg placera move shift relocate flytta turn rotate
  spin face facing towards toward vrid vänd rotera shorten shorter reduce cut optimise optimize minimise minimize improve förkorta
  kortare korta fix crossings crossing korsning conflicts conflict between pedestrian route routes truck trucks lorry lorries lastbil
  forklift gaffeltruck agv agvs tugger tåg walk walks people staff change gång aircraft plane flygplan traffic driving drive transport
  trip trips walking körning rutt next close beside alongside near nearby bredvid intill nära vid side road roads street väg degrees deg
  grader clockwise counter anti medurs moturs empty big small large another building byggnad hall hangar paint painting shop surface
  spray målning lackering warehouse lagerbyggnad storehouse office offices kontor assembly monteringshall machining mechanical workshop
  verkstad composite composites gate parking dock docks yard runway taxiway apron`);

/** Local answers: the score, the bottleneck, the weather and the status. */
const ASK = set(`what whats which how hows is are was were any anything there current layout score scores rating grade good well
  bottleneck bottlenecks busiest slowest utilisation utilization takt weather outdoors outside towing tow gusts gust forecast rain raining
  snow snowing windy wind problems problem issues issue conflicts conflict clash clashes blocked tight wrong status many today tonight
  tomorrow do does have has ready right tell`);

/** The arranger's words, for a placement that carries a layout. */
export const arranged: Explains = w => ARRANGE.has(w);

/** One-letter slips in long words count ("compresor"); a plural or singular form does not, it changes the request. */
function slip(w: string, v: string): boolean {
  if (w.length < 6 || v.length < 6 || Math.abs(w.length - v.length) > 1 || w === `${v}s` || v === `${w}s`) return false;
  let i = 0;
  while (i < w.length && w[i] === v[i]) i++;
  if (w.length === v.length) return w.slice(i + 1) === v.slice(i + 1);
  return w.length > v.length ? w.slice(i + 1) === v.slice(i) : w.slice(i) === v.slice(i + 1);
}

/** Names the reading uses: exact words, or a one-letter slip of a long one. */
export function names(list: string[]): Explains {
  const s = new Set(list.flatMap(split));
  return w => s.has(w) || [...s].some(n => slip(w, n));
}

/** The words of `text` nothing explains. */
export function leftover(text: string, ...explains: Explains[]): string[] {
  return split(text).filter(w => !GLUE.has(w) && !explains.some(e => e(w)));
}

// ---------------------------------------------------------------- app commands

const placeWords = (pl: { label: string; path: string; tag?: string; keywords?: string }) => [pl.label, pl.path, pl.tag ?? '', pl.keywords ?? ''];

/** What an app command accounts for: its grammar and the place, preset or stops it names. */
export function appExplains(cmd: AppCommand): Explains[] {
  const out: Explains[] = [inSet(APP[cmd.kind])];
  if (cmd.kind === 'goto') out.push(names(placeWords(cmd.place)));
  if (cmd.kind === 'presets' && cmd.id) { const pr = PRESETS.find(x => x.id === cmd.id); if (pr) out.push(names([pr.id, pr.name])); }
  if (cmd.kind === 'route') out.push(names([cmd.from?.label ?? '', cmd.to?.label ?? '']));
  // A clock time ("at 9", "12.30") is part of a sun request.
  if (cmd.kind === 'env' && cmd.hour !== undefined) out.push(w => /^\d{1,2}(\.\d{2})?$/.test(w));
  return out;
}

// ---------------------------------------------------------------- layout intents

const itemNames = (ids: Id[], p: Project) => names(ids.flatMap(id => { const it = p.items.find(i => i.id === id); return it ? itemWords(it) : []; }));
const target = (t: TargetRef | undefined, p: Project): Explains => (t ? w => namesTarget(w, t, p) : () => false);
const numbers = (...ns: (number | undefined)[]): Explains => {
  const s = new Set(ns.filter((n): n is number => n !== undefined).map(n => String(Math.abs(n))));
  return w => s.has(w);
};

/** "Minus 90" is read into a negative angle. */
const signed = (angle: number | undefined): Explains => w => (angle ?? 0) < 0 && (w === 'minus' || w === 'negative');

/**
 * The phrases of an asset the request says, whole: "workbench", "storage racks". A request that only shares a
 * looser word with the asset ("two machines" for CNC mills) names none. `plural` when a phrase is said in plural.
 */
export function assetNamed(text: string, assetId: Id, p: Project): { said: string[]; plural: boolean } {
  const padded = ` ${text} `;
  const said: string[] = [];
  let plural = false;
  for (const ph of assetPhrases(assetId, p)) {
    if (padded.includes(` ${ph} `)) said.push(ph);
    for (const form of [`${ph}s`, `${ph}es`]) if (padded.includes(` ${form} `)) { said.push(form); plural = true; }
  }
  return { said, plural };
}

function siteTarget(t: SiteTarget | undefined, p: Project): Explains {
  if (!t || t.kind === 'road') return () => false;
  if (t.kind === 'building') return names([resolvedBuildings(p).find(b => b.id === t.id)?.name ?? t.name]);
  return names([p.site.elements.find(e => e.id === t.id)?.name ?? t.name]);
}

const buildingNames = (id: Id, p: Project) => names([resolvedBuildings(p).find(b => b.id === id)?.name ?? '']);
const flowNames = (flows: { name: string }[]) => names(flows.map(f => f.name));

/** What a layout intent accounts for: its grammar and everything it names. */
export function intentExplains(intent: Exclude<Intent, { kind: 'unknown' }>, p: Project): Explains[] {
  const layout = inSet(LAYOUT), site = inSet(SITE);
  switch (intent.kind) {
    case 'place': return [layout, target(intent.target, p), numbers(intent.size?.w, intent.size?.d, intent.minCorridor)];
    case 'move': return [layout, itemNames([intent.itemId], p), target(intent.target, p)];
    case 'rotate': return [layout, itemNames([intent.itemId], p), numbers(intent.angle), signed(intent.angle)];
    case 'align': case 'delete': case 'duplicate': return [layout, itemNames(intent.itemIds, p)];
    case 'tidy': return [layout, itemNames(intent.itemIds ?? [], p), target(intent.zoneId ? { kind: 'zone', id: intent.zoneId, name: '' } : undefined, p)];
    case 'optimiseFlow': return [layout, flowNames(p.flows.filter(f => !intent.flowId || f.id === intent.flowId))];
    case 'checkCorridor': return [layout, names(p.zones.filter(z => z.kind === 'corridor' && (!intent.zoneId || z.id === intent.zoneId)).map(z => z.name))];
    case 'sitePlace': return [site, siteTarget(intent.target, p)];
    case 'siteMove': return [site, buildingNames(intent.buildingId, p), siteTarget(intent.target, p)];
    case 'siteRotate': return [site, buildingNames(intent.buildingId, p), siteTarget(intent.face, p), numbers(intent.angle), signed(intent.angle)];
    case 'siteShorten': return [site, flowNames(p.site.flows.filter((f: SiteFlow) => intent.flowIds.includes(f.id)))];
    case 'siteCrossings': return [site];
  }
}

/** What a local answer accounts for; a status question about one item also names that item. */
export const askExplains = (p: Project, itemId?: Id): Explains[] => [inSet(ASK), itemNames(itemId ? [itemId] : [], p)];

/** What a relative move accounts for: the item, its direction and the amount (the pattern allows one). */
export const nudgeExplains = (p: Project, itemId: Id): Explains[] => [inSet(NUDGE), itemNames([itemId], p), w => /^\d+(\.\d+)?$/.test(w)];
