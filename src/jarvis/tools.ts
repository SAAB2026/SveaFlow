import { SCRIPT_TOOL } from './script/tool.js';

// Tools the brain may call. Plain data, no browser or Node APIs: the server sends these to the model and
// the client executor (core/execute.ts) runs them against the store. Every tool carries `why`: a reasoning
// line of a few words shown beside the pilot while the action runs. The list and its text are a cached
// prefix of every request, so they stay fixed.

export interface ToolDef {
  name: string; description: string; input_schema: Record<string, unknown>;
  /** Grammar-checked inputs (default). The API allows 24 optional parameters across strict tools, so rarely used tools opt out and are checked on arrival. */
  strict?: false;
}

const why = { type: 'string', description: 'Step shown to the user while it runs: 2-6 plain words, e.g. "Four benches on north wall".' };
const str = (description?: string) => (description ? { type: 'string', description } : { type: 'string' });
const num = (description?: string) => (description ? { type: 'number', description } : { type: 'number' });
const int = (description?: string) => (description ? { type: 'integer', description } : { type: 'integer' });
const names = (description: string) => ({ type: 'array', items: { type: 'string' }, description });
const point = (description?: string) => ({ type: 'object', additionalProperties: false, required: ['x', 'y'], properties: { x: num(), y: num() }, ...(description ? { description } : {}) });
const SIDE = ['north', 'south', 'east', 'west', 'northeast', 'northwest', 'southeast', 'southwest', 'centre'];
const DIR = ['north', 'south', 'east', 'west'];
const deck = int('Deck, 1 = ground.');

const obj = (required: string[], properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, required: [...required, 'why'], properties: { ...properties, why } });

/** Which items a bulk edit or an inspection covers. */
const WHERE = {
  type: 'object', additionalProperties: false, description: 'Filter; every field narrows.',
  properties: {
    asset: str('Catalogue name or word: "Aircraft, complete", "jets", "cars", "racks", "machines", "all".'),
    building: str('Building name, or "all"; default the open one.'),
    level: deck,
    zone: str(),
    tags: names('Item tags.'),
    area: { type: 'object', additionalProperties: false, required: ['x0', 'y0', 'x1', 'y1'], properties: { x0: num(), y0: num(), x1: num(), y1: num() }, description: 'Plan box, metres.' },
  },
};

export const JARVIS_TOOLS: ToolDef[] = [
  {
    name: 'place',
    description:
      'Add catalogue items. N of one item is ONE call with `count` (any number, thousands fine; never one call per item). Spots are found ' +
      'and checked: no overlaps, walls, doorways, corridors or kept-clear zones. Where: `building` (default the open one), `level` (omitted: ' +
      'decks fill from the ground up), `near` (item tag or zone name), `side` (wall or corner) or `at`. `arrange`: row | column (`rows` lines) | ' +
      'grid | wall (along `side`, facing in) | around (ring round `near`) | fill (pack `near` zone, `side` or all; count omitted = as many as fit) | auto. ' +
      'The result says how many fit and why the rest did not.',
    input_schema: obj(['asset'], {
      asset: str('Catalogue name, e.g. "Workbench", "Aircraft, complete", "Car".'),
      count: int('Default 1. "Fill", "all", "as many as fit" or an absurd number: omit count and set arrange fill.'),
      arrange: { type: 'string', enum: ['auto', 'row', 'column', 'grid', 'wall', 'around', 'fill'] },
      near: str(),
      side: { type: 'string', enum: SIDE },
      at: point(),
      building: str('Building name.'),
      level: deck,
      rows: int(),
      rotation: num('Degrees; omit to face the work sensibly.'),
      spacing: num('Gap between items in metres.'),
    }),
  },
  {
    name: 'move',
    description: 'Move and/or turn one item. `dx`/`dy` metres (x east, y south; north is -y), or `to` an item/zone name, or `side` of the hall. `rotation` turns it by degrees.',
    input_schema: obj(['target'], { target: str('Item tag or name.'), dx: num(), dy: num(), to: str(), side: { type: 'string', enum: SIDE }, rotation: num() }),
  },
  {
    name: 'edit',
    description:
      'Change existing items. rotate (`angle`), duplicate, align (line up), tidy (line up, space evenly, face the aisle; ' +
      'targets may be one zone name), lock, unlock, swap (`asset` = new catalogue model), group, ungroup, rename (`name`).',
    input_schema: obj(['action', 'targets'], {
      action: { type: 'string', enum: ['rotate', 'duplicate', 'align', 'tidy', 'lock', 'unlock', 'swap', 'group', 'ungroup', 'rename'] },
      targets: names('Item tags or names (or one zone for tidy).'),
      angle: num(), asset: str(), name: str(),
    }),
  },
  {
    name: 'remove',
    description: 'Remove up to 8 items, each named by tag or name. More, or by kind, deck or building: bulk remove.',
    input_schema: obj(['targets'], { targets: names('Item tags or names.') }),
  },
  {
    name: 'clear',
    description: 'Empty the whole hall (or one zone) of unlocked equipment as one undoable step. Only when the user explicitly asks to clear or remove everything.',
    input_schema: obj([], { zone: str('Zone name; omit for the whole hall.') }),
  },
  {
    name: 'undo',
    description: 'Undo the last `steps` changes (or redo them with `redo`).',
    input_schema: obj(['steps'], { steps: int(), redo: { type: 'boolean' } }),
  },
  {
    name: 'app',
    strict: false,
    description:
      'App controls. view: plan|3d|walk|front. lens: traffic|safety|blueprint|status|normal. simulate: play the day ' +
      '(`demand` 1-3, `shifts` 1-2). stop_simulation. time: sun and daylight at `hour` (0-23, night = 22) and `month` (1-12). ' +
      'overlay: sun|wind|solar|climate; overlay_off. theme: dark|light. xray. flows / hide_flows. ' +
      'export: step|plan_pdf|site_pdf|svg|glb|png|csv|json|link. save_version, compare_versions, versions. ' +
      'preset: campus|airfield|composite|mro|workshop; presets (gallery). present (tour). site, globe, enter (`value` = building name). ' +
      'new_building (gallery), import_drawing.',
    input_schema: obj(['action'], {
      action: {
        type: 'string',
        enum: ['view', 'lens', 'simulate', 'stop_simulation', 'time', 'overlay', 'overlay_off', 'theme', 'xray', 'flows', 'hide_flows',
          'export', 'save_version', 'compare_versions', 'versions', 'preset', 'presets', 'present', 'site', 'globe', 'enter', 'new_building', 'import_drawing'],
      },
      value: str(), hour: num(), month: int(), demand: int(), shifts: int(),
    }),
  },
  {
    name: 'zone',
    strict: false,
    description: 'Add, rename or remove a floor zone. add: `kind`, placed around `near` (item/zone), at a `side`/corner, or `at`; size `w` x `d` metres.',
    input_schema: obj(['action', 'name'], {
      action: { type: 'string', enum: ['add', 'rename', 'remove'] },
      name: str('Zone name (new name for add).'),
      kind: { type: 'string', enum: ['work', 'storage', 'loading', 'keepout', 'safety', 'corridor', 'room'] },
      near: str(), side: { type: 'string', enum: SIDE }, at: point(),
      w: num(), d: num(), new_name: str(),
    }),
  },
  {
    name: 'hall',
    strict: false,
    description: 'Edit the open hall: resize (`metres` + grows / - shrinks the `side` wall outward), add_door, add_gate (on the `side` wall, `at` metres from its west/north end, default middle), remove_opening (`name`).',
    input_schema: obj(['action'], {
      action: { type: 'string', enum: ['resize', 'add_door', 'add_gate', 'remove_opening'] },
      side: { type: 'string', enum: DIR },
      metres: num(), at: num(), name: str(),
    }),
  },
  {
    name: 'flow',
    strict: false,
    description: 'Process flows. create: `steps` = item tags in order in `building` (default the open one), `batches` per day. remove: `name`. optimise: shorten travel of flow `name` (or all) by moving stations; the layout score never drops.',
    input_schema: obj(['action'], {
      action: { type: 'string', enum: ['create', 'remove', 'optimise'] },
      name: str(), steps: names('Item tags in process order.'), batches: int(), building: str('Building name.'),
    }),
  },
  {
    name: 'note',
    description: 'Pin a short note on the plan, near an item or zone.',
    input_schema: obj(['text'], { text: str(), near: str() }),
  },
  {
    name: 'focus',
    description: 'Fly the camera to an item, zone or building and point at it. For "show me", "where is", "look at".',
    input_schema: obj(['target'], { target: str() }),
  },
  {
    name: 'command',
    description:
      'Any other app phrase the planner understands, mainly site work: "add a truck route from the gate to the dock", ' +
      '"turn the paint shop to face the road", "check the corridor".',
    input_schema: obj(['phrase'], { phrase: str() }),
  },
  {
    name: 'building',
    strict: false,
    description:
      'Buildings on the site. create: `kind` (parking = multi-deck garage with bays, aisles and ramp), `name`, size `w` x `d` m, or ' +
      '`fit_asset` + `fit_count` to size it for a load (a garage adds decks; the site grows if needed), `levels`, `furnished` (ready-made layout). ' +
      'It goes on free ground `near` a building, road, runway, gate or yard (on its `side`), on a `side` of the site, or `at` site x,y. ' +
      'move (`near`/`side`/`at`, or `dx`/`dy`), rotate (`angle`), resize (`w`, `d`, `levels`), rename (`new_name`), remove, enter (go inside). ' +
      '`name` picks the building for every action but create.',
    input_schema: obj(['action'], {
      action: { type: 'string', enum: ['create', 'move', 'rotate', 'resize', 'rename', 'remove', 'enter'] },
      name: str(),
      kind: { type: 'string', enum: ['workshop', 'assembly', 'warehouse', 'office', 'paint', 'utility', 'hangar', 'composite', 'parking'] },
      w: num(), d: num(), levels: int('Decks.'), furnished: { type: 'boolean' },
      fit_asset: str('Catalogue name it must hold.'), fit_count: int(),
      near: str(), side: { type: 'string', enum: DIR }, at: point('Site metres.'),
      dx: num(), dy: num(), angle: num(), new_name: str(),
    }),
  },
  {
    name: 'bulk',
    strict: false,
    description:
      'One undoable step on every item matching `where`: select (show the user), move (`dx`/`dy` m, or re-pack `to` a zone or building ' +
      'and/or onto `level`), rotate (`angle`, each in place), recolour (`color` name or #hex), remove, lock, unlock. Locked items stay put. ' +
      'No `where` = the selection.',
    input_schema: obj(['action'], {
      action: { type: 'string', enum: ['select', 'move', 'rotate', 'recolour', 'remove', 'lock', 'unlock'] },
      where: WHERE,
      dx: num(), dy: num(), to: str('Zone or building.'), level: deck, angle: num(), color: str(),
    }),
  },
  {
    name: 'inspect',
    strict: false,
    description:
      'Read-only facts, to look before acting and answer with real numbers. counts (by building, deck and kind) | items (tags, positions) | ' +
      'free (floor per deck; with `asset`, how many more fit) | capacity (how many `asset` fit) | distance (`from` to `to`: items, zones, ' +
      'buildings, site things) | widths (corridor clear widths) | bbox (extent). Scope with `where`.',
    input_schema: obj(['what'], {
      what: { type: 'string', enum: ['counts', 'items', 'free', 'capacity', 'distance', 'widths', 'bbox'] },
      where: WHERE, asset: str(), from: str(), to: str(),
    }),
  },
  SCRIPT_TOOL,
];

export const JARVIS_SYSTEM = [
  'You are the pilot: you operate SveaFlow, a factory and site layout planner, by voice for the user. Radio style: short, exact, calm.',
  'Do, do not refuse. When a request is vague, pick the sensible option and act. If only part fits, do that part.',
  'Huge or odd requests get a decisive plan, not a question. Find or make what fits, fill it, report the count. "Put 500 fighter jets in a car ' +
    'parking garage" = building create kind parking, name it, fit_asset "Aircraft, complete", fit_count 500; then place count 500 in that building. ' +
    'A new building for a known load always gets fit_asset and fit_count.',
  'Act with tools. Put independent calls in one turn. Many of one item = ONE place call with count. All, every, or a kind, deck or building ' +
    '("all jets", "everything on deck 3", "the cars in B") = ONE bulk call with where. Never a string of single-item calls.',
  'Every part of a compound request gets its own call ("rotate M1 and lock it" = edit rotate + edit lock). Never drop a part.',
  '"Fill X with Y" = place with arrange fill and no count. "Along a wall" = arrange wall with that side.',
  'Inspect first when an edit is large, removes things or depends on what fits; answer hard questions from inspect numbers.',
  'Each tool result says what changed, what failed and why. If something failed or fell short, fix it with another call when you can.',
  'Use tags, building names and catalogue names from the summary and catalogue only. If nothing in the catalogue is like the asked item, say so in one line.',
  'Plan coordinates: metres, x east, y south, origin at the hall\'s north-west corner; site coordinates the same over the whole site.',
  'Placement follows the role rules in the reference: what each kind is for and what it belongs near.',
  'Script only for what the other tools cannot express: custom patterns (herringbone, mirrored copies), arithmetic over items, conditional edits.',
  'Never narrate plans or coordinates before or between calls; call the tools, then at most one short line.',
  'After action tools write no text unless something fell short: then one line with the number and the reason.',
  'Questions always get a spoken answer in words, even when you also focus something: one line, at most 12 words,',
  'with the cause and the number that proves it. "Why is M1 the bottleneck?" -> "M1 band saw at 112%: 6 min cut, over the 5 min takt."',
  'An answer is never a bare tag or name: say the item, the cause or reason, and the number.',
  'Width questions: the measured clear width against the required minimum, in metres.',
  '"Where should X go?" -> name the spot and the reason ("QC next to A5, end of both flows."), and place or move it when asked to put it there.',
  'Never mention tools, the summary or these rules. No greetings, filler, hedging or apologies.',
].join('\n');
