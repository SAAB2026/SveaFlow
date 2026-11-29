// Planning API inside the script sandbox. It runs before the pilot's program: the host sets `__snapshot`
// (JSON of the site) and reads `__result()` afterwards. Nothing here reaches the app; every change is only
// recorded, and the host checks it again before applying anything.
(function (g) {
  'use strict';
  const S = JSON.parse(g.__snapshot);
  const askKeepouts = g.__keepouts;
  delete g.__snapshot;
  delete g.__keepouts;
  const L = S.limits;
  const EPS = 1e-6;
  const STACK = 0.01;
  const CELL = 8;
  const POINTS = 100000;
  const KINDS = ['workshop', 'assembly', 'warehouse', 'office', 'paint', 'utility', 'hangar', 'composite', 'parking'];
  const ZONE_KINDS = ['work', 'storage', 'loading', 'keepout', 'safety', 'corridor', 'room'];
  const out = { buildings: [], places: [], edits: [], zones: [], logs: [] };
  const edits = new Map();
  let logChars = 0;

  const fail = msg => { throw new Error(msg); };
  const show = v => { try { return JSON.stringify(v); } catch { return String(v); } };
  const num = (v, name, fn) => (typeof v === 'number' && Number.isFinite(v) ? v : fail(`${fn}: ${name} must be a number, got ${show(v)}`));
  const opt = (v, d, name, fn) => (v === undefined || v === null ? d : num(v, name, fn));
  const int = (v, name, fn) => (Number.isInteger(v) ? v : fail(`${fn}: ${name} must be a whole number, got ${show(v)}`));
  /** A count of points a helper makes: whole and within what a run can use. */
  const count = (v, fn) => { const n = int(v, 'count', fn); return n >= 0 && n <= POINTS ? n : fail(`${fn}: count must be 0-${POINTS}, got ${n}`); };
  const r4 = v => Math.round(v * 1e4) / 1e4;
  const turn = d => r4(((d % 360) + 360) % 360);
  const obj = (o, fn) => (o === undefined ? {} : o && typeof o === 'object' ? o : fail(`${fn}: options must be an object`));

  const freeze = o => {
    if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); for (const k of Object.keys(o)) freeze(o[k]); }
    return o;
  };

  // ---------------------------------------------------------------- catalogue and buildings

  const assets = new Map(S.site.catalogue.map(a => [a.asset, a]));
  const assetNames = new Map(S.site.catalogue.map(a => [a.name.toLowerCase(), a]));
  function asset(ref, fn) {
    const id = ref && typeof ref === 'object' ? ref.asset : ref;
    if (typeof id !== 'string') fail(`${fn}: asset must be a catalogue id or name, got ${show(ref)}`);
    const a = assets.get(id) || assetNames.get(id.toLowerCase()) || assets.get(id.toLowerCase());
    if (a) return a;
    const words = id.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 1);
    const close = S.site.catalogue
      .map(c => ({ c, n: words.filter(w => `${c.asset} ${c.name} ${c.category} ${c.keywords}`.toLowerCase().includes(w)).length }))
      .filter(x => x.n > 0).sort((x, y) => y.n - x.n).slice(0, 4).map(x => `${x.c.asset} (${x.c.name})`);
    return fail(`${fn}: unknown asset "${id}".${close.length ? ` Close: ${close.join(', ')}.` : ' See site.catalogue.'}`);
  }

  const halls = new Map(S.site.buildings.map(b => [b.id, b]));
  function bld(ref, fn) {
    const id = ref === undefined || ref === null ? S.site.active : typeof ref === 'object' ? ref.id : ref;
    if (typeof id !== 'string') fail(`${fn}: building must be a building, id or name, got ${show(ref)}`);
    const b = halls.get(id) || [...halls.values()].find(x => x.name.toLowerCase() === id.toLowerCase());
    return b || fail(`${fn}: no building "${id}". Buildings: ${[...halls.values()].map(x => x.name).join(', ')}.`);
  }
  const level = (b, v, fn) => {
    const k = int(opt(v, 0, 'level', fn), 'level', fn);
    return k >= 0 && k < b.levels ? k : fail(`${fn}: level ${k} does not exist; ${b.name} has levels 0-${b.levels - 1}`);
  };

  // ---------------------------------------------------------------- footprints and the deck index

  function corners(x, y, w, d, rot) {
    const t = (rot * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t), hw = w / 2, hd = d / 2;
    return [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]].map(([lx, ly]) => ({ x: x + lx * c + ly * s, y: y - lx * s + ly * c }));
  }
  function box(poly) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of poly) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
    return { x0, y0, x1, y1 };
  }
  function overlap(a, b) {
    for (const poly of [a, b]) {
      for (let i = 0; i < poly.length; i++) {
        const p = poly[i], q = poly[(i + 1) % poly.length], nx = q.y - p.y, ny = p.x - q.x;
        let amin = Infinity, amax = -Infinity, bmin = Infinity, bmax = -Infinity;
        for (const v of a) { const d = v.x * nx + v.y * ny; amin = Math.min(amin, d); amax = Math.max(amax, d); }
        for (const v of b) { const d = v.x * nx + v.y * ny; bmin = Math.min(bmin, d); bmax = Math.max(bmax, d); }
        if (amax <= bmin + EPS || bmax <= amin + EPS) return false;
      }
    }
    return true;
  }
  const boxesMeet = (a, b) => a.x0 < b.x1 - EPS && b.x0 < a.x1 - EPS && a.y0 < b.y1 - EPS && b.y0 < a.y1 - EPS;
  // Same rule as the planner: an item resting on another one's top does not collide with it.
  const shareHeight = (a, b) => {
    const [lo, hi] = a.z <= b.z ? [a, b] : [b, a];
    const top = lo.z + lo.h;
    return !(hi.z >= top - EPS || (hi.z > lo.z + EPS && hi.z >= top - STACK));
  };

  const decks = new Map();
  const deck = (b, k) => { const key = `${b}|${k}`; let m = decks.get(key); if (!m) decks.set(key, (m = new Map())); return m; };
  function cells(bb) {
    const keys = [];
    for (let i = Math.floor(bb.x0 / CELL); i <= Math.floor(bb.x1 / CELL); i++)
      for (let j = Math.floor(bb.y0 / CELL); j <= Math.floor(bb.y1 / CELL); j++) keys.push(`${i},${j}`);
    return keys;
  }
  function body(b, k, x, y, w, d, h, rot, z) {
    const poly = corners(x, y, w, d, rot);
    return { b, k, x, y, w, d, h, rot, z, poly, bb: box(poly) };
  }
  function add(e) {
    const m = deck(e.b, e.k);
    e.keys = cells(e.bb);
    for (const key of e.keys) { let s = m.get(key); if (!s) m.set(key, (s = new Set())); s.add(e); }
  }
  function drop(e) {
    const m = deck(e.b, e.k);
    for (const key of e.keys) m.get(key).delete(e);
  }
  function hit(e, skip) {
    const m = deck(e.b, e.k), seen = new Set();
    for (const key of cells(e.bb)) {
      const s = m.get(key);
      if (!s) continue;
      for (const o of s) {
        if (o === skip || seen.has(o)) continue;
        seen.add(o);
        if (boxesMeet(e.bb, o.bb) && shareHeight(e, o) && overlap(e.poly, o.poly)) return o;
      }
    }
    return null;
  }

  const items = new Map();
  const tags = new Map();
  for (const i of S.site.items) {
    const e = body(i.building, i.level, i.x, i.y, i.w, i.d, i.h, i.rotation, i.z);
    e.item = i;
    add(e);
    items.set(i.id, e);
    if (i.building === S.site.active) tags.set(i.tag.toLowerCase(), e);
  }
  const blocks = S.site.zones.filter(z => z.hard).map(z => ({ b: z.building, bb: z }));

  /** Why a body may not stand where it is, or '' when it may. */
  function trouble(e, skip) {
    const b = halls.get(e.b);
    if (e.bb.x0 < -EPS || e.bb.y0 < -EPS || e.bb.x1 > b.w + EPS || e.bb.y1 > b.d + EPS) return 'outside';
    if (e.z + e.h > b.clear + EPS) return 'tall';
    if (e.z < EPS && blocks.some(z => z.b === e.b && boxesMeet(e.bb, z.bb) && overlap(e.poly, corners((z.bb.x0 + z.bb.x1) / 2, (z.bb.y0 + z.bb.y1) / 2, z.bb.x1 - z.bb.x0, z.bb.y1 - z.bb.y0, 0)))) return 'zone';
    return hit(e, skip) ? 'overlap' : '';
  }

  // ---------------------------------------------------------------- changes

  g.place = function place(ref, o) {
    o = obj(o, 'place');
    if (out.places.length >= L.places) fail(`place: at most ${L.places} placements per run`);
    const a = asset(ref, 'place'), b = bld(o.building, 'place');
    const x = num(o.x, 'x', 'place'), y = num(o.y, 'y', 'place');
    const k = level(b, o.level, 'place');
    const rotation = turn(opt(o.rotation, 0, 'rotation', 'place')), z = opt(o.z, 0, 'z', 'place');
    const p = { a: a.asset, b: b.id, x: r4(x), y: r4(y), level: k, z: r4(z), r: rotation };
    if (typeof o.name === 'string' && o.name.trim()) p.name = o.name.trim().slice(0, 60);
    out.places.push(p);
    add(body(b.id, k, x, y, a.w, a.d, a.h, rotation, z));
    return { asset: a.asset, building: b.id, x: p.x, y: p.y, level: k, z: p.z, rotation, w: a.w, d: a.d, h: a.h };
  };

  /** A new building's shape from building() options, with the defaults filled in. */
  function shape(o, fn) {
    const kind = o.kind === undefined ? 'utility' : o.kind;
    if (!KINDS.includes(kind)) fail(`${fn}: kind must be one of ${KINDS.join(', ')}`);
    const w = r4(num(o.w, 'w', fn)), d = r4(num(o.d, 'd', fn));
    if (w < L.minHall || d < L.minHall || w > L.maxHall || d > L.maxHall) fail(`${fn}: w and d must be ${L.minHall}-${L.maxHall} m`);
    const levels = int(opt(o.levels, 1, 'levels', fn), 'levels', fn);
    if (levels < 1 || levels > L.maxLevels) fail(`${fn}: levels must be 1-${L.maxLevels}`);
    const levelHeight = r4(opt(o.levelHeight, L.levelHeight, 'levelHeight', fn));
    if (levelHeight < 2 || levelHeight > L.maxLevelHeight) fail(`${fn}: levelHeight must be 2-${L.maxLevelHeight} m`);
    const h = r4(opt(o.h, levels > 1 ? levels * levelHeight : L.hallHeight, 'h', fn));
    if (h < 2 || h > 300) fail(`${fn}: h must be 2-300 m`);
    return { kind, w, d, h, levels, levelHeight };
  }
  const reserved = sh => JSON.parse(askKeepouts(JSON.stringify(sh))).map(k => ({ x0: k.x0, y0: k.y0, x1: k.x1, y1: k.y1 }));

  g.building = function building(o) {
    o = obj(o, 'building');
    if (out.buildings.length >= L.buildings) fail(`building: at most ${L.buildings} new buildings per run`);
    const sh = shape(o, 'building');
    const name = typeof o.name === 'string' && o.name.trim() ? o.name.trim().slice(0, 60) : 'New building';
    const id = `new:${out.buildings.length + 1}`;
    const rec = Object.assign({ ref: id, name }, sh);
    if (o.x !== undefined || o.y !== undefined) { rec.x = r4(num(o.x, 'x', 'building')); rec.y = r4(num(o.y, 'y', 'building')); }
    out.buildings.push(rec);
    const keepouts = reserved(sh);
    for (const bb of keepouts) blocks.push({ b: id, bb });
    const b = Object.assign({ id, name }, sh, { clear: r4(sh.levels > 1 ? sh.levelHeight - L.slab : sh.h), keepouts, x: rec.x, y: rec.y });
    halls.set(id, b);
    return Object.assign({}, b);
  };

  g.keepouts = function keepouts(o) {
    return reserved(shape(obj(o, 'keepouts'), 'keepouts'));
  };

  g.zone = function zone(o) {
    o = obj(o, 'zone');
    if (out.zones.length >= L.zones) fail(`zone: at most ${L.zones} zones per run`);
    const kind = o.kind === undefined ? 'work' : o.kind;
    if (!ZONE_KINDS.includes(kind)) fail(`zone: kind must be one of ${ZONE_KINDS.join(', ')}`);
    const b = bld(o.building, 'zone');
    let x0, y0, x1, y1;
    if (o.x0 === undefined && o.w !== undefined) {
      const x = num(o.x, 'x', 'zone'), y = num(o.y, 'y', 'zone'), w = num(o.w, 'w', 'zone'), d = num(o.d, 'd', 'zone');
      x0 = x - w / 2; x1 = x + w / 2; y0 = y - d / 2; y1 = y + d / 2;
    } else {
      x0 = num(o.x0, 'x0', 'zone'); y0 = num(o.y0, 'y0', 'zone'); x1 = num(o.x1, 'x1', 'zone'); y1 = num(o.y1, 'y1', 'zone');
    }
    const z = { b: b.id, name: typeof o.name === 'string' && o.name.trim() ? o.name.trim().slice(0, 60) : '', kind,
      x0: r4(Math.min(x0, x1)), y0: r4(Math.min(y0, y1)), x1: r4(Math.max(x0, x1)), y1: r4(Math.max(y0, y1)) };
    out.zones.push(z);
    if (kind === 'corridor' || kind === 'keepout') blocks.push({ b: b.id, bb: z });
    return Object.assign({}, z, { building: b.id });
  };

  function targets(t, fn) {
    if (typeof t === 'function') return S.site.items.filter(i => t(i)).map(i => items.get(i.id)).filter(e => e && !e.gone);
    const list = Array.isArray(t) ? t : [t];
    return list.map(x => {
      if (x && typeof x === 'object' && typeof x.id === 'string' && items.has(x.id)) return items.get(x.id);
      if (typeof x === 'string' && (items.has(x) || tags.has(x.toLowerCase()))) return items.get(x) || tags.get(x.toLowerCase());
      if (x && typeof x === 'object' && x.asset) return fail(`${fn}: only items already on the plan can be changed (from site.items)`);
      return fail(`${fn}: no item ${show(x)} in the open building`);
    }).filter(e => !e.gone);
  }
  function record(e, rec) {
    if (!edits.has(e.item.id) && edits.size >= L.edits) fail(`at most ${L.edits} moved or removed items per run`);
    edits.set(e.item.id, Object.assign({ id: e.item.id, b: e.b }, rec));
  }
  function repose(e, x, y, k, z, rot) {
    drop(e);
    const n = body(e.b, k, x, y, e.w, e.d, e.h, turn(rot), z);
    Object.assign(e, n);
    add(e);
    record(e, { x: r4(x), y: r4(y), level: k, z: r4(z), r: turn(rot) });
  }

  g.move = function move(t, o) {
    o = obj(o, 'move');
    const list = targets(t, 'move');
    for (const e of list) {
      const b = halls.get(e.b);
      const x = o.x !== undefined ? num(o.x, 'x', 'move') : e.x + opt(o.dx, 0, 'dx', 'move');
      const y = o.y !== undefined ? num(o.y, 'y', 'move') : e.y + opt(o.dy, 0, 'dy', 'move');
      repose(e, x, y, o.level === undefined ? e.k : level(b, o.level, 'move'), opt(o.z, e.z, 'z', 'move'), opt(o.rotation, e.rot, 'rotation', 'move'));
    }
    return list.length;
  };

  g.rotate = function rotate(t, degrees) {
    const deg = num(degrees, 'degrees', 'rotate');
    const list = targets(t, 'rotate');
    for (const e of list) repose(e, e.x, e.y, e.k, e.z, e.rot + deg);
    return list.length;
  };

  g.remove = function remove(t) {
    const list = targets(t, 'remove');
    for (const e of list) { drop(e); e.gone = true; record(e, { remove: true }); }
    return list.length;
  };

  g.log = function log(...values) {
    const line = values.map(v => (typeof v === 'string' ? v : show(v))).join(' ');
    if (logChars >= L.logChars) return;
    out.logs.push(line.slice(0, L.logChars - logChars));
    logChars += line.length + 1;
  };

  // ---------------------------------------------------------------- helpers

  g.footprint = function footprint(ref, rotation) {
    const a = asset(ref, 'footprint');
    const bb = box(corners(0, 0, a.w, a.d, opt(rotation, 0, 'rotation', 'footprint')));
    return { w: r4(bb.x1 - bb.x0), d: r4(bb.y1 - bb.y0), h: a.h };
  };

  g.rows = function rows(o) {
    o = obj(o, 'rows');
    let w, d;
    if (o.asset !== undefined) ({ w, d } = g.footprint(o.asset, o.rotation));
    else { w = num(o.w, 'w', 'rows'); d = num(o.d, 'd', 'rows'); }
    const x0 = num(o.x0, 'x0', 'rows'), y0 = num(o.y0, 'y0', 'rows'), x1 = num(o.x1, 'x1', 'rows'), y1 = num(o.y1, 'y1', 'rows');
    const gap = Math.max(0, opt(o.gap, 0.5, 'gap', 'rows')), lane = Math.max(0, opt(o.lane, 0, 'lane', 'rows'));
    const avoid = o.avoid === undefined ? [] : Array.isArray(o.avoid) ? o.avoid : fail('rows: avoid must be an array of {x0, y0, x1, y1}');
    if (w <= 0 || d <= 0) fail('rows: w and d must be above 0');
    const cols = Math.floor((x1 - x0 + gap + EPS) / (w + gap));
    if (cols < 1) return [];
    // With a lane, rows pair up back to back and every row fronts one lane: row, lane, row, row, lane, row...
    const ys = [];
    let y = y0, end = y0;
    while (y + d <= y1 + EPS) {
      if ((ys.length + 1) * cols > POINTS) fail(`rows: at most ${POINTS} cells; use a smaller rectangle or a bigger w, d`);
      ys.push(y);
      end = y + d;
      y = end + (lane > 0 && ys.length % 2 === 1 ? lane : gap);
    }
    if (lane > 0 && ys.length > 1 && ys.length % 2 === 1 && end + lane > y1 + EPS) { ys.pop(); end = ys[ys.length - 1] + d; }
    if (lane > 0 && ys.length % 2 === 1 && end + lane <= y1 + EPS) end += lane;
    const ox = (x1 - x0 - (cols * w + (cols - 1) * gap)) / 2, oy = (y1 - end) / 2;
    const res = [];
    ys.forEach((top, row) => {
      for (let col = 0; col < cols; col++) {
        const cx = x0 + ox + col * (w + gap), cy = top + oy;
        if (avoid.some(a => boxesMeet({ x0: cx, y0: cy, x1: cx + w, y1: cy + d }, a))) continue;
        res.push({ x: r4(cx + w / 2), y: r4(cy + d / 2), row, col, face: lane > 0 && row % 2 === 1 ? 180 : 0 });
      }
    });
    return res;
  };

  g.grid = function grid(o) {
    o = obj(o, 'grid');
    const x = num(o.x, 'x', 'grid'), y = num(o.y, 'y', 'grid');
    const cols = int(o.cols, 'cols', 'grid'), rws = int(o.rows, 'rows', 'grid');
    const dx = num(o.dx, 'dx', 'grid'), dy = opt(o.dy, dx, 'dy', 'grid');
    if (cols * rws > POINTS) fail(`grid: at most ${POINTS} points`);
    const res = [];
    for (let row = 0; row < rws; row++) for (let col = 0; col < cols; col++) res.push({ x: r4(x + col * dx), y: r4(y + row * dy), col, row });
    return res;
  };

  g.line = function line(o) {
    o = obj(o, 'line');
    const x0 = num(o.x0, 'x0', 'line'), y0 = num(o.y0, 'y0', 'line'), x1 = num(o.x1, 'x1', 'line'), y1 = num(o.y1, 'y1', 'line');
    const n = count(o.count, 'line');
    const res = [];
    for (let i = 0; i < n; i++) { const t = n === 1 ? 0.5 : i / (n - 1); res.push({ x: r4(x0 + (x1 - x0) * t), y: r4(y0 + (y1 - y0) * t) }); }
    return res;
  };

  // The rotation that turns an item's front (local +y) towards direction (ux, uy).
  const facing = (ux, uy) => turn((Math.atan2(ux, uy) * 180) / Math.PI);

  g.ring = function ring(o) {
    o = obj(o, 'ring');
    const cx = num(o.x, 'x', 'ring'), cy = num(o.y, 'y', 'ring'), r = num(o.r, 'r', 'ring'), n = count(o.count, 'ring');
    const start = opt(o.start, 0, 'start', 'ring');
    const res = [];
    for (let i = 0; i < n; i++) {
      const t = ((start + (360 * i) / n) * Math.PI) / 180, ux = Math.cos(t), uy = Math.sin(t);
      res.push({ x: r4(cx + r * ux), y: r4(cy + r * uy), face: facing(-ux, -uy) });
    }
    return res;
  };

  g.around = function around(o) {
    o = obj(o, 'around');
    const inset = opt(o.inset, 0, 'inset', 'around');
    const x0 = num(o.x0, 'x0', 'around') + inset, y0 = num(o.y0, 'y0', 'around') + inset;
    const x1 = num(o.x1, 'x1', 'around') - inset, y1 = num(o.y1, 'y1', 'around') - inset;
    const n = count(o.count, 'around');
    const w = x1 - x0, d = y1 - y0, per = 2 * (w + d);
    if (w <= 0 || d <= 0) fail('around: the rectangle is empty after the inset');
    const res = [];
    for (let i = 0; i < n; i++) {
      let s = ((i + 0.5) * per) / n;
      if (s < w) res.push({ x: r4(x0 + s), y: r4(y0), face: 0 });
      else if ((s -= w) < d) res.push({ x: r4(x1), y: r4(y0 + s), face: 270 });
      else if ((s -= d) < w) res.push({ x: r4(x1 - s), y: r4(y1), face: 180 });
      else res.push({ x: r4(x0), y: r4(y1 - (s - w)), face: 90 });
    }
    return res;
  };

  g.free = function free(o) {
    o = obj(o, 'free');
    const b = bld(o.building, 'free');
    let w, d, h;
    if (o.asset !== undefined) ({ w, d, h } = asset(o.asset, 'free'));
    else { w = num(o.w, 'w', 'free'); d = num(o.d, 'd', 'free'); h = opt(o.h, 1, 'h', 'free'); }
    const e = body(b.id, level(b, o.level, 'free'), num(o.x, 'x', 'free'), num(o.y, 'y', 'free'), w, d, h, turn(opt(o.rotation, 0, 'rotation', 'free')), opt(o.z, 0, 'z', 'free'));
    return trouble(e) === '';
  };

  g.random = function random(seed) {
    let s = (num(seed === undefined ? 1 : seed, 'seed', 'random') * 2654435761) >>> 0;
    return () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  g.site = freeze(S.site);
  Object.defineProperty(g, '__result', { value: () => JSON.stringify(Object.assign(out, { edits: [...edits.values()] })) });
})(globalThis);
