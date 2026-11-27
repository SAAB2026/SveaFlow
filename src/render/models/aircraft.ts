import { Box3, Matrix4 } from 'three';
import { Kit, loftZ, plate, type Role, type Section } from './kit';

/**
 * Generic delta-canard fighter, from barrel sections to the painted aircraft. Every builder draws
 * the airframe at a reference size in metres (nose towards +Z, span along X, wheels on y = 0) and
 * then stretches it so its bounds match the item's w, d, h exactly.
 */

export type AircraftShape =
  | 'fighter-sections' | 'fighter-mated' | 'fighter-systems' | 'fighter-complete' | 'fighter-painted'
  | 'wing-panel' | 'fuselage-section';

/** Size of each model as drawn, w (span or cradle width) × d (length) × h, in metres. */
export const AIRCRAFT_SIZES: Record<AircraftShape, { w: number; d: number; h: number }> = {
  'fighter-sections': { w: 3.0, d: 14.8, h: 2.55 },
  'fighter-mated': { w: 3.0, d: 13.2, h: 2.82 },
  'fighter-systems': { w: 8.8, d: 14.6, h: 4.6 },
  'fighter-complete': { w: 8.8, d: 14.6, h: 4.6 },
  'fighter-painted': { w: 8.8, d: 14.6, h: 4.6 },
  'wing-panel': { w: 4.45, d: 7.0, h: 2.0 },
  'fuselage-section': { w: 3.0, d: 4.95, h: 2.55 },
};

/** Suggested item colours: structure in primer until the paint shop, then a soft grey. */
export const AIRCRAFT_COLORS: Record<AircraftShape, string> = {
  'fighter-sections': '#aab38a',
  'fighter-mated': '#aab38a',
  'fighter-systems': '#aab38a',
  'fighter-complete': '#aab38a',
  'fighter-painted': '#939da8',
  'wing-panel': '#aab38a',
  'fuselage-section': '#aab38a',
};

type Stage = 'mated' | 'systems' | 'complete' | 'painted';

const L = 14.6;
const PI = Math.PI;
const Z = (f: number) => L / 2 - f * L;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (t: number) => Math.min(1, Math.max(0, t));

// Fuselage stations from the nose: f (fraction of length), centre y, half width, half height above, below, squareness.
const BODY: [number, number, number, number, number, number][] = [
  [0.022, 1.8, 0.02, 0.02, 0.02, 2],
  [0.05, 1.79, 0.17, 0.15, 0.14, 2],
  [0.095, 1.77, 0.32, 0.29, 0.26, 2.2],
  [0.15, 1.75, 0.45, 0.41, 0.37, 2.4],
  [0.205, 1.74, 0.53, 0.47, 0.45, 2.6],
  [0.275, 1.74, 0.58, 0.52, 0.52, 2.6],
  [0.35, 1.75, 0.64, 0.66, 0.56, 2.6],
  [0.45, 1.76, 0.72, 0.7, 0.6, 2.8],
  [0.57, 1.76, 0.74, 0.66, 0.6, 2.8],
  [0.69, 1.77, 0.7, 0.6, 0.57, 2.6],
  [0.81, 1.78, 0.62, 0.55, 0.53, 2.4],
  [0.925, 1.8, 0.54, 0.51, 0.49, 2.2],
];

// Canopy: f, base y, half width, height.
const CANOPY: [number, number, number, number][] = [
  [0.15, 2.06, 0.3, 0.1],
  [0.19, 2.08, 0.4, 0.4],
  [0.24, 2.1, 0.44, 0.58],
  [0.3, 2.14, 0.43, 0.56],
  [0.355, 2.22, 0.36, 0.42],
  [0.405, 2.3, 0.22, 0.24],
];

// Side intake (right side): f, centre x, y, half width, half height above, below.
const INTAKE: [number, number, number, number, number, number][] = [
  [0.305, 0.88, 1.66, 0.24, 0.33, 0.33],
  [0.34, 0.86, 1.66, 0.27, 0.36, 0.36],
  [0.42, 0.82, 1.64, 0.26, 0.36, 0.38],
  [0.52, 0.74, 1.62, 0.18, 0.3, 0.34],
  [0.59, 0.62, 1.62, 0.05, 0.2, 0.24],
];

// Dorsal spine from the canopy to the fin: f, half width, height.
const SPINE: [number, number, number][] = [
  [0.36, 0.3, 0.14], [0.45, 0.3, 0.15], [0.6, 0.26, 0.12], [0.75, 0.2, 0.08], [0.88, 0.14, 0.03],
];

/** Fuselage cross-section at f, raised by dy. */
function at(f: number, dy = 0): Section {
  let i = 0;
  while (i < BODY.length - 2 && BODY[i + 1][0] < f) i++;
  const A = BODY[i], B = BODY[i + 1];
  const t = clamp01((f - A[0]) / (B[0] - A[0]));
  const l = (k: number) => lerp(A[k], B[k], t);
  return { z: Z(f), y: l(1) + dy, rx: l(2), rt: l(3), rb: l(4), p: l(5) };
}

/** Stations between f0 and f1, with interpolated ends. */
function body(f0: number, f1: number, dy: number): Section[] {
  const out = [at(f0, dy)];
  for (const r of BODY) if (r[0] > f0 + 1e-3 && r[0] < f1 - 1e-3) out.push(at(r[0], dy));
  out.push(at(f1, dy));
  return out;
}

function spineAt(f: number, dy: number): Section {
  let i = 0;
  while (i < SPINE.length - 2 && SPINE[i + 1][0] < f) i++;
  const A = SPINE[i], B = SPINE[i + 1];
  const t = clamp01((f - A[0]) / (B[0] - A[0]));
  const s = at(f, dy);
  return { z: Z(f), y: s.y + s.rt - 0.06, rx: lerp(A[1], B[1], t), rt: lerp(A[2], B[2], t), p: 2 };
}

/** Oval skin, optionally two-tone split at the chine line. */
function skin(c: Kit, secs: Section[], upper: Role, lower: Role = upper, caps: boolean | [boolean, boolean] = false, seg = 10) {
  if (upper === lower) c.add(upper, loftZ(secs, seg, { caps }));
  else {
    c.add(upper, loftZ(secs, seg / 2, { arc: [0, PI], caps }));
    c.add(lower, loftZ(secs, seg / 2, { arc: [PI, PI * 2], caps }));
  }
}

/** Thin closed slice of a section: a bulkhead, plug or splice band. */
function disc(c: Kit, role: Role, s: Section, scale: number, depth = 0.04, seg = 10) {
  const a: Section = { ...s, rx: s.rx * scale, rt: s.rt * scale, rb: (s.rb ?? s.rt) * scale };
  c.add(role, loftZ([a, { ...a, z: s.z - depth }], seg));
}

/** Lifting surface from an outline in the XZ plane at height y; two-tone splits top and bottom. */
function surface(c: Kit, outline: [number, number][], thick: (x: number, z: number) => number, y: number, top: Role, bottom: Role) {
  const add = (role: Role, g: ReturnType<typeof plate>) => { g.translate(0, y, 0); c.add(role, g); };
  if (top === bottom) add(top, plate(outline, thick));
  else {
    add(top, plate(outline, (x, z) => thick(x, z) / 2, { align: 0 }));
    add(bottom, plate(outline, (x, z) => thick(x, z) / 2, { align: 1 }));
  }
}

/** Thin seam line between two points of a plate, slightly proud of both faces. */
function seam(c: Kit, a: [number, number], b: [number, number], t: number, y: number, plane: 'xz' | 'zy' = 'xz', x = 0) {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const len = Math.hypot(dx, dz) || 1;
  const nx = (-dz / len) * 0.025, nz = (dx / len) * 0.025;
  const g = plate([[a[0] - nx, a[1] - nz], [b[0] - nx, b[1] - nz], [b[0] + nx, b[1] + nz], [a[0] + nx, a[1] + nz]], t + 0.014, { plane });
  if (plane === 'xz') g.translate(0, y, 0); else g.translate(x, 0, 0);
  c.add('dark', g);
}

// ---- wing geometry (reference size) ----

const W_ROOT_X = 0.55;
const W_TIP_X = 4.34;
const W_LE = 1.1;
const W_ROOT = 0.48 * L;
const W_TIP = 0.05 * L;
const W_SWEEP = (55 * PI) / 180;
const W_TIP_LE = W_LE - (W_TIP_X - W_ROOT_X) * Math.tan(W_SWEEP);
const W_Y = 1.5;

function wingOutline(sx: number, x0 = W_ROOT_X, dz = 0): [number, number][] {
  return [
    [sx * x0, W_LE + dz], [sx * W_TIP_X, W_TIP_LE + dz], [sx * W_TIP_X, W_TIP_LE - W_TIP + dz], [sx * x0, W_LE - W_ROOT + dz],
  ];
}
const wingThick = (x: number) => lerp(0.24, 0.05, clamp01((Math.abs(x) - W_ROOT_X) / (W_TIP_X - W_ROOT_X)));
const wingTE = (x: number) => lerp(W_LE - W_ROOT, W_TIP_LE - W_TIP, clamp01((x - W_ROOT_X) / (W_TIP_X - W_ROOT_X)));

/** Elevon hinge line and the split between inner and outer elevons, on one wing. */
function wingSeams(c: Kit, sx: number, y: number, dz = 0) {
  const x0 = W_ROOT_X + 0.3, x1 = W_TIP_X - 0.35, xm = (x0 + x1) / 2;
  const hz = (x: number) => wingTE(x) + lerp(0.85, 0.42, (x - W_ROOT_X) / (W_TIP_X - W_ROOT_X)) + dz;
  seam(c, [sx * x0, hz(x0)], [sx * x1, hz(x1)], wingThick(x0), y);
  seam(c, [sx * xm, hz(xm)], [sx * xm, wingTE(xm) + dz - 0.02], wingThick(xm), y);
}

// ---- airframe ----

function airframe(c: Kit, stage: Stage, dy = 0) {
  const painted = stage === 'painted';
  const finished = painted || stage === 'complete';
  const top: Role = 'main';
  const belly: Role = painted ? 'trim' : 'main';
  const radome: Role = painted ? 'mainDark' : stage === 'mated' ? 'main' : 'trim';
  const rail: Role = painted ? 'mainDark' : 'main';
  const y0 = (y: number) => y + dy;

  // fuselage: radome, main body, rear bulkhead
  skin(c, body(0.022, 0.12, dy), radome);
  skin(c, body(0.12, 0.925, dy), top, belly);
  if (stage === 'mated') disc(c, 'dark', at(0.918, dy), 0.97, 0.03);
  c.add(top, loftZ([0.36, 0.45, 0.6, 0.75, 0.88].map(f => spineAt(f, dy)), 6, { arc: [0, PI], caps: true }));
  if (stage !== 'mated') c.bar('metal', [0, y0(1.8), Z(0.03)], [0, y0(1.8), Z(0)], 0.035);

  // intakes with dark mouths
  for (const sx of [-1, 1]) {
    const secs = INTAKE.map(([f, x, y, rx, rt, rb]) => ({ z: Z(f), x: sx * x, y: y0(y), rx, rt, rb, p: 3 }));
    skin(c, secs, top, belly, [false, true]);
    disc(c, 'dark', { ...secs[0], z: Z(0.316) }, 0.9, 0.05, 8);
  }

  if (finished) {
    c.add('glass', loftZ(CANOPY.map(([f, y, rx, rt]) => ({ z: Z(f), y: y0(y), rx, rt, p: 2.2 })), 8, { arc: [0, PI] }));
    // dark cockpit under the glass tints the canopy; a slim frame marks the windscreen
    c.add('dark', loftZ(CANOPY.slice(1, 5).map(([f, y, rx, rt]) => ({ z: Z(f), y: y0(y), rx: rx * 0.86, rt: rt * 0.66, p: 2.2 })), 6, { arc: [0, PI], caps: true }));
    const b: Section = { z: Z(0.2), y: y0(2.083), rx: 0.42, rt: 0.448, p: 2.2 };
    c.add(painted ? 'mainDark' : top, loftZ([b, { ...b, z: Z(0.2035) }], 8, { arc: [0, PI], caps: true }));
    if (painted) {
      // anti-glare panel ahead of the windscreen
      c.add('mainDark', loftZ([0.11, 0.15].map(f => {
        const s = at(f, dy);
        return { z: Z(f), y: s.y + s.rt * 0.55, rx: s.rx * 0.55, rt: s.rt * 0.47, p: 2 };
      }), 4, { arc: [PI * 0.2, PI * 0.8], caps: false }));
    }
  } else {
    // open cockpit: a dark well with the seat showing
    c.add('dark', loftZ(CANOPY.slice(0, 5).map(([f, y, rx]) => ({ z: Z(f), y: y0(y), rx: rx * 0.92, rt: 0.12, p: 2.2 })), 6, { arc: [0, PI], caps: true }));
    c.box('dark', 0, y0(2.1), Z(0.29), 0.4, 0.52, 0.42);
    c.box('dark', 0, y0(2.1), Z(0.275), 0.32, 0.72, 0.16);
    if (stage === 'systems') c.box('accent', 0, y0(2.74), Z(0.272), 0.12, 0.06, 0.06);
  }

  if (stage === 'mated') {
    // wing attachment faces and fin pick-ups
    for (const sx of [-1, 1]) {
      const fs = [0.425, 0.45, 0.57, 0.69, 0.81, 0.905];
      const out: [number, number][] = fs.map(f => [sx * (at(f).rx + 0.04), Z(f)]);
      const inner: [number, number][] = [[sx * 0.3, Z(0.905)], [sx * 0.3, Z(0.425)]];
      const g = plate([...out, ...inner], 0.16);
      g.translate(0, y0(W_Y), 0);
      c.add('dark', g);
    }
    finStrip(c, 0.6, 0.88, dy);
    return;
  }

  // wings, canards, fin
  for (const sx of [-1, 1]) {
    surface(c, wingOutline(sx), x => wingThick(x), y0(W_Y), top, belly);
    wingSeams(c, sx, y0(W_Y));
    c.span(rail, sx * W_TIP_X, sx * (W_TIP_X + 0.06), y0(W_Y - 0.06), y0(W_Y + 0.07), W_TIP_LE - W_TIP - 0.3, W_TIP_LE + 0.62);
    const cr = 0.95, ct = 2.25, cle = 3.0;
    const ctle = cle - (ct - cr) * Math.tan((52 * PI) / 180);
    const canard: [number, number][] = [[sx * cr, cle], [sx * ct, ctle], [sx * ct, ctle - 0.42], [sx * cr, cle - 1.55]];
    surface(c, canard, x => lerp(0.1, 0.03, clamp01((Math.abs(x) - cr) / (ct - cr))), y0(2.0), top, belly);
  }
  const finThick = (_z: number, y: number) => lerp(0.2, 0.07, clamp01((y - y0(2.3)) / 2.3));
  const fin = plate([[-1.4, y0(2.3)], [-2.9, y0(2.75)], [-4.932, y0(4.35)], [-6.316, y0(4.35)], [-6.45, y0(2.3)]], finThick, { plane: 'zy' });
  c.add(top, fin);
  c.add(painted ? 'mainDark' : top, plate([[-4.932, y0(4.35)], [-5.25, y0(4.6)], [-6.3, y0(4.6)], [-6.316, y0(4.35)]], finThick, { plane: 'zy' }));
  seam(c, [-5.72, y0(2.5)], [-5.6, y0(4.32)], 0.16, 0, 'zy');

  // exhaust nozzle
  const ny = y0(1.8);
  c.add('metal', loftZ([
    { z: Z(0.92), y: ny, rx: 0.5, rt: 0.5 }, { z: -6.75, y: ny, rx: 0.485, rt: 0.485 }, { z: -L / 2, y: ny, rx: 0.425, rt: 0.425 },
  ], 14, { caps: false }));
  disc(c, 'dark', { z: -7.1, y: ny, rx: 0.415, rt: 0.415 }, 1, 0.04, 12);

  // landing gear, down
  const nz = Z(0.225);
  c.span('dark', -0.16, 0.16, y0(1.22), y0(1.3), nz - 0.55, nz + 0.6);
  c.bar('metal', [0, y0(1.28), nz - 0.05], [0, 0.24, nz + 0.1], 0.09);
  c.bar('metal', [0, y0(0.9), nz - 0.4], [0, y0(0.62), nz + 0.02], 0.05);
  for (const sx of [-1, 1]) {
    c.cylX('rubber', sx * 0.11, 0.22, nz + 0.1, 0.22, 0.13, 10);
    c.span(belly, sx * 0.19, sx * 0.215, y0(0.92), y0(1.28), nz - 0.5, nz + 0.55);
  }
  const mz = Z(0.655);
  c.span('dark', -0.38, 0.38, y0(1.12), y0(1.2), mz - 0.8, mz + 0.65);
  for (const sx of [-1, 1]) {
    c.bar('metal', [sx * 0.42, y0(1.22), mz + 0.1], [sx * 1.1, 0.33, mz], 0.11);
    c.bar('metal', [sx * 0.3, y0(1.18), mz - 0.55], [sx * 0.8, y0(0.72), mz - 0.02], 0.06);
    c.cylX('rubber', sx * 1.22, 0.33, mz, 0.33, 0.2, 10);
    c.cylX('metal', sx * 1.22, 0.33, mz, 0.16, 0.21, 6);
    c.span(belly, sx * 0.42, sx * 0.445, y0(0.78), y0(1.2), mz - 0.75, mz + 0.6);
  }

  if (stage === 'systems') systemsBays(c, dy);
}

/** Dark pick-up strip along the spine where the fin goes on. */
function finStrip(c: Kit, f0: number, f1: number, dy: number) {
  const a = spineAt(f0, dy), b = spineAt(f1, dy);
  const g = plate([[a.z, a.y + a.rt - 0.06], [a.z, a.y + a.rt + 0.02], [b.z, b.y + b.rt + 0.02], [b.z, b.y + b.rt - 0.06]], 0.16, { plane: 'zy' });
  c.add('dark', g);
}

/** Systems installation: access bays open with their doors up and harnesses showing. */
function systemsBays(c: Kit, dy: number) {
  const door = (hx: number, hy: number, z0: number, z1: number, wd: number, ang: number) => {
    c.with(new Matrix4().makeTranslation(hx, hy, 0).multiply(new Matrix4().makeRotationZ(ang)), () => {
      c.span('trim', 0, wd, 0, 0.03, z0, z1);
    });
  };
  // spine hatches
  for (const [f0, f1] of [[0.43, 0.5], [0.52, 0.585]]) {
    const s = spineAt((f0 + f1) / 2, dy);
    const yt = s.y + s.rt;
    c.span('dark', -0.22, 0.22, yt - 0.1, yt + 0.02, Z(f1), Z(f0));
    c.span('accent', -0.12, 0.05, yt + 0.02, yt + 0.06, Z(f1) + 0.15, Z(f0) - 0.25);
    door(0.22, yt + 0.02, Z(f1), Z(f0), 0.44, PI * 0.42);
  }
  // nose avionics bays on both sides, doors swung down
  for (const sx of [-1, 1]) {
    const s = at(0.16, dy);
    const xs = sx * (s.rx * 0.97);
    c.span('dark', xs - 0.06, xs + 0.06, s.y - 0.12, s.y + 0.2, Z(0.2), Z(0.125));
    c.span('accent', xs - 0.075, xs + 0.075, s.y - 0.02, s.y + 0.04, Z(0.19), Z(0.14));
    c.with(new Matrix4().makeTranslation(xs + sx * 0.06, s.y - 0.12, 0).multiply(new Matrix4().makeRotationZ(sx * PI * 0.08)), () => {
      c.span('trim', sx > 0 ? 0 : -0.03, sx > 0 ? 0.03 : 0, -0.4, 0, Z(0.2), Z(0.125));
    });
  }
}

// ---- cradles and fixtures ----

/**
 * Transport cradle under the fuselage: two base rails on castors, a cross beam per saddle,
 * and curved yellow pads hugging the belly at each station.
 */
function cradle(c: Kit, fs: number[], dy: number, halfW: number, zShift = 0, tow = true) {
  const zs = fs.map(f => Z(f) + zShift);
  const zA = Math.max(...zs) + 0.45, zB = Math.min(...zs) - 0.45;
  const rx = halfW - 0.14;
  for (const sx of [-1, 1]) {
    c.span('steel', sx * rx - 0.09, sx * rx + 0.09, 0.14, 0.32, zB, zA);
    for (const z of [zA - 0.18, zB + 0.18]) c.box('rubber', sx * rx, 0, z, 0.1, 0.24, 0.24);
  }
  if (tow) c.bar('steel', [0, 0.26, zA], [0, 0.26, zA + 0.7], 0.07);
  for (let i = 0; i < fs.length; i++) {
    const s = at(fs[i], dy);
    const z = zs[i];
    const rb = s.rb ?? s.rt;
    c.span('steel', -halfW + 0.05, halfW - 0.05, 0.3, 0.5, z - 0.12, z + 0.12);
    c.span('steel', -s.rx * 0.78, s.rx * 0.78, 0.5, s.y - rb * 0.8, z - 0.11, z + 0.11);
    const pad: Section = { ...s, z: z + 0.15, rx: s.rx + 0.035, rb: rb + 0.035 };
    c.add('accent', loftZ([pad, { ...pad, z: z - 0.15 }], 6, { arc: [PI + 0.55, PI * 2 - 0.55], caps: true }));
  }
}

/** One fuselage barrel between f0 and f1 with dark open ends. */
function barrel(c: Kit, f0: number, f1: number, dy: number) {
  const tip = f0 < 0.03;
  if (tip) {
    skin(c, body(f0, 0.12, dy), 'main');
    skin(c, body(0.12, f1, dy), 'main');
  } else skin(c, body(f0, f1, dy), 'main');
  for (const f of tip ? [f1] : [f0, f1]) {
    const s = at(f, dy);
    const inward = f === f0 ? -0.06 : 0.06;
    disc(c, 'dark', { ...s, z: s.z + inward }, 0.95, 0.03, 8);
  }
  // spine fairing over the part that carries it
  const s0 = Math.max(f0, 0.36), s1 = Math.min(f1, 0.88);
  if (s1 > s0 + 0.02) {
    const fs = [s0, ...SPINE.map(r => r[0]).filter(f => f > s0 + 1e-3 && f < s1 - 1e-3), s1];
    c.add('main', loftZ(fs.map(f => spineAt(f, dy)), 6, { arc: [0, PI], caps: true }));
  }
  if (f0 <= 0.31 && f1 >= 0.59) {
    for (const sx of [-1, 1]) {
      const secs = INTAKE.map(([f, x, y, rx, rt, rb]) => ({ z: Z(f), x: sx * x, y: y + dy, rx, rt, rb, p: 3 }));
      skin(c, secs, 'main', 'main', [false, true], 8);
      disc(c, 'dark', { ...secs[0], z: Z(0.316) }, 0.9, 0.05, 8);
    }
  }
  if (f0 < 0.2) {
    c.add('dark', loftZ(CANOPY.slice(0, 4).map(([f, y, rx]) => ({ z: Z(f), y: y + dy, rx: rx * 0.92, rt: 0.12, p: 2.2 })), 6, { arc: [0, PI], caps: true }));
  }
  // wing attachment faces
  const w0 = Math.max(f0, 0.425), w1 = Math.min(f1, 0.905);
  if (w1 > w0 + 0.02) {
    const fs = [w0, ...BODY.map(r => r[0]).filter(f => f > w0 + 1e-3 && f < w1 - 1e-3), w1];
    for (const sx of [-1, 1]) {
      const out: [number, number][] = fs.map(f => [sx * (at(f).rx + 0.04), Z(f)]);
      const g = plate([...out, [sx * 0.3, Z(w1)], [sx * 0.3, Z(w0)]], 0.16);
      g.translate(0, W_Y + dy, 0);
      c.add('dark', g);
    }
  }
  if (f1 > 0.8) finStrip(c, Math.max(f0, 0.6) + 0.01, 0.88, dy);
}

/** Single right-hand delta wing, root on the left, held flat on a fixture with a root-rib frame. */
function wingFixture(c: Kit) {
  const b = W_TIP_X - W_ROOT_X;
  const xo = -b / 2 - W_ROOT_X; // root at x = -b/2
  const zo = -(W_LE - W_ROOT / 2);
  const y = 1.25;
  c.with(new Matrix4().makeTranslation(xo, 0, zo), () => {
    surface(c, wingOutline(1), x => wingThick(x), y, 'main', 'main');
    wingSeams(c, 1, y);
    c.span('main', W_TIP_X, W_TIP_X + 0.06, y - 0.06, y + 0.07, W_TIP_LE - W_TIP - 0.3, W_TIP_LE + 0.62);
  });
  const rootX = -b / 2;
  // base frame
  const hz = 3.45;
  for (const x of [-2.15, 2.1]) c.span('steel', x - 0.1, x + 0.1, 0, 0.2, -hz, hz);
  for (const z of [-3.3, 0, 3.3]) c.span('steel', -2.15, 2.1, 0, 0.16, z - 0.09, z + 0.09);
  // root rib frame up to the top beam
  for (const z of [-3.25, 3.25]) c.span('steel', rootX - 0.34, rootX - 0.18, 0.2, 2.0, z - 0.1, z + 0.1);
  c.span('steel', rootX - 0.34, rootX - 0.18, 1.84, 2.0, -3.25, 3.25);
  c.span('steel', rootX - 0.3, rootX - 0.22, 0.2, 1.84, -0.05, 0.05);
  for (const z of [-2.6, -1.2, 0.2, 1.6, 2.9]) {
    c.span('accent', rootX - 0.2, rootX + 0.02, y - 0.16, y + 0.16, z - 0.12, z + 0.12);
    c.cylX('metal', rootX - 0.25, y, z, 0.05, 0.2, 8);
  }
  // under-wing supports with yellow contact pads
  const pts: [number, number][] = [[0.3, 0.55], [0.3, -2.0], [1.4, -0.9], [1.4, -2.9], [2.5, -2.4]];
  for (const [u, zc] of pts) {
    const x = rootX + u, t = wingThick(W_ROOT_X + u);
    c.box('steel', x, 0, zc, 0.24, 0.04, 0.24);
    c.box('steel', x, 0.04, zc, 0.12, y - t / 2 - 0.1, 0.12);
    c.box('accent', x, y - t / 2 - 0.06, zc, 0.2, 0.06, 0.2);
  }
}

// ---- fitting to the item box ----

function fitted(k: Kit, make: (c: Kit) => void) {
  const c = new Kit(1e4, 1e4, 1e4);
  make(c);
  const parts = c.build();
  const box = new Box3();
  for (const [, g] of parts) {
    g.computeBoundingBox();
    if (g.boundingBox) box.union(g.boundingBox);
  }
  if (box.isEmpty()) return;
  const sx = k.w / Math.max(1e-6, box.max.x - box.min.x);
  const sy = k.h / Math.max(1e-6, box.max.y - box.min.y);
  const sz = k.d / Math.max(1e-6, box.max.z - box.min.z);
  const m = new Matrix4()
    .makeTranslation(-k.w / 2 - box.min.x * sx, -box.min.y * sy, -k.d / 2 - box.min.z * sz)
    .multiply(new Matrix4().makeScale(sx, sy, sz));
  k.with(m, () => { for (const [role, g] of parts) k.add(role, g); });
}

const CRADLE_DY = 0;
const CRADLE_HALF_W = 1.55;

export const AIRCRAFT_BUILDERS: Record<AircraftShape, (k: Kit) => void> = {
  'fighter-sections': k => fitted(k, c => {
    const gap = 0.8;
    const parts: [number, number, number, number[]][] = [
      [0.022, 0.3, gap, [0.12, 0.25]], [0.3, 0.62, 0, [0.36, 0.56]], [0.62, 0.925, -gap, [0.67, 0.87]],
    ];
    for (const [f0, f1, dz, saddles] of parts) {
      c.with(new Matrix4().makeTranslation(0, 0, dz), () => barrel(c, f0, f1, CRADLE_DY));
      cradle(c, saddles, CRADLE_DY, CRADLE_HALF_W, dz, dz > 0);
    }
  }),
  'fighter-mated': k => fitted(k, c => {
    airframe(c, 'mated', CRADLE_DY);
    for (const f of [0.22, 0.52, 0.82]) cradle(c, [f], CRADLE_DY, CRADLE_HALF_W, 0, f < 0.3);
  }),
  'fighter-systems': k => fitted(k, c => airframe(c, 'systems')),
  'fighter-complete': k => fitted(k, c => airframe(c, 'complete')),
  'fighter-painted': k => fitted(k, c => airframe(c, 'painted')),
  'wing-panel': k => fitted(k, wingFixture),
  'fuselage-section': k => fitted(k, c => {
    barrel(c, 0.3, 0.62, CRADLE_DY);
    cradle(c, [0.36, 0.56], CRADLE_DY, CRADLE_HALF_W);
  }),
};
