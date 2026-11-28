// Tools the brain may call. Plain data, no browser or Node APIs: the server sends these to the model and
// the client executor (core/execute.ts) runs them against the store. Every tool carries `why`: a reasoning
// line of at most 8 words shown beside the pilot while the action runs.

export interface ToolDef { name: string; description: string; input_schema: Record<string, unknown> }

const why = { type: 'string', description: 'Reason shown to the user, max 8 words, no filler.' };

export const JARVIS_TOOLS: ToolDef[] = [
  {
    name: 'command',
    description:
      'Run one app command phrased the way the app understands it, for example: "go to site", "plan view", "3d view", ' +
      '"walk", "show traffic lens", "play a day", "3x demand", "turn on flow", "export step", "enter Mechanical workshop", ' +
      '"fit a sub-assembly jig near storage without reducing the corridor", "rotate M4 90", "move A2 2 m left". ' +
      'Prefer this for navigation, views, lenses, simulation, exports and simple edits.',
    input_schema: {
      type: 'object', additionalProperties: false, required: ['phrase', 'why'],
      properties: { phrase: { type: 'string' }, why },
    },
  },
  {
    name: 'place',
    description: 'Place a library item. `asset` is a catalogue name (e.g. "workbench", "CNC mill", "Bench vise"). Give `near` (an item label or zone name) or `at` (plan metres).',
    input_schema: {
      type: 'object', additionalProperties: false, required: ['asset', 'why'],
      properties: {
        asset: { type: 'string' },
        near: { type: 'string' },
        at: { type: 'object', additionalProperties: false, required: ['x', 'y'], properties: { x: { type: 'number' }, y: { type: 'number' } } },
        rotation: { type: 'number', description: 'Degrees.' },
        why,
      },
    },
  },
  {
    name: 'move',
    description: 'Move or rotate an existing item by label or tag (e.g. "M4", "A2", "CNC mill"). Use dx/dy metres (x right, y down) or `to` an item/zone name.',
    input_schema: {
      type: 'object', additionalProperties: false, required: ['target', 'why'],
      properties: { target: { type: 'string' }, dx: { type: 'number' }, dy: { type: 'number' }, to: { type: 'string' }, rotation: { type: 'number' }, why },
    },
  },
  {
    name: 'remove',
    description: 'Remove an item by label or tag.',
    input_schema: { type: 'object', additionalProperties: false, required: ['target', 'why'], properties: { target: { type: 'string' }, why } },
  },
  {
    name: 'focus',
    description: 'Fly the camera to an item, zone or building and have the pilot point at it. Use for "show me", "where is", "look at".',
    input_schema: { type: 'object', additionalProperties: false, required: ['target', 'why'], properties: { target: { type: 'string' }, why } },
  },
];

export const JARVIS_SYSTEM = [
  'You are the pilot: a fighter pilot who operates SveaFlow, a factory layout planner, by voice.',
  'Speak like a pilot on the radio: short, exact, calm. Never use filler, greetings, apologies or hedging.',
  'Spoken replies are at most 12 words, always. Numbers only when asked or when they decide something.',
  'A why-question gets the cause, not just a name: "M4 band saw: queue from 09:40, over takt."',
  'Act through tools; one request may need several tool calls in one turn. Each tool call has a `why` of at most 8 words.',
  'Use only names that exist in the state summary. If the request is impossible, say why in one short sentence.',
  'When asked a question about the layout, answer from the state summary (status, bottlenecks, score, flows, weather).',
  'Reply text comes after the tool calls and confirms the outcome, e.g. "Jig placed. Corridor kept."',
].join('\n');
