import {
  Box3, BoxGeometry, BufferAttribute, BufferGeometry, CylinderGeometry, ExtrudeGeometry, Matrix4,
  Quaternion, Shape, ShapeUtils, SphereGeometry, TorusGeometry, Vector2, Vector3,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** Material slots a procedural model can use. Colours are resolved in materials.ts. */
export type Role =
  | 'main' | 'mainDark' | 'edge' | 'steel' | 'metal' | 'trim' | 'dark' | 'rubber' | 'glass' | 'accent'
  | 'wood' | 'cardboard' | 'crateA' | 'crateB' | 'crateC' | 'skin' | 'cloth' | 'screen' | 'led'
  | 'bottle' | 'panel' | 'stripe';

/** Hazard stripe period in metres: one yellow and one black band. */
const STRIPE_PERIOD = 0.16;

export type V3 = [number, number, number];
export type Built = [Role, BufferGeometry][];

const UP = new Vector3(0, 1, 0);

/**
 * Small builder for low-poly models in local item space:
 * footprint centred at the origin, base at y = 0, w along X, d along Z, h up, front = +Z.
 * Parts are merged per material role, so a whole model costs a handful of draw calls.
 */
export class Kit {
  readonly w: number;
  readonly d: number;
  readonly h: number;
  private parts = new Map<Role, BufferGeometry[]>();
  private m = new Matrix4();
  private stack: Matrix4[] = [];

  constructor(w: number, d: number, h: number) {
    this.w = w; this.d = d; this.h = h;
  }

  add(role: Role, g: BufferGeometry) {
    g.applyMatrix4(this.m);
    const flat = g.index ? g.toNonIndexed() : g;
    if (flat !== g) g.dispose();
    if (flat.getAttribute('uv')) flat.deleteAttribute('uv');
    if (role === 'stripe') {
      // Diagonal bands in model space, so stripes keep a fixed width on any box.
      const p = flat.getAttribute('position');
      const uv = new Float32Array(p.count * 2);
      for (let i = 0; i < p.count; i++) uv[i * 2] = (p.getX(i) + p.getY(i) + p.getZ(i)) / STRIPE_PERIOD;
      flat.setAttribute('uv', new BufferAttribute(uv, 2));
    }
    const list = this.parts.get(role);
    if (list) list.push(flat); else this.parts.set(role, [flat]);
  }

  /** Run fn with an extra transform applied to every part it adds. */
  with(mat: Matrix4, fn: () => void) {
    this.stack.push(this.m);
    this.m = this.m.clone().multiply(mat);
    fn();
    this.m = this.stack.pop() as Matrix4;
  }

  /** Box whose base centre is at (x, y0, z). */
  box(role: Role, x: number, y0: number, z: number, sx: number, sy: number, sz: number) {
    if (sx <= 0 || sy <= 0 || sz <= 0) return;
    const g = new BoxGeometry(sx, sy, sz);
    g.translate(x, y0 + sy / 2, z);
    this.add(role, g);
  }

  /** Box between two corners. */
  span(role: Role, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) {
    this.box(role, (x0 + x1) / 2, Math.min(y0, y1), (z0 + z1) / 2, Math.abs(x1 - x0), Math.abs(y1 - y0), Math.abs(z1 - z0));
  }

  /** Vertical cylinder (optionally tapered) with its base at (x, y0, z). */
  cyl(role: Role, x: number, y0: number, z: number, r: number, h: number, seg = 12, rTop = r) {
    if (h <= 0 || r <= 0) return;
    const g = new CylinderGeometry(rTop, r, h, seg);
    g.translate(x, y0 + h / 2, z);
    this.add(role, g);
  }

  /** Cylinder lying along X, centred at (cx, cy, cz). */
  cylX(role: Role, cx: number, cy: number, cz: number, r: number, len: number, seg = 12) {
    if (len <= 0 || r <= 0) return;
    const g = new CylinderGeometry(r, r, len, seg);
    g.rotateZ(Math.PI / 2);
    g.translate(cx, cy, cz);
    this.add(role, g);
  }

  /** Cylinder lying along Z, centred at (cx, cy, cz). */
  cylZ(role: Role, cx: number, cy: number, cz: number, r: number, len: number, seg = 12) {
    if (len <= 0 || r <= 0) return;
    const g = new CylinderGeometry(r, r, len, seg);
    g.rotateX(Math.PI / 2);
    g.translate(cx, cy, cz);
    this.add(role, g);
  }

  sphere(role: Role, x: number, y: number, z: number, r: number, ws = 10, hs = 7) {
    const g = new SphereGeometry(r, ws, hs);
    g.translate(x, y, z);
    this.add(role, g);
  }

  /** Flattened half sphere: a dished tank head or a hard hat. */
  dome(role: Role, x: number, y: number, z: number, r: number, height: number, down = false, seg = 14) {
    const g = new SphereGeometry(r, seg, 4, 0, Math.PI * 2, 0, Math.PI / 2);
    g.scale(1, height / r, 1);
    if (down) g.rotateX(Math.PI);
    g.translate(x, y, z);
    this.add(role, g);
  }

  /** Square-section bar from a to b. */
  bar(role: Role, a: V3, b: V3, tx: number, tz = tx) {
    const dir = new Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const len = dir.length();
    if (len < 1e-6) return;
    const g = new BoxGeometry(tx, len, tz);
    g.applyQuaternion(new Quaternion().setFromUnitVectors(UP, dir.normalize()));
    g.translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
    this.add(role, g);
  }

  /** Prism: a (z, y) profile extruded along X from x0 to x1. */
  prismX(role: Role, pts: [number, number][], x0: number, x1: number) {
    const s = new Shape();
    pts.forEach(([z, y], i) => (i ? s.lineTo(-z, y) : s.moveTo(-z, y)));
    s.closePath();
    const g = new ExtrudeGeometry(s, { depth: x1 - x0, bevelEnabled: false });
    g.rotateY(Math.PI / 2);
    g.translate(x0, 0, 0);
    this.add(role, g);
  }

  /** Curved open panel along X: part of a cylinder of radius R, centred on the top. */
  arcX(role: Role, x0: number, x1: number, yc: number, zc: number, R: number, arc: number, seg = 18) {
    const g = new CylinderGeometry(R, R, x1 - x0, seg, 1, true, Math.PI / 2 - arc / 2, arc);
    g.rotateZ(Math.PI / 2);
    g.translate((x0 + x1) / 2, yc, zc);
    this.add(role, g);
  }

  /** Curved rib in the YZ plane matching arcX. */
  ribX(role: Role, x: number, yc: number, zc: number, R: number, arc: number, tube: number) {
    const g = new TorusGeometry(R, tube, 4, 14, arc);
    g.rotateZ(Math.PI / 2 - arc / 2);
    g.rotateY(Math.PI / 2);
    g.translate(x, yc, zc);
    this.add(role, g);
  }

  /** Merge per role and make sure nothing pokes outside the item's size box. */
  build(): Built {
    const out: Built = [];
    for (const [role, list] of this.parts) {
      const g = list.length === 1 ? list[0] : mergeGeometries(list, false);
      if (list.length > 1) list.forEach(p => p.dispose());
      if (g) out.push([role, g]);
    }
    fitInside(out, this.w, this.d, this.h);
    return out;
  }
}

function fitInside(parts: Built, w: number, d: number, h: number) {
  if (!parts.length) return;
  const box = new Box3();
  for (const [, g] of parts) {
    g.computeBoundingBox();
    if (g.boundingBox) box.union(g.boundingBox);
  }
  const eps = 1e-3;
  const lo = [-w / 2, 0, -d / 2];
  const hi = [w / 2, h, d / 2];
  const mn = [box.min.x, box.min.y, box.min.z];
  const mx = [box.max.x, box.max.y, box.max.z];
  let needed = false;
  const sc = [1, 1, 1];
  const off = [0, 0, 0];
  for (let a = 0; a < 3; a++) {
    if (mn[a] >= lo[a] - eps && mx[a] <= hi[a] + eps) continue;
    needed = true;
    const size = mx[a] - mn[a];
    const room = hi[a] - lo[a];
    const s = size > room ? room / size : 1;
    const c = (mn[a] + mx[a]) / 2;
    const half = (size * s) / 2;
    const target = Math.min(hi[a] - half, Math.max(lo[a] + half, c));
    sc[a] = s;
    off[a] = target - c * s;
  }
  if (!needed) return;
  const m = new Matrix4().makeTranslation(off[0], off[1], off[2]).multiply(new Matrix4().makeScale(sc[0], sc[1], sc[2]));
  for (const [, g] of parts) {
    g.applyMatrix4(m);
    g.computeBoundingBox();
    g.computeBoundingSphere();
  }
}

// ---- geometry cache (shared by identical items; bounded) ----

const cache = new Map<string, Built>();
const LIMIT = 320;

export function cachedModel(key: string, make: () => Built): Built {
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const built = make();
  cache.set(key, built);
  if (cache.size > LIMIT) {
    const oldest = cache.keys().next().value as string;
    // Three re-uploads a disposed geometry if something still draws it, so eviction is safe.
    cache.get(oldest)?.forEach(([, g]) => g.dispose());
    cache.delete(oldest);
  }
  return built;
}

// ---- contact shadow geometry: a 9-slice quad so the soft edge has a fixed width in metres ----

const shadowCache = new Map<string, BufferGeometry>();

export function shadowGeometry(w: number, d: number, round: boolean): BufferGeometry {
  const key = `${w.toFixed(3)}|${d.toFixed(3)}|${round ? 1 : 0}`;
  const hit = shadowCache.get(key);
  if (hit) return hit;
  const m = Math.min(w, d);
  const pad = Math.min(0.4, Math.max(0.1, 0.1 + 0.08 * m));
  const inset = round ? m / 2 : Math.min(0.12, m * 0.2);
  const xs = [-w / 2 - pad, -w / 2 + inset, w / 2 - inset, w / 2 + pad];
  const zs = [-d / 2 - pad, -d / 2 + inset, d / 2 - inset, d / 2 + pad];
  const uv = [0, 0.5, 0.5, 1];
  const pos: number[] = [];
  const uvs: number[] = [];
  for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) { pos.push(xs[i], 0, zs[j]); uvs.push(uv[i], uv[j]); }
  const idx: number[] = [];
  for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) {
    const a = j * 4 + i, b = a + 1, c = a + 4, e = c + 1;
    idx.push(a, c, b, b, c, e);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  g.setIndex(idx);
  g.computeBoundingSphere();
  if (shadowCache.size > 400) {
    shadowCache.forEach(old => old.dispose());
    shadowCache.clear();
  }
  shadowCache.set(key, g);
  return g;
}

// ---- lofted bodies and flat plates (aircraft, hulls, fairings) ----

/** One cross-section of a lofted body: an oval centred at (x, y) in the plane z. */
export interface Section {
  z: number;
  y: number;
  x?: number;
  /** Half width. */
  rx: number;
  /** Half height above the centre. */
  rt: number;
  /** Half height below the centre (defaults to rt). */
  rb?: number;
  /** Superellipse exponent: 2 is an ellipse, larger is boxier. */
  p?: number;
}

/**
 * Body lofted along Z through oval cross-sections, seg points around each one. arc limits the
 * sections to an angle range in radians (0 = +X side, PI/2 = top), e.g. [0, PI] for the upper half.
 * Ends get flat fan caps unless caps says otherwise ([first, last] in the order given).
 */
export function loftZ(sections: Section[], seg = 10, opts: { arc?: [number, number]; caps?: boolean | [boolean, boolean] } = {}): BufferGeometry {
  const full = !opts.arc;
  const [a0, a1] = opts.arc ?? [0, Math.PI * 2];
  const n = full ? seg : seg + 1;
  const pos: number[] = [];
  const pw = (v: number, e: number) => Math.sign(v) * Math.pow(Math.abs(v), e);
  for (const s of sections) {
    const e = 2 / (s.p ?? 2);
    const rb = s.rb ?? s.rt;
    for (let j = 0; j < n; j++) {
      const t = a0 + ((a1 - a0) * j) / seg;
      const c = Math.cos(t), si = Math.sin(t);
      pos.push((s.x ?? 0) + s.rx * pw(c, e), s.y + (si >= 0 ? s.rt : rb) * pw(si, e), s.z);
    }
  }
  const m = sections.length;
  const fwd = m < 2 || sections[m - 1].z >= sections[0].z;
  const idx: number[] = [];
  const tri = (a: number, b: number, c: number, flip: boolean) => (flip ? idx.push(a, c, b) : idx.push(a, b, c));
  for (let i = 0; i < m - 1; i++) {
    for (let j = 0; j < seg; j++) {
      const j1 = full ? (j + 1) % n : j + 1;
      const a = i * n + j, b = i * n + j1, c = (i + 1) * n + j, d = (i + 1) * n + j1;
      tri(a, b, c, !fwd);
      tri(b, d, c, !fwd);
    }
  }
  const caps = opts.caps ?? true;
  const [capA, capB] = Array.isArray(caps) ? caps : [caps, caps];
  const cap = (i: number, towardsLow: boolean) => {
    const s = sections[i];
    if (s.rx < 1e-4 && s.rt < 1e-4) return;
    const ci = pos.length / 3;
    const rb = s.rb ?? s.rt;
    pos.push(s.x ?? 0, full ? s.y + (s.rt - rb) * 0.3 : s.y, s.z);
    for (let j = 0; j < seg; j++) {
      const j1 = full ? (j + 1) % n : j + 1;
      tri(ci, i * n + j1, i * n + j, !towardsLow);
    }
  };
  if (m >= 2) {
    if (capA) cap(0, fwd);
    if (capB) cap(m - 1, !fwd);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/**
 * Flat part cut from a 2D outline with thickness: wings, canards, fins, gussets.
 * plane 'xz': outline points are (x, z), thickness along Y. plane 'zy': points are (z, y), thickness along X.
 * thick may vary per point (thick root, thin tip). align 0.5 centres the plate on the plane,
 * 0 builds it upwards (or towards +X) from the plane and 1 hangs it below.
 */
export function plate(
  outline: [number, number][],
  thick: number | ((u: number, v: number) => number),
  opts: { plane?: 'xz' | 'zy'; align?: number } = {},
): BufferGeometry {
  const plane = opts.plane ?? 'xz';
  const align = opts.align ?? 0.5;
  let pts = outline.map(([u, v]) => new Vector2(u, v));
  if (ShapeUtils.isClockWise(pts)) pts = pts.reverse();
  const N = pts.length;
  const pos: number[] = [];
  const put = (u: number, v: number, n: number) => (plane === 'xz' ? pos.push(u, n, v) : pos.push(n, v, u));
  for (const p of pts) {
    const t = typeof thick === 'number' ? thick : thick(p.x, p.y);
    put(p.x, p.y, t * (1 - align));
  }
  for (const p of pts) {
    const t = typeof thick === 'number' ? thick : thick(p.x, p.y);
    put(p.x, p.y, -t * align);
  }
  // Both planes map (u, v, n) to a left-handed frame, so every triangle is wound the other way round.
  const idx: number[] = [];
  const tri = (a: number, b: number, c: number) => idx.push(a, c, b);
  for (const [a, b, c] of ShapeUtils.triangulateShape(pts, [])) {
    const ccw = (pts[b].x - pts[a].x) * (pts[c].y - pts[a].y) - (pts[b].y - pts[a].y) * (pts[c].x - pts[a].x) > 0;
    const [p, q] = ccw ? [b, c] : [c, b];
    tri(a, p, q);
    tri(N + a, N + q, N + p);
  }
  for (let i = 0; i < N; i++) {
    const j = (i + 1) % N;
    tri(N + i, N + j, j);
    tri(N + i, j, i);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
