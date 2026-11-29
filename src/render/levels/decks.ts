import * as THREE from 'three';
import type { Hall, Zone } from '../../core/types';
import { bounds, pointInPoly } from '../../core/geometry';
import { DECK_SLAB, elevationFor, levelCount, levelHeight, parkingLayout, type Rect } from '../../core/levels';

// Merged geometry for the decks of a multi-deck building: four buffers for the whole stack, whatever its size.
// World X = plan x, world Z = plan y. Storey k runs from deck k's floor to the underside of deck k + 1.

const BARRIER = 1.0;   // edge barrier height above a deck
const BARRIER_T = 0.2;
const RAMP_T = 0.25;
const RAMP_KERB = 0.9;
const COLUMN = { x: 0.35, z: 0.6 };
const SPAN = 7.5;      // column spacing along x: every third bay line
const CORE_T = 0.25;
const LINE = 0.1;      // painted line width

export const DECK_PALETTE = {
  light: { body: '#f4f2ee', cap: '#bcb6ac', plan: '#2f343c', top: '#eceae6', ramp: '#dedad3', line: '#a3a9b2', stripe: '#e8b100' },
  dark: { body: '#2c323e', cap: '#7c8596', plan: '#c3cad6', top: '#1b1f28', ramp: '#232835', line: '#4f5869', stripe: '#c99a06' },
};

type Pal = typeof DECK_PALETTE.light;
/** On the site at night the car park keeps the light concrete of the other buildings' cladding. */
const SITE_DUSK: Pal = { body: '#a8adb4', cap: '#8c929a', plan: '#c3cad6', top: '#70767e', ramp: '#62686f', line: '#a3a9b1', stripe: '#b08a10' };
type V = [number, number, number];

/** Flat-shaded triangles with vertex colours, appended quad by quad. */
class Mesher {
  private pos: number[] = [];
  private nor: number[] = [];
  private col: number[] = [];
  private c = new THREE.Color();

  /** Quad a-b-c-d, counter-clockwise seen from the side it faces. */
  quad(a: V, b: V, c: V, d: V, color: string) {
    this.tri(a, b, c, color);
    this.tri(a, c, d, color);
  }

  tri(a: V, b: V, c: V, color: string) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    this.c.set(color);
    for (const p of [a, b, c]) {
      this.pos.push(p[0], p[1], p[2]);
      this.nor.push(nx, ny, nz);
      this.col.push(this.c.r, this.c.g, this.c.b);
    }
  }

  /** Horizontal polygon facing up at height y (any simple outline). */
  flat(poly: { x: number; y: number }[], y: number, color: string) {
    const pts = poly.map(p => new THREE.Vector2(p.x, p.y));
    for (const [i, j, k] of THREE.ShapeUtils.triangulateShape(pts, [])) {
      const a: V = [pts[i].x, y, pts[i].y], b: V = [pts[j].x, y, pts[j].y], c: V = [pts[k].x, y, pts[k].y];
      // Keep the face pointing up whatever the outline's winding.
      if ((b[0] - a[0]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[0] - a[0]) < 0) this.tri(a, b, c, color);
      else this.tri(a, c, b, color);
    }
  }

  rect(r: Rect, y: number, color: string) {
    this.quad([r.x0, y, r.y0], [r.x0, y, r.y1], [r.x1, y, r.y1], [r.x1, y, r.y0], color);
  }

  get empty() { return this.pos.length === 0; }

  geometry(): THREE.BufferGeometry | null {
    if (this.empty) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.computeBoundingSphere();
    return g;
  }
}

/**
 * A block over a plan rectangle with its own base and top height at each corner (x0z0, x1z0, x1z1, x0z1),
 * so ramps and their kerbs slope. The top face goes to `top` (caps or deck surfaces), the rest to `body`.
 */
function block(body: Mesher, top: Mesher | null, r: Rect, yb: number[], yt: number[], color: string, topColor: string) {
  const xz: [number, number][] = [[r.x0, r.y0], [r.x1, r.y0], [r.x1, r.y1], [r.x0, r.y1]];
  const B = xz.map(([x, z], i): V => [x, yb[i], z]);
  const T = xz.map(([x, z], i): V => [x, yt[i], z]);
  if (top) top.quad(T[0], T[3], T[2], T[1], topColor);
  body.quad(B[0], B[1], B[2], B[3], color);
  body.quad(B[1], T[1], T[2], B[2], color);
  body.quad(B[0], B[3], T[3], T[0], color);
  body.quad(B[3], B[2], T[2], T[3], color);
  body.quad(B[0], T[0], T[1], B[1], color);
}

const box = (body: Mesher, top: Mesher | null, r: Rect, y0: number, y1: number, color: string, topColor: string) =>
  block(body, top, r, [y0, y0, y0, y0], [y1, y1, y1, y1], color, topColor);

/** The parts of a rectangle outside a hole. */
function minus(r: Rect, h: Rect | null): Rect[] {
  if (!h || h.x1 <= r.x0 || h.x0 >= r.x1 || h.y1 <= r.y0 || h.y0 >= r.y1) return [r];
  const out: Rect[] = [
    { x0: r.x0, y0: r.y0, x1: r.x1, y1: h.y0 },
    { x0: r.x0, y0: h.y1, x1: r.x1, y1: r.y1 },
    { x0: r.x0, y0: Math.max(r.y0, h.y0), x1: h.x0, y1: Math.min(r.y1, h.y1) },
    { x0: h.x1, y0: Math.max(r.y0, h.y0), x1: r.x1, y1: Math.min(r.y1, h.y1) },
  ];
  return out.filter(q => q.x1 - q.x0 > 1e-3 && q.y1 - q.y0 > 1e-3);
}

/** Mix two colours the way a translucent decal over the floor reads on screen (in sRGB, not linear light). */
function blend(a: string, b: string, t: number): string {
  const ca = new THREE.Color(a).getRGB(new THREE.Color(), THREE.SRGBColorSpace), cb = new THREE.Color(b).getRGB(new THREE.Color(), THREE.SRGBColorSpace);
  return `#${new THREE.Color().setRGB(ca.r + (cb.r - ca.r) * t, ca.g + (cb.g - ca.g) * t, ca.b + (cb.b - ca.b) * t, THREE.SRGBColorSpace).getHexString()}`;
}
const blocks = (z: Zone) => z.kind === 'corridor' || z.kind === 'keepout' || !!z.hard;

/** Painted lines along the long edges of a corridor, just inside it. */
function stripes(m: Mesher, z: Zone, y: number, color: string) {
  const poly = z.polygon, b = bounds(poly);
  const minDim = Math.min(b.x1 - b.x0, b.y1 - b.y0);
  const cx = poly.reduce((s, p) => s + p.x, 0) / poly.length, cy = poly.reduce((s, p) => s + p.y, 0) / poly.length;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], c = poly[(i + 1) % poly.length];
    const dx = c.x - a.x, dy = c.y - a.y, L = Math.hypot(dx, dy);
    if (L < minDim * 1.5) continue;
    let nx = -dy / L, ny = dx / L;
    if ((cx - a.x) * nx + (cy - a.y) * ny < 0) { nx = -nx; ny = -ny; }
    const o0 = 0.06, o1 = 0.06 + 0.08;
    m.flat([
      { x: a.x + nx * o0, y: a.y + ny * o0 }, { x: c.x + nx * o0, y: c.y + ny * o0 },
      { x: c.x + nx * o1, y: c.y + ny * o1 }, { x: a.x + nx * o1, y: a.y + ny * o1 },
    ], y, color);
  }
}

export interface DeckGeometry {
  /** Columns, barriers, slab edges and undersides, ramps and stair walls (lit). */
  body: THREE.BufferGeometry | null;
  /** Top faces of barriers, columns and walls: the dark cut line in plan. */
  caps: THREE.BufferGeometry | null;
  /** Deck and ramp surfaces. */
  tops: THREE.BufferGeometry | null;
  /** Painted bays, aisle tints and ramp arrows. */
  marks: THREE.BufferGeometry | null;
}

export interface DeckOpts {
  parking: boolean;
  dark: boolean;
  /** Flat plan colours for the cut lines. */
  plan?: boolean;
  /** Seen from the site: the ground deck and its walls are drawn too, the stair core in the building's colour. */
  site?: { accent: string };
}

/** Everything drawn for a multi-deck hall above its ground floor (which the hall floor and walls already draw inside). */
export function buildDecks(hall: Hall, zones: Zone[], { parking, dark, plan = false, site }: DeckOpts): DeckGeometry {
  const pal: Pal = site && dark ? SITE_DUSK : DECK_PALETTE[dark ? 'dark' : 'light'];
  const body = new Mesher(), caps = new Mesher(), tops = new Mesher(), marks = new Mesher();
  const n = levelCount(hall), lh = levelHeight(hall), W = hall.width, D = hall.depth;
  const e = (k: number) => elevationFor(k, hall);
  const lay = parking ? parkingLayout(hall) : null;
  const ramp = lay?.ramp ?? null, stairs = lay?.stairs ?? null;
  const cap = plan ? pal.plan : pal.cap, under = blend(pal.body, '#000000', 0.12);
  const all: Rect = { x0: 0, y0: 0, x1: W, y1: D };
  const core = site ? blend(pal.body, site.accent, 0.55) : pal.body;

  // From the site: a plinth for the ground deck and the hall's own walls, open at their openings.
  if (site) {
    box(body, tops, { x0: -0.3, y0: -0.3, x1: W + 0.3, y1: D + 0.3 }, -0.15, 0, under, pal.top);
    for (const w of hall.walls) {
      const along = Math.abs(w.a.y - w.b.y) < 1e-3, across = Math.abs(w.a.x - w.b.x) < 1e-3;
      if (!along && !across) continue;
      const s0 = along ? Math.min(w.a.x, w.b.x) : Math.min(w.a.y, w.b.y), s1 = along ? Math.max(w.a.x, w.b.x) : Math.max(w.a.y, w.b.y);
      const c = along ? w.a.y : w.a.x, h = w.thickness / 2;
      const gaps = hall.openings
        .filter(o => (along ? Math.abs(o.a.y - c) < 0.2 && Math.abs(o.b.y - c) < 0.2 : Math.abs(o.a.x - c) < 0.2 && Math.abs(o.b.x - c) < 0.2))
        .map(o => (along ? [Math.min(o.a.x, o.b.x), Math.max(o.a.x, o.b.x)] : [Math.min(o.a.y, o.b.y), Math.max(o.a.y, o.b.y)]))
        .sort((a, b) => a[0] - b[0]);
      let at = s0;
      for (const [g0, g1] of [...gaps, [s1, s1]]) {
        if (g0 - at > 0.05) box(body, caps, along ? { x0: at, y0: c - h, x1: g0, y1: c + h } : { x0: c - h, y0: at, x1: c + h, y1: g0 }, 0, w.height, pal.body, cap);
        at = Math.max(at, g1);
      }
    }
  }

  // Deck slabs above the ground, open over the ramp.
  for (let k = 1; k < n; k++) {
    for (const r of minus(all, ramp)) {
      box(body, null, r, e(k) - DECK_SLAB, e(k) - 0.002, under, '');
      tops.rect(r, e(k), pal.top);
    }
  }

  // Edge barriers round each upper deck; round the ramp opening on its long sides, and its far end on the top deck.
  const t = BARRIER_T;
  for (let k = 1; k < n; k++) {
    const y0 = e(k), y1 = e(k) + BARRIER;
    for (const r of [{ x0: 0, y0: 0, x1: W, y1: t }, { x0: 0, y0: D - t, x1: W, y1: D }, { x0: 0, y0: t, x1: t, y1: D - t }, { x0: W - t, y0: t, x1: W, y1: D - t }]) {
      box(body, caps, r, y0, y1, pal.body, cap);
    }
    if (ramp) {
      box(body, caps, { x0: ramp.x0, y0: ramp.y0 - t, x1: ramp.x1, y1: ramp.y0 }, y0, y1, pal.body, cap);
      box(body, caps, { x0: ramp.x0, y0: ramp.y1, x1: ramp.x1, y1: ramp.y1 + t }, y0, y1, pal.body, cap);
      if (k === n - 1) box(body, caps, { x0: ramp.x0 - t, y0: ramp.y0 - t, x1: ramp.x0, y1: ramp.y1 + t }, y0, y1, pal.body, cap);
    }
  }

  // One ramp per storey, rising towards +x, with a kerb wall along each side and arrows painted up the slope.
  if (ramp) {
    for (let k = 0; k < n - 1; k++) {
      const lo = e(k), hi = e(k + 1);
      const ys = [lo, hi, hi, lo];
      block(body, tops, ramp, ys.map(y => y - RAMP_T), ys, under, pal.ramp);
      for (const side of [{ ...ramp, y1: ramp.y0 + 0.15 }, { ...ramp, y0: ramp.y1 - 0.15 }]) {
        block(body, caps, side, ys, ys.map(y => y + RAMP_KERB), pal.body, cap);
      }
      const at = (x: number) => lo + ((x - ramp.x0) / (ramp.x1 - ramp.x0)) * (hi - lo) + 0.012;
      const cz = (ramp.y0 + ramp.y1) / 2, hw = Math.min(1.6, (ramp.y1 - ramp.y0) * 0.25);
      for (const f of [0.25, 0.5, 0.75]) {
        const x = ramp.x0 + f * (ramp.x1 - ramp.x0), tip: V = [x + 0.9, at(x + 0.9), cz];
        for (const s of [-1, 1]) {
          const a: V = [x, at(x), cz + s * hw], b: V = [x + 0.22, at(x + 0.22), cz + s * hw];
          const tipIn: V = [tip[0] - 0.22, at(tip[0] - 0.22), cz];
          if (s < 0) marks.quad(a, tipIn, tip, b, pal.line);
          else marks.quad(a, b, tip, tipIn, pal.line);
        }
      }
    }
  }

  // Columns on a 7.5 m grid, kept out of aisles, ramps and other no-go zones; long-span rows in a garage.
  const blocked = zones.filter(blocks);
  const free = (x: number, z: number) => !blocked.some(zn => pointInPoly({ x, y: z }, zn.polygon));
  const xs: number[] = [];
  for (let x = 0; x <= W + 1e-6; x += SPAN) xs.push(Math.min(W - COLUMN.x / 2 - t, Math.max(COLUMN.x / 2 + t, x)));
  const z0 = COLUMN.z / 2 + t, z1 = D - COLUMN.z / 2 - t, rowsZ = Math.max(2, Math.ceil(D / 8) + 1);
  const zs: number[] = lay?.rows.length
    ? [...new Set([z0, z1, ...lay.rows.filter(r => r.y0 > 0 && r.rotation === 0).map(r => r.y0)])]
    : Array.from({ length: rowsZ }, (_, i) => z0 + (i * (z1 - z0)) / (rowsZ - 1));
  for (let k = 0; k < n - 1; k++) {
    for (const x of xs) for (const z of zs) {
      if (!free(x, z) || (stairs && x > stairs.x0 - 0.5 && z < stairs.y1 + 0.5)) continue;
      box(body, caps, { x0: x - COLUMN.x / 2, y0: z - COLUMN.z / 2, x1: x + COLUMN.x / 2, y1: z + COLUMN.z / 2 }, e(k), e(k + 1) - DECK_SLAB, pal.body, cap);
    }
  }

  // Stair core: walls storey by storey (so a cut shows their tops), a door towards the aisle, a roof over the top deck.
  if (stairs) {
    const s = { x0: stairs.x0 + 0.1, y0: stairs.y0 + t, x1: stairs.x1 - t, y1: stairs.y1 };
    const door = { x0: s.x0 + 1, x1: s.x0 + 2.2 };
    const walls: Rect[] = [
      { x0: s.x0, y0: s.y0, x1: s.x1, y1: s.y0 + CORE_T },
      { x0: s.x0, y0: s.y0, x1: s.x0 + CORE_T, y1: s.y1 },
      { x0: s.x1 - CORE_T, y0: s.y0, x1: s.x1, y1: s.y1 },
      { x0: s.x0, y0: s.y1 - CORE_T, x1: door.x0, y1: s.y1 },
      { x0: door.x1, y0: s.y1 - CORE_T, x1: s.x1, y1: s.y1 },
    ];
    for (let k = 0; k < n; k++) {
      const top = k < n - 1 ? e(k + 1) - DECK_SLAB : e(k) + lh - DECK_SLAB;
      for (const r of walls) box(body, caps, r, e(k), top, core, cap);
      box(body, caps, { x0: door.x0, y0: s.y1 - CORE_T, x1: door.x1, y1: s.y1 }, e(k) + 2.2, top, core, cap);
    }
    box(body, caps, s, e(n - 1) + lh - DECK_SLAB, e(n - 1) + lh, core, cap);
  }

  // Each upper deck repeats the ground floor's zones; every deck gets its bay lines.
  const hole = ramp ? bounds([{ x: ramp.x0, y: ramp.y0 }, { x: ramp.x1, y: ramp.y1 }]) : null;
  const inHole = (z: Zone) => {
    if (!hole) return false;
    const b = bounds(z.polygon);
    return b.x0 >= hole.x0 - 0.05 && b.x1 <= hole.x1 + 0.05 && b.y0 >= hole.y0 - 0.05 && b.y1 <= hole.y1 + 0.05;
  };
  for (let k = 0; k < n; k++) {
    const y = e(k);
    if (k > 0 || site) {
      zones.forEach((z, i) => {
        if (z.polygon.length < 3 || (k > 0 && inHole(z))) return;
        const corridor = z.kind === 'corridor';
        marks.flat(z.polygon, y + 0.006 + i * 0.0005, blend(pal.top, z.color, corridor ? 0.1 : dark ? 0.12 : 0.18));
        if (corridor) stripes(marks, z, y + 0.012, pal.stripe);
      });
    }
    for (const r of lay?.rows ?? []) {
      const nb = Math.round((r.x1 - r.x0) / 2.5);
      // Cars face their aisle: the lines run from the back of the bay to the aisle edge.
      const back = r.rotation === 0 ? r.y0 : r.y1, front = r.rotation === 0 ? r.y1 : r.y0;
      const zb = back + Math.sign(front - back) * 0.25;
      for (let i = 0; i <= nb; i++) {
        const x = r.x0 + i * 2.5;
        marks.rect({ x0: x - LINE / 2, y0: Math.min(zb, front), x1: x + LINE / 2, y1: Math.max(zb, front) }, y + 0.016, pal.line);
      }
    }
  }

  return { body: body.geometry(), caps: caps.geometry(), tops: tops.geometry(), marks: marks.geometry() };
}
