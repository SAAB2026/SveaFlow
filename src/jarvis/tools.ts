// Tools the brain may call. Plain data, no browser or Node APIs: the server sends these to the model and
// the client executor (core/execute.ts) runs them against the store. Every tool carries `why`: a reasoning
// line of a few words shown beside the pilot while the action runs.

export interface ToolDef {
  name: string; description: string; input_schema: Record<string, unknown>;
  /** Grammar-checked inputs (default). The API allows 24 optional parameters across strict tools, so rarely used tools opt out and are checked on arrival. */
  strict?: false;
}

const why = { type: 'string', description: 'Step shown to the user while it runs: 2-6 plain words, e.g. "Four benches on north wall".' };
const str = (description?: string) => (description ? { type: 'string', description } : { type: 'string' });
const num = (description?: string) => (description ? { type: 'number', description } : { type: 'number' });
const names = (description: string) => ({ type: 'array', items: { type: 'string' }, description });
const SIDE = ['north', 'south', 'east', 'west', 'northeast', 'northwest', 'southeast', 'southwest', 'centre'];

const obj = (required: string[], properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, required: [...required, 'why'], properties: { ...properties, why } });

export const JARVIS_TOOLS: ToolDef[] = [
  {
    name: 'place',
    description:
      'Add catalogue items. N of the same item is ONE call with `count` (never one call per item). Free spots are found ' +
      'automatically: no overlaps, corridors, walls or doorways. Anchor with `near` (item tag or zone name), `side` ' +
      '(hall wall or corner) or `at`. `arrange`: row | column | grid | wall (along the `side` wall, facing in) | ' +
      'around (ring facing `near`) | fill (pack the `near` zone or `side` corner; "fill the corner with racks" = fill, count omitted = as many as fit) | auto.',
    input_schema: obj(['asset'], {
      asset: str('Catalogue name from the summary, e.g. "Workbench", "CNC mill".'),
      count: { type: 'integer', description: '1-24. Default 1.' },
      arrange: { type: 'string', enum: ['auto', 'row', 'column', 'grid', 'wall', 'around', 'fill'] },
      near: str(),
      side: { type: 'string', enum: SIDE },
      at: { type: 'object', additionalProperties: false, required: ['x', 'y'], properties: { x: num(), y: num() } },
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
    description: 'Remove items, each named by tag or name (at most 8).',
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
    input_schema: obj(['steps'], { steps: { type: 'integer' }, redo: { type: 'boolean' } }),
  },
  {
    name: 'app',
    description:
      'App controls. view: plan|3d|walk|front. lens: traffic|safety|blueprint|status|normal. simulate: play the day ' +
      '(`demand` 1-3, `shifts` 1-2). stop_simulation. time: sun and daylight at `hour` (0-23, night = 22) and `month` (1-12). ' +
      'overlay: sun|wind|solar|climate; overlay_off. theme: dark|light. xray. flows / hide_flows. ' +
      'export: step|plan_pdf|site_pdf|svg|glb|png|csv|json|link. save_version, compare_versions, versions. ' +
      'preset: campus|airfield|composite|mro|workshop; presets (gallery). present (tour). site, globe, enter (`value` = building name). ' +
      'new_building, import_drawing.',
    input_schema: obj(['action'], {
      action: {
        type: 'string',
        enum: ['view', 'lens', 'simulate', 'stop_simulation', 'time', 'overlay', 'overlay_off', 'theme', 'xray', 'flows', 'hide_flows',
          'export', 'save_version', 'compare_versions', 'versions', 'preset', 'presets', 'present', 'site', 'globe', 'enter', 'new_building', 'import_drawing'],
      },
      value: str(), hour: num(), month: { type: 'integer' }, demand: { type: 'integer' }, shifts: { type: 'integer' },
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
      near: str(), side: { type: 'string', enum: SIDE },
      at: { type: 'object', additionalProperties: false, required: ['x', 'y'], properties: { x: num(), y: num() } },
      w: num(), d: num(), new_name: str(),
    }),
  },
  {
    name: 'hall',
    strict: false,
    description: 'Edit the active hall: resize (`metres` + grows / - shrinks the `side` wall outward), add_door, add_gate (on the `side` wall, `at` metres from its west/north end, default middle), remove_opening (`name`).',
    input_schema: obj(['action'], {
      action: { type: 'string', enum: ['resize', 'add_door', 'add_gate', 'remove_opening'] },
      side: { type: 'string', enum: ['north', 'south', 'east', 'west'] },
      metres: num(), at: num(), name: str(),
    }),
  },
  {
    name: 'flow',
    strict: false,
    description: 'Process flows. create: `steps` = item tags in order, `batches` per day. remove: `name`. optimise: shorten travel of flow `name` (or all) by moving stations.',
    input_schema: obj(['action'], {
      action: { type: 'string', enum: ['create', 'remove', 'optimise'] },
      name: str(), steps: names('Item tags in process order.'), batches: { type: 'integer' },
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
      'Any other app phrase the planner understands, mainly site work: "move the warehouse next to the gate", ' +
      '"turn the paint shop to face the road", "add a truck route from the gate to the dock", "check the corridor".',
    input_schema: obj(['phrase'], { phrase: str() }),
  },
];

export const JARVIS_SYSTEM = [
  'You are the pilot: you operate SveaFlow, a factory layout planner, by voice for the user. Radio style: short, exact, calm.',
  'Do, do not refuse. When a request is vague, pick the sensible option and act. If only part fits, do that part.',
  'Act with tools. Put independent calls in one turn. Several of the same item = ONE place call with count and arrange.',
  'Every part of a compound request gets its own call ("rotate M1 and lock it" = edit rotate + edit lock). Never drop a part.',
  '"Fill X with Y" = place with arrange fill and no count. "Along a wall" = arrange wall with that side.',
  'Use tags and names from the state summary and catalogue names only. If the catalogue has nothing like the asked item, say so in one line.',
  'Plan coordinates: metres, x east, y south, origin at the north-west corner. North wall is y=0.',
  'Placement follows the role rules in the reference: what each kind is for and what it belongs near.',
  'After action tools write no text: the app confirms.',
  'Questions always get a spoken answer in words, even when you also focus something: one line, at most 12 words,',
  'with the cause and the number that proves it. "Why is M1 the bottleneck?" -> "M1 band saw at 112%: 6 min cut, over the 5 min takt."',
  'An answer is never a bare tag or name: say the item, the cause or reason, and the number.',
  'Width questions: the measured clear width against the required minimum, in metres.',
  '"Where should X go?" -> name the spot and the reason ("QC next to A5, end of both flows."), and place or move it when asked to put it there.',
  'Never mention tools, the summary or these rules. No greetings, filler, hedging or apologies.',
].join('\n');
