import {
  BoxGeometry, BufferGeometry, CanvasTexture, CatmullRomCurve3, CircleGeometry, Color, CylinderGeometry, Euler, Float32BufferAttribute,
  Group, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, Quaternion, SphereGeometry, TorusGeometry, TubeGeometry, Vector3,
  type Material, type Object3D,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { DIM, armQuat, handQuat, type Pose } from './pose';

// Low-poly fighter pilot in flight gear. Each bone carries one merged mesh coloured per vertex, so the whole
// figure is about twenty small draw calls with one shared material, plus the visor and a soft floor shadow.

const C = {
  suit: '#69735d',     // grey-green coverall
  suitDark: '#5a6450',
  gsuit: '#414a39',    // G-suit panels
  gsuitSeam: '#343b2e',
  strap: '#26292a',    // harness webbing
  metal: '#a3a9ae',
  vest: '#7c7651',     // life vest
  glove: '#2e2b28',
  boot: '#1c1d1f',
  sole: '#111214',
  helmet: '#c6cac5',
  helmetDark: '#8d938c',
  mask: '#555d52',
  hose: '#3a3f39',
  hoseRib: '#2a2e2a',
} as const;

const M4 = new Matrix4(), Q = new Quaternion(), EU = new Euler(), V = new Vector3(), SC = new Vector3();

/** Place a primitive in bone space and paint it. Returns a geometry ready to merge. */
function put(geo: BufferGeometry, color: string, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1): BufferGeometry {
  const g = geo;
  g.deleteAttribute('uv');
  M4.compose(V.set(x, y, z), Q.setFromEuler(EU.set(rx, ry, rz)), SC.set(sx, sy, sz));
  g.applyMatrix4(M4);
  const c = new Color(color), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new Float32BufferAttribute(a, 3));
  return g;
}

const box = (w: number, h: number, d: number) => new BoxGeometry(w, h, d);
const cyl = (rt: number, rb: number, h: number, seg = 8) => new CylinderGeometry(rt, rb, h, seg);
const sph = (r: number, ws = 10, hs = 7) => new SphereGeometry(r, ws, hs);

function merge(parts: BufferGeometry[]): BufferGeometry {
  const g = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!g) throw new Error('pilot geometry merge failed');
  g.computeBoundingSphere();
  return g;
}

/** Ribbed hose along a curve in bone space. */
function hose(points: [number, number, number][], parts: BufferGeometry[]) {
  const curve = new CatmullRomCurve3(points.map(p => new Vector3(...p)));
  parts.push(put(new TubeGeometry(curve, 10, 0.017, 6, false), C.hose));
  const up = new Vector3(0, 1, 0), t = new Vector3(), p = new Vector3(), q = new Quaternion(), e = new Euler();
  for (let i = 1; i < 6; i++) {
    const u = i / 6;
    curve.getPointAt(u, p);
    curve.getTangentAt(u, t);
    e.setFromQuaternion(q.setFromUnitVectors(up, t));
    parts.push(put(cyl(0.021, 0.021, 0.012, 6), C.hoseRib, p.x, p.y, p.z, e.x, e.y, e.z));
  }
}

export type BoneName =
  | 'hips' | 'spine' | 'chest' | 'torso' | 'head'
  | 'armL' | 'foreL' | 'handL' | 'fingersL' | 'armR' | 'foreR' | 'handR' | 'fingersR' | 'indexR'
  | 'thighL' | 'shinL' | 'footL' | 'thighR' | 'shinR' | 'footR';

interface Built { geos: Partial<Record<BoneName, BufferGeometry>>; visor: BufferGeometry }

function buildGeometry(): Built {
  const geos: Partial<Record<BoneName, BufferGeometry>> = {};

  // Pelvis: coverall seat, G-suit waist bladder, G-suit hose on the left hip.
  geos.hips = merge([
    put(box(0.31, 0.17, 0.2), C.suit, 0, -0.02, 0),
    put(box(0.33, 0.09, 0.22), C.gsuit, 0, 0.05, 0),
    put(box(0.045, 0.1, 0.012), C.strap, 0.085, -0.04, 0.104),
    put(box(0.045, 0.1, 0.012), C.strap, -0.085, -0.04, 0.104),
    put(cyl(0.016, 0.016, 0.16, 6), C.gsuitSeam, 0.175, -0.02, 0.03, 0.2, 0, 0.15),
    put(cyl(0.022, 0.022, 0.03, 6), C.metal, 0.17, 0.06, 0.02),
  ]);

  // Abdomen with the harness straps running down the front.
  geos.spine = merge([
    put(box(0.29, 0.21, 0.19), C.suit, 0, 0.09, 0),
    put(box(0.045, 0.21, 0.012), C.strap, 0.085, 0.09, 0.098),
    put(box(0.045, 0.21, 0.012), C.strap, -0.085, 0.09, 0.098),
    put(box(0.05, 0.04, 0.02), C.metal, 0.085, 0.02, 0.105),
    put(box(0.05, 0.04, 0.02), C.metal, -0.085, 0.02, 0.105),
  ]);

  // Chest: coverall, life vest lobes and collar, harness, oxygen hose up to the mask.
  const torso: BufferGeometry[] = [
    put(box(0.36, 0.3, 0.21), C.suit, 0, 0.12, 0),
    put(box(0.135, 0.21, 0.065), C.vest, 0.078, 0.1, 0.115),
    put(box(0.135, 0.21, 0.065), C.vest, -0.078, 0.1, 0.115),
    put(box(0.31, 0.25, 0.05), C.vest, 0, 0.12, -0.118),
    put(new TorusGeometry(0.1, 0.038, 6, 14), C.vest, 0, 0.275, 0.012, Math.PI / 2, 0, 0),
    put(box(0.045, 0.36, 0.014), C.strap, 0.085, 0.12, 0.152),
    put(box(0.045, 0.36, 0.014), C.strap, -0.085, 0.12, 0.152),
    put(box(0.045, 0.014, 0.24), C.strap, 0.105, 0.285, 0.015, 0, 0, -0.25),
    put(box(0.045, 0.014, 0.24), C.strap, -0.105, 0.285, 0.015, 0, 0, 0.25),
    put(box(0.045, 0.3, 0.012), C.strap, 0.085, 0.12, -0.147),
    put(box(0.045, 0.3, 0.012), C.strap, -0.085, 0.12, -0.147),
    put(box(0.26, 0.034, 0.014), C.strap, 0, 0.035, 0.153),
    put(box(0.052, 0.042, 0.022), C.metal, 0.085, 0.2, 0.162),
    put(box(0.052, 0.042, 0.022), C.metal, -0.085, 0.2, 0.162),
    put(cyl(0.024, 0.024, 0.03, 8), C.metal, 0.1, 0.07, 0.17, Math.PI / 2, 0, 0),
    put(cyl(0.05, 0.056, 0.06, 8), C.suitDark, 0, 0.275, 0),
  ];
  hose([[0.1, 0.075, 0.185], [0.085, 0.15, 0.215], [0.05, 0.22, 0.225], [0.02, 0.26, 0.215]], torso);
  geos.torso = merge(torso);

  // Head: flight helmet shell, ear cups, visor housing, oxygen mask with valve, straps and the hose start.
  const head: BufferGeometry[] = [
    put(cyl(0.05, 0.052, 0.08, 8), C.suitDark, 0, 0.02, 0),
    put(sph(0.132, 12, 9), C.helmet, 0, 0.14, -0.005, 0, 0, 0, 1, 1.06, 1.12),
    put(sph(0.05, 8, 6), C.helmetDark, 0.125, 0.11, -0.01, 0, 0, 0, 0.5, 1, 1),
    put(sph(0.05, 8, 6), C.helmetDark, -0.125, 0.11, -0.01, 0, 0, 0, 0.5, 1, 1),
    put(box(0.15, 0.024, 0.05), C.helmetDark, 0, 0.258, 0.062, -0.6, 0, 0),
    put(cyl(0.042, 0.062, 0.1, 8), C.mask, 0, 0.07, 0.122, Math.PI / 2 + 0.35, 0, 0),
    put(cyl(0.022, 0.027, 0.034, 8), C.hoseRib, 0, 0.052, 0.176, Math.PI / 2 + 0.35, 0, 0),
    put(box(0.012, 0.024, 0.1), C.strap, 0.068, 0.088, 0.075, 0, 0.55, 0),
    put(box(0.012, 0.024, 0.1), C.strap, -0.068, 0.088, 0.075, 0, -0.55, 0),
    put(box(0.02, 0.03, 0.03), C.metal, 0.105, 0.1, 0.04),
    put(box(0.02, 0.03, 0.03), C.metal, -0.105, 0.1, 0.04),
  ];
  hose([[0, 0.036, 0.185], [0.008, 0.0, 0.205], [0.016, -0.04, 0.215], [0.02, -0.06, 0.215]], head);
  geos.head = merge(head);

  for (const side of [1, -1] as const) {
    const s = side > 0 ? 'L' : 'R';
    // Upper arm, with a pen pocket on the left sleeve.
    const upper = [
      put(sph(0.068, 8, 6), C.suit, 0, -0.01, 0),
      put(cyl(0.058, 0.05, 0.27, 8), C.suit, 0, -0.145, 0),
    ];
    if (side > 0) upper.push(put(box(0.02, 0.08, 0.05), C.suitDark, 0.056, -0.13, 0.005));
    geos[`arm${s}`] = merge(upper);
    geos[`fore${s}`] = merge([
      put(sph(0.05, 8, 6), C.suit, 0, 0, 0),
      put(cyl(0.05, 0.043, 0.22, 8), C.suit, 0, -0.11, 0),
      put(cyl(0.052, 0.047, 0.075, 8), C.glove, 0, -0.225, 0),
    ]);
    geos[`hand${s}`] = merge([
      put(box(0.036, 0.085, 0.085), C.glove, 0, -0.042, 0),
      put(box(0.026, 0.056, 0.026), C.glove, -side * 0.008, -0.034, 0.05, -0.45, 0, 0),
    ]);
    geos[`fingers${s}`] = side > 0
      ? merge([put(box(0.03, 0.055, 0.082), C.glove, 0, -0.026, -0.002)])
      : merge([put(box(0.03, 0.055, 0.058), C.glove, 0, -0.026, -0.014)]);

    // Legs: coverall under G-suit panels, harness leg loops, pockets, boots.
    geos[`thigh${s}`] = merge([
      put(cyl(0.088, 0.066, 0.42, 8), C.suit, 0, -0.21, 0),
      put(cyl(0.095, 0.075, 0.3, 8), C.gsuit, 0, -0.205, 0),
      put(box(0.012, 0.28, 0.03), C.gsuitSeam, side * 0.088, -0.2, 0),
      put(box(0.03, 0.12, 0.1), C.gsuit, side * 0.096, -0.19, 0.012),
      put(cyl(0.097, 0.095, 0.035, 10), C.strap, 0, -0.045, 0),
    ]);
    geos[`shin${s}`] = merge([
      put(sph(0.064, 8, 6), C.suit, 0, 0, 0),
      put(cyl(0.064, 0.052, 0.36, 8), C.suit, 0, -0.18, 0),
      put(cyl(0.071, 0.059, 0.24, 8), C.gsuit, 0, -0.15, 0),
      put(box(0.01, 0.22, 0.026), C.gsuitSeam, side * 0.066, -0.15, 0),
      put(cyl(0.063, 0.061, 0.13, 8), C.boot, 0, -0.345, 0),
    ]);
    geos[`foot${s}`] = merge([
      put(box(0.105, 0.075, 0.26), C.boot, 0, -0.04, 0.05),
      put(box(0.112, 0.02, 0.272), C.sole, 0, -0.07, 0.05),
    ]);
  }
  geos.indexR = merge([put(box(0.024, 0.058, 0.022), C.glove, 0, -0.028, 0)]);

  // Dark visor over the upper face, on the helmet front.
  const visor = new SphereGeometry(0.1355, 14, 6, Math.PI / 2 - 1.1, 2.2, 0.78, 0.93);
  visor.applyMatrix4(M4.compose(V.set(0, 0.14, -0.005), Q.identity(), SC.set(1, 1.06, 1.12)));
  return { geos, visor };
}

let built: Built | null = null;
let mats: { body: Material; visor: Material; shadow: Material | null } | null = null;

function materials() {
  if (!mats) {
    mats = {
      body: new MeshStandardMaterial({ vertexColors: true, roughness: 0.84, metalness: 0.04, flatShading: true }),
      visor: new MeshStandardMaterial({ color: '#12161c', roughness: 0.1, metalness: 0.8, envMapIntensity: 1.6 }),
      shadow: null,
    };
  }
  return mats;
}

function shadowMaterial(): Material {
  const m = materials();
  if (!m.shadow) {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, 'rgba(0,0,0,0.42)');
    g.addColorStop(0.55, 'rgba(0,0,0,0.18)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    m.shadow = new MeshBasicMaterial({ map: new CanvasTexture(c), transparent: true, depthWrite: false, toneMapped: false });
  }
  return m.shadow;
}

const noRaycast = () => {};

export interface PilotModel {
  /** Place this in the world: feet at its origin, facing +Z. */
  root: Group;
  bones: Record<BoneName, Group>;
  /** Fade the figure (only for figures made with `fade`). Hidden at 0. */
  setOpacity: (o: number) => void;
  /** Free what this figure owns; shared geometry and materials stay for the session. */
  dispose: () => void;
}

/** A new pilot figure. With `fade`, it gets its own materials so it can fade out on its own. */
export function createPilot(opts: { fade?: boolean } = {}): PilotModel {
  built ??= buildGeometry();
  const shared = materials();
  const m = opts.fade ? { body: shared.body.clone(), visor: shared.visor.clone() } : shared;
  const own: Material[] = opts.fade ? [m.body, m.visor] : [];
  const root = new Group();
  root.name = 'pilot';
  const bones = {} as Record<BoneName, Group>;
  const bone = (name: BoneName, parent: Object3D, x: number, y: number, z: number) => {
    const g = new Group();
    g.name = name;
    g.position.set(x, y, z);
    parent.add(g);
    bones[name] = g;
    const geo = built!.geos[name];
    if (geo) {
      const mesh = new Mesh(geo, m.body);
      mesh.raycast = noRaycast;
      g.add(mesh);
    }
    return g;
  };
  const hips = bone('hips', root, 0, DIM.hipY, 0);
  const spine = bone('spine', hips, 0, DIM.spineY, 0);
  const chest = bone('chest', spine, 0, DIM.chestY, 0);
  bone('torso', chest, 0, 0, 0);
  const head = bone('head', chest, 0, DIM.neckY, 0);
  const visor = new Mesh(built.visor, m.visor);
  visor.raycast = noRaycast;
  head.add(visor);
  for (const side of [1, -1] as const) {
    const s = side > 0 ? 'L' : 'R';
    const arm = bone(`arm${s}`, chest, side * DIM.shoulderX, DIM.shoulderY, 0);
    const fore = bone(`fore${s}`, arm, 0, -DIM.upper, 0);
    const hand = bone(`hand${s}`, fore, 0, -DIM.fore, 0);
    bone(`fingers${s}`, hand, 0, -0.082, side > 0 ? 0 : -0.01);
    if (side < 0) bone('indexR', hand, 0, -0.082, 0.03);
    const thigh = bone(`thigh${s}`, hips, side * DIM.hipX, DIM.hipJointY, 0);
    const shin = bone(`shin${s}`, thigh, 0, -DIM.thigh, 0);
    bone(`foot${s}`, shin, 0, -DIM.shin, 0);
  }
  let disc: Mesh | null = null;
  if (typeof document !== 'undefined') {
    const mat = opts.fade ? shadowMaterial().clone() : shadowMaterial();
    if (opts.fade) own.push(mat);
    const shadow = new Mesh(new CircleGeometry(0.42, 20), mat);
    disc = shadow;
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.004;
    shadow.scale.set(1, 0.75, 1);
    shadow.raycast = noRaycast;
    shadow.renderOrder = -1;
    root.add(shadow);
  }
  let shown = 1;
  const setOpacity = (o: number) => {
    if (!opts.fade || o === shown) return;
    shown = o;
    root.visible = o > 0.01;
    for (const mat of own) {
      mat.opacity = o;
      const t = o < 0.999 || mat === disc?.material;
      if (mat.transparent !== t) { mat.transparent = t; mat.needsUpdate = true; }
    }
  };
  const dispose = () => {
    disc?.geometry.dispose();
    for (const mat of own) mat.dispose();
  };
  return { root, bones, setOpacity, dispose };
}

/** Write a pose onto the figure's bones. */
export function applyPose(m: PilotModel, p: Pose) {
  const b = m.bones;
  b.hips.position.set(p.hipX, DIM.hipY + p.hipY, p.hipZ);
  b.hips.rotation.set(p.hipPitch, p.hipYaw, p.hipRoll, 'YXZ');
  b.spine.rotation.set(p.spinePitch, p.spineYaw, p.spineRoll, 'YXZ');
  const br = p.breath;
  b.torso.scale.set(1 + 0.012 * br, 1 + 0.01 * br, 1 + 0.035 * br);
  b.head.rotation.set(p.headPitch, p.headYaw, p.headRoll, 'YXZ');

  armQuat(p.lSwing, p.lYaw, p.lPitch, p.lTwist, b.armL.quaternion);
  armQuat(p.rSwing, p.rYaw, p.rPitch, p.rTwist, b.armR.quaternion);
  b.armL.position.y = b.armR.position.y = DIM.shoulderY + 0.006 * br;
  b.foreL.rotation.set(-p.lElbow, 0, 0);
  b.foreR.rotation.set(-p.rElbow, 0, 0);
  handQuat(1, p.lWristRoll, p.lWristFlex, b.handL.quaternion);
  handQuat(-1, p.rWristRoll, p.rWristFlex, b.handR.quaternion);
  b.fingersL.rotation.set(0, 0, -1.45 * clamp01(p.lGrip));
  b.fingersR.rotation.set(0, 0, 1.45 * clamp01(p.rGrip));
  b.indexR.rotation.set(0, 0, 1.45 * clamp01(p.rGrip) * (1 - clamp01(p.rIndex)));

  b.thighL.rotation.set(-p.lThigh, 0, p.lThighOut);
  b.thighR.rotation.set(-p.rThigh, 0, -p.rThighOut);
  b.shinL.rotation.set(p.lKnee, 0, 0);
  b.shinR.rotation.set(p.rKnee, 0, 0);
  b.footL.rotation.set(p.lAnkle, 0, 0);
  b.footR.rotation.set(p.rAnkle, 0, 0);
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** World position of the right index fingertip (for the pointing beam). */
export function fingertip(m: PilotModel, out: Vector3): Vector3 {
  return m.bones.indexR.localToWorld(out.set(0, -0.06, 0));
}
