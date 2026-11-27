import {
  Box3, BoxGeometry, BufferAttribute, BufferGeometry, CylinderGeometry, ExtrudeGeometry, Matrix4,
  Quaternion, Shape, SphereGeometry, TorusGeometry, Vector3,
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
