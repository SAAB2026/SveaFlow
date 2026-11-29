import type { ToolDef } from '../tools.js';

// The script tool as the model sees it: plain data, shared by the server (sent to the model) and the browser.

const API = `Run a short JavaScript program for what the other tools cannot express: tens to thousands of items, patterns (rows with lanes, rings, herringbone, mirrored copies), new or multi-level buildings, bulk moves or removals. Everything it records is checked, then applied as ONE undo step; the result gives counts, rejections with reasons and your log() lines. An error comes back with its line number: fix the code and run it again. Limits: 2 s, 5000 placements, plain JS (no DOM, network or imports).
Units are metres. Item x, y = footprint centre in its building's plan: origin at the north-west inner corner, x east, y south. rotation = degrees CCW from above; at 0 the front faces +y (south). level = deck, 0 = ground; z = height above that deck (stacking on top of something).
Read-only \`site\`: {width, depth, active (id of the open building),
 buildings: [{id, name, kind, x, y (site corner), w, d, h, rotation, levels, levelHeight, clear (free height on a deck), keepouts: [{x0, y0, x1, y1}] (kept clear on every deck), box: {x0, y0, x1, y1} (site)}],
 items: [{id, tag, asset, name, building, x, y, level, z, rotation, w, d, h, locked}],
 zones: [{name, kind, building, x0, y0, x1, y1, hard}], elements: [{kind, name, x0, y0, x1, y1}] (roads, runway, yards... site coords),
 catalogue: [{asset, name, category, w, d, h, keywords}]}
Changes:
 place(asset, {x, y, level, rotation, z, building, name}) -> item. asset = catalogue id or exact name; building = building, id or name, default the open one.
 building({name, kind, w, d, levels, levelHeight, h, x, y}) -> building to pass as \`building\`. kind: workshop|assembly|warehouse|office|paint|utility|hangar|composite|parking. levels 1-12; levelHeight = floor to floor, 2-20 (default 3.2), of which 0.3 is slab: items must be lower than clear. x, y = site corner; omit to take a free spot (the site grows if needed). A multi-level parking building keeps a ramp and stairs clear: its keepouts; keepouts(options) gives them before building.
 zone({name, kind, x0, y0, x1, y1, building}); kind: work|storage|loading|keepout|safety|corridor|room. Corridors and keep-outs stay clear.
 move(t, {dx, dy} or {x, y, level, rotation, z}); rotate(t, degrees) turns each in place; remove(t). t = tag in the open building, a site.items entry, an array of them, or a test i => boolean run over all site.items.
 log(...values) -> lines in the result.
Helpers:
 footprint(asset, rotation = 0) -> {w, d, h}: its floor box at that rotation.
 rows({x0, y0, x1, y1, w, d, gap = 0.5, lane = 0, avoid = []}) -> [{x, y, row, col, face}]: cells packed and centred in the rectangle, rows run along x, cells touching an avoid box left out. With lane > 0 rows pair back to back and every row fronts a lane-wide aisle; rotation: face turns the front to it. {asset, rotation} can replace w, d.
 grid({x, y, cols, rows, dx, dy = dx}) -> [{x, y, col, row}], x, y = first centre.
 line({x0, y0, x1, y1, count}) -> [{x, y}] evenly spaced, ends included.
 ring({x, y, r, count, start = 0}) and around({x0, y0, x1, y1, count, inset = 0}) -> [{x, y, face}] on a circle or a rectangle's edge; rotation: face turns the front to the middle (face + 180 turns it out).
 free({asset, x, y, rotation, level, z, building}) -> true when it fits: inside, under the deck above, clear of items, zones and earlier place() calls.
 random(seed) -> () => number in [0, 1), the same for the same seed.
Example, 500 jets on parking decks:
const jet = 'fighter-complete', f = footprint(jet), n = 500;
const cells = b => rows({x0: 1, y0: 1, x1: b.w - 1, y1: b.d - 1, w: f.w, d: f.d, gap: 1.5, lane: 14, avoid: b.keepouts});
let g = site.buildings.find(b => b.kind === 'parking' && b.clear > f.h && cells(b).length * b.levels >= n);
if (!g) {
  const spec = {name: 'Jet garage', kind: 'parking', w: 140, d: 120, levels: 2, levelHeight: f.h + 1.5};
  g = building({...spec, levels: Math.ceil(n / cells({...spec, keepouts: keepouts(spec)}).length)});
}
const c = cells(g);
for (let i = 0; i < n; i++) { const s = c[i % c.length]; place(jet, {x: s.x, y: s.y, rotation: s.face, level: Math.floor(i / c.length), building: g}); }`;

export const SCRIPT_TOOL: ToolDef = {
  name: 'script',
  description: API,
  input_schema: {
    type: 'object',
    additionalProperties: false,
    required: ['code', 'why'],
    properties: {
      code: { type: 'string', description: 'The program. Plain JavaScript statements; `return` ends it early.' },
      why: { type: 'string', description: 'Step shown to the user while it runs: 2-6 plain words, e.g. "500 jets into the garage".' },
    },
  },
};
