import {
  BackSide, Bone, BoxGeometry, BufferGeometry, CanvasTexture, CapsuleGeometry, CatmullRomCurve3, CircleGeometry, Color, CylinderGeometry,
  DataTexture, Euler, Float32BufferAttribute, Group, InstancedMesh, LatheGeometry, Matrix4, Mesh, MeshBasicMaterial, MeshToonMaterial,
  NearestFilter, Quaternion, RedFormat, ShaderMaterial, Skeleton, SkinnedMesh, SphereGeometry, TorusGeometry, TubeGeometry,
  Uint16BufferAttribute, Vector2, Vector3, type Material, type Object3D,
} from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { DIM, armQuat, handQuat, type Pose } from './pose';
import { GLINT_OFF, type Face, type FaceMode } from './face';

// A slightly cartoonish fighter pilot: rounded grey flight helmet with a raised visor housing, a dark mirrored
// visor, a light grey oxygen mask with a pulsing valve and a ribbed hose to the chest, olive flight suit with
// harness and life-vest collar. Toon shading with a few light steps and a thin dark ink line.
//
// The whole body is one skinned mesh (every part rides rigidly on one bone) plus one inked hull, so the figure
// costs a handful of draw calls: body, ink, visor, valve, status light, hose rings and their ink, floor shadow.

const C = {
  suit: '#6f7d45',
  suitDark: '#5b6738',
  gsuit: '#535e33',
  strap: '#363a30',
  metal: '#aeb5bb',
  vest: '#858450',
  glove: '#3b3732',
  boot: '#2b2c2f',
  sole: '#18191b',
  helmet: '#c3c8cc',
  helmetLight: '#d3d7da',
  helmetDark: '#8f979e',
  liner: '#383d43',
  mask: '#b9c0c4',
  maskRim: '#7b848b',
  maskStrap: '#3a3f45',
  valve: '#4b5258',
  hose: '#5c646a',
  ink: '#1c2016',
} as const;

/** Thickness of the ink line in metres. */
export const INK = 0.007;
/** Helmet size against a plain head, for a friendly big-helmet look. */
export const HELMET_SCALE = 1.15;
/** Helmet centre above the neck pivot. */
const HELMET_Y = 0.14;
/** Helmet shell radius before scaling, and its proportions (taller and longer than wide). */
const R = 0.132;
const SHELL = [1, 1.05, 1.1] as const;
/** Rings in the oxygen hose. */
export const HOSE_RINGS = 18;

const M4 = new Matrix4(), Q = new Quaternion(), EU = new Euler(), V = new Vector3(), SC = new Vector3();
const Z = new Vector3(0, 0, 1);

/** Place a primitive in bone space and paint it. Parts are inked unless marked with `detail`. */
function put(src: BufferGeometry, color: string, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1): BufferGeometry {
  for (const k of Object.keys(src.attributes)) if (k !== 'position' && k !== 'normal') src.deleteAttribute(k);
  // Everything merges as indexed geometry (rounded boxes come unindexed).
  const geo = src.index ? src : mergeVertices(src, 1e-5);
  if (geo !== src) src.dispose();
  M4.compose(V.set(x, y, z), Q.setFromEuler(EU.set(rx, ry, rz)), SC.set(sx, sy, sz));
  geo.applyMatrix4(M4);
  const c = new Color(color), n = geo.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new Float32BufferAttribute(a, 3));
  geo.userData.ink = true;
  return geo;
}
/** A small part that gets no ink line of its own (straps, buckles, seams). */
const detail = (g: BufferGeometry) => { g.userData.ink = false; return g; };

const rbox = (w: number, h: number, d: number, r = Math.min(w, h, d) * 0.3, seg = 1) => new RoundedBoxGeometry(w, h, d, seg, r);
const box = (w: number, h: number, d: number) => new BoxGeometry(w, h, d);
const cap = (r: number, len: number, rs = 9, cs = 3) => new CapsuleGeometry(r, len, cs, rs);
const cyl = (rt: number, rb: number, h: number, seg = 12) => new CylinderGeometry(rt, rb, h, seg);
const sph = (r: number, ws = 12, hs = 8) => new SphereGeometry(r, ws, hs);

/** Point on the helmet shell (helmet space, before scaling): polar angle from the top, azimuth with front at PI/2. */
function shellPoint(theta: number, phi: number, k = 1, out = new Vector3()): Vector3 {
  const r = R * k;
  return out.set(-r * Math.cos(phi) * Math.sin(theta) * SHELL[0], r * Math.cos(theta) * SHELL[1], r * Math.sin(phi) * Math.sin(theta) * SHELL[2]);
}

/** Part of the helmet shell, scaled to the shell's proportions. */
function shellPatch(k: number, ws: number, hs: number, phi0: number, phiLen: number, th0: number, thLen: number, color: string, stretchZ = 1) {
  const g = new SphereGeometry(R * k, ws, hs, phi0, phiLen, th0, thLen);
  return put(g, color, 0, 0, 0, 0, 0, 0, SHELL[0], SHELL[1], SHELL[2] * stretchZ);
}

/** Round tube along points. */
function tube(points: Vector3[], radius: number, color: string, segs = 20, radial = 6) {
  return put(new TubeGeometry(new CatmullRomCurve3(points), segs, radius, radial, false), color);
}

/** Flat strap from a to b, its face turned away from `centre`. */
function strap(a: Vector3, b: Vector3, w: number, t: number, color: string, centre = new Vector3()) {
  const d = new Vector3().subVectors(b, a), len = d.length();
  const yAx = d.normalize();
  const out = new Vector3().addVectors(a, b).multiplyScalar(0.5).sub(centre);
  const zAx = out.addScaledVector(yAx, -out.dot(yAx)).normalize();
  const xAx = new Vector3().crossVectors(yAx, zAx);
  const g = new RoundedBoxGeometry(w, len, t, 1, t * 0.45);
  for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
  g.applyMatrix4(new Matrix4().makeBasis(xAx, yAx, zAx).setPosition(V.addVectors(a, b).multiplyScalar(0.5)));
  return detail(put(g, color));
}

export type BoneName =
  | 'hips' | 'spine' | 'chest' | 'torso' | 'head'
  | 'armL' | 'foreL' | 'handL' | 'fingersL' | 'armR' | 'foreR' | 'handR' | 'fingersR' | 'indexR'
  | 'thighL' | 'shinL' | 'footL' | 'thighR' | 'shinR' | 'footR';

/** Skeleton layout: parent and offset from it in the rest pose. */
const RIG: [BoneName, BoneName | null, number, number, number][] = [
  ['hips', null, 0, DIM.hipY, 0],
  ['spine', 'hips', 0, DIM.spineY, 0],
  ['chest', 'spine', 0, DIM.chestY, 0],
  ['torso', 'chest', 0, 0, 0],
  ['head', 'chest', 0, DIM.neckY, 0],
  ['armL', 'chest', DIM.shoulderX, DIM.shoulderY, 0],
  ['foreL', 'armL', 0, -DIM.upper, 0],
  ['handL', 'foreL', 0, -DIM.fore, 0],
  ['fingersL', 'handL', 0, -0.082, 0],
  ['armR', 'chest', -DIM.shoulderX, DIM.shoulderY, 0],
  ['foreR', 'armR', 0, -DIM.upper, 0],
  ['handR', 'foreR', 0, -DIM.fore, 0],
  ['fingersR', 'handR', 0, -0.082, -0.01],
  ['indexR', 'handR', 0, -0.082, 0.03],
  ['thighL', 'hips', DIM.hipX, DIM.hipJointY, 0],
  ['shinL', 'thighL', 0, -DIM.thigh, 0],
  ['footL', 'shinL', 0, -DIM.shin, 0],
  ['thighR', 'hips', -DIM.hipX, DIM.hipJointY, 0],
  ['shinR', 'thighR', 0, -DIM.thigh, 0],
  ['footR', 'shinR', 0, -DIM.shin, 0],
];
const BONE_INDEX = new Map(RIG.map(([n], i) => [n, i]));

/** Bone positions in the figure frame in the rest pose. */
function restPositions(): Record<BoneName, Vector3> {
  const out = {} as Record<BoneName, Vector3>;
  for (const [name, parent, x, y, z] of RIG) out[name] = new Vector3(x, y, z).add(parent ? out[parent] : new Vector3());
  return out;
}

// ---- helmet layout (helmet space: centre at the origin, front +Z, before HELMET_SCALE) ----

const MASK_TILT = 0.35;
/** Mask axis: forward, tilted down. */
const MASK_AXIS = new Vector3(0, -Math.sin(MASK_TILT), Math.cos(MASK_TILT));
/** Below the mask axis, in the face's vertical plane. */
const MASK_DOWN = new Vector3(0, -Math.cos(MASK_TILT), -Math.sin(MASK_TILT));
const MASK_BASE = new Vector3(0, -0.052, 0.118);
/** Mask size against its first sketch. */
const MASK_K = 0.86;
const VALVE_AT = MASK_BASE.clone().addScaledVector(MASK_AXIS, 0.097 * MASK_K);
const HOSE_OUT = MASK_BASE.clone().addScaledVector(MASK_AXIS, 0.045 * MASK_K).addScaledVector(MASK_DOWN, 0.062 * MASK_K);
const LED_AT = shellPoint(0.6, Math.PI / 2 + 0.95, 1.06);

/** Helmet space to head-bone space. */
const helmetToHead = (v: Vector3, out = new Vector3()) => out.copy(v).multiplyScalar(HELMET_SCALE).add(V.set(0, HELMET_Y, 0));
const HELMET_M = new Matrix4().compose(new Vector3(0, HELMET_Y, 0), new Quaternion(), new Vector3(HELMET_SCALE, HELMET_SCALE, HELMET_SCALE));

/** Hose ends: start under the mask (head space), end at the chest port (chest space). */
export const HOSE_START = helmetToHead(HOSE_OUT.clone().addScaledVector(MASK_DOWN, 0.012));
export const HOSE_END = new Vector3(0.035, 0.12, 0.172);

function helmetParts(): BufferGeometry[] {
  const parts: BufferGeometry[] = [];
  // Shell, ear cups, and the dark liner around the face opening.
  parts.push(put(sph(R, 26, 16), C.helmet, 0, 0, 0, 0, 0, 0, ...SHELL));
  for (const s of [1, -1]) parts.push(put(sph(0.058, 10, 8), C.helmetDark, s * 0.124, -0.022, -0.01, 0, 0, 0, 0.45, 1, 1));
  parts.push(detail(shellPatch(1.006, 14, 7, Math.PI / 2 - 0.62, 1.24, 1.5, 0.8, C.liner)));

  // Visor housing: a raised cover over the front of the crown with a rolled lower lip and a ridge down the middle.
  parts.push(detail(shellPatch(1.035, 26, 6, Math.PI / 2 - 1.3, 2.6, 0.2, 0.66, C.helmetLight)));
  const lip: Vector3[] = [];
  for (let i = 0; i <= 16; i++) lip.push(shellPoint(0.86, Math.PI / 2 - 1.3 + (2.6 * i) / 16, 1.035));
  parts.push(detail(tube(lip, 0.0105, C.helmetLight, 26, 6)));
  for (const p of [lip[0], lip[16]]) parts.push(detail(put(sph(0.0105, 8, 6), C.helmetLight, p.x, p.y, p.z)));
  const ridge: Vector3[] = [];
  for (let i = 0; i <= 12; i++) ridge.push(shellPoint(-0.8 + (1.72 * i) / 12, Math.PI / 2, 1.005));
  parts.push(detail(tube(ridge, 0.0125, C.helmetLight, 22, 7)));
  for (const p of [ridge[0], ridge[12]]) parts.push(detail(put(sph(0.0125, 8, 6), C.helmetLight, p.x, p.y, p.z)));

  // Oxygen mask: a rounded cup with a darker rim, the valve body at its tip and the hose connector below.
  const profile = [[0.064, -0.01], [0.067, 0.012], [0.063, 0.035], [0.053, 0.056], [0.039, 0.072], [0.024, 0.081], [0, 0.084]]
    .map(([r, h]) => new Vector2(r * MASK_K, h * MASK_K));
  const b = MASK_BASE;
  parts.push(put(new LatheGeometry(profile, 18), C.mask, b.x, b.y, b.z, Math.PI / 2 + MASK_TILT, 0, 0, 1.12, 1, 1.06));
  parts.push(detail(put(new TorusGeometry(0.065 * MASK_K, 0.011, 6, 22), C.maskRim, b.x, b.y, b.z, MASK_TILT, 0, 0, 1.12, 1.06, 1)));
  const vb = MASK_BASE.clone().addScaledVector(MASK_AXIS, 0.084 * MASK_K);
  parts.push(detail(put(cyl(0.024, 0.028, 0.024, 16), C.valve, vb.x, vb.y, vb.z, Math.PI / 2 + MASK_TILT)));
  const ho = HOSE_OUT;
  parts.push(detail(put(cyl(0.021, 0.023, 0.026, 12), C.valve, ho.x, ho.y, ho.z, -(Math.PI - MASK_TILT))));
  // Straps from the mask sides back to the bayonet fittings on the helmet.
  for (const s of [1, -1]) {
    const a = new Vector3(s * 0.062, -0.058, 0.134), bay = new Vector3(s * 0.12, -0.04, 0.07);
    parts.push(strap(a, bay, 0.024, 0.012, C.maskStrap));
    parts.push(detail(put(rbox(0.018, 0.034, 0.038, 0.007), C.metal, bay.x, bay.y, bay.z, 0, s * 0.55, 0)));
  }
  for (const g of parts) g.applyMatrix4(HELMET_M);
  return parts;
}

type Geos = Partial<Record<BoneName, BufferGeometry[]>>;

function bodyParts(): Geos {
  const g: Geos = {};

  // Pelvis: coverall seat, G-suit waist, harness leg straps.
  g.hips = [
    put(rbox(0.31, 0.19, 0.21, 0.06, 2), C.suit, 0, -0.02, 0),
    put(rbox(0.33, 0.085, 0.225, 0.035), C.gsuit, 0, 0.05, 0),
    detail(put(box(0.045, 0.1, 0.012), C.strap, 0.085, -0.04, 0.107)),
    detail(put(box(0.045, 0.1, 0.012), C.strap, -0.085, -0.04, 0.107)),
  ];

  // Abdomen with the harness straps.
  g.spine = [
    put(rbox(0.29, 0.22, 0.19, 0.06, 2), C.suit, 0, 0.09, 0),
    detail(put(box(0.045, 0.22, 0.012), C.strap, 0.085, 0.09, 0.098)),
    detail(put(box(0.045, 0.22, 0.012), C.strap, -0.085, 0.09, 0.098)),
  ];

  // Chest: coverall, life-vest lobes and collar, harness, the hose port.
  g.torso = [
    put(rbox(0.38, 0.3, 0.22, 0.075, 2), C.suit, 0, 0.12, 0),
    put(sph(1, 14, 10), C.vest, 0.08, 0.1, 0.108, 0, 0, 0, 0.074, 0.108, 0.042),
    put(sph(1, 14, 10), C.vest, -0.08, 0.1, 0.108, 0, 0, 0, 0.074, 0.108, 0.042),
    detail(put(rbox(0.31, 0.25, 0.05, 0.02), C.vest, 0, 0.12, -0.118)),
    put(new TorusGeometry(0.105, 0.046, 8, 20), C.vest, 0, 0.275, 0.008, Math.PI / 2, 0, 0, 1.06, 1, 1),
    detail(put(box(0.042, 0.31, 0.016), C.strap, 0.085, 0.105, 0.15)),
    detail(put(box(0.042, 0.31, 0.016), C.strap, -0.085, 0.105, 0.15)),
    detail(put(box(0.046, 0.3, 0.014), C.strap, 0.085, 0.12, -0.147)),
    detail(put(box(0.046, 0.3, 0.014), C.strap, -0.085, 0.12, -0.147)),
    detail(put(box(0.27, 0.034, 0.016), C.strap, 0, 0.035, 0.152)),
    detail(put(cyl(0.024, 0.027, 0.026, 12), C.valve, HOSE_END.x, HOSE_END.y, HOSE_END.z - 0.012, Math.PI / 2)),
    detail(put(cyl(0.052, 0.058, 0.07, 12), C.suitDark, 0, 0.275, 0)),
  ];

  g.head = [detail(put(cyl(0.05, 0.054, 0.08, 10), C.suitDark, 0, 0.02, 0)), ...helmetParts()];

  for (const side of [1, -1] as const) {
    const s = side > 0 ? 'L' : 'R';
    // Round shoulders and soft limbs.
    g[`arm${s}`] = [
      put(sph(0.078), C.suit, 0, -0.005, 0),
      put(cap(0.058, 0.2), C.suit, 0, -0.14, 0),
    ];
    g[`fore${s}`] = [
      put(cap(0.05, 0.17), C.suit, 0, -0.1, 0),
      put(cyl(0.055, 0.05, 0.075, 12), C.glove, 0, -0.225, 0),
    ];
    g[`hand${s}`] = [
      put(rbox(0.042, 0.09, 0.088, 0.018), C.glove, 0, -0.044, 0),
      detail(put(cap(0.014, 0.03, 6, 2), C.glove, -side * 0.008, -0.034, 0.052, -0.45, 0, 0)),
    ];
    g[`fingers${s}`] = [side > 0 ? put(rbox(0.032, 0.056, 0.084, 0.012), C.glove, 0, -0.026, -0.002) : put(rbox(0.032, 0.056, 0.06, 0.012), C.glove, 0, -0.026, -0.014)];

    // Legs: coverall under G-suit panels, harness leg loops, boots.
    g[`thigh${s}`] = [
      put(cap(0.086, 0.3), C.suit, 0, -0.21, 0),
      put(rbox(0.034, 0.13, 0.1, 0.014), C.suitDark, side * 0.088, -0.2, 0.012),
      detail(put(cyl(0.09, 0.088, 0.035, 14), C.strap, 0, -0.05, 0)),
    ];
    g[`shin${s}`] = [
      detail(put(sph(0.066, 10, 6), C.suit, 0, 0, 0)),
      put(cap(0.064, 0.24), C.suit, 0, -0.16, 0),
      put(cap(0.066, 0.07), C.boot, 0, -0.34, 0),
    ];
    g[`foot${s}`] = [
      put(rbox(0.11, 0.08, 0.27, 0.035, 2), C.boot, 0, -0.04, 0.05),
      put(rbox(0.116, 0.022, 0.28, 0.009), C.sole, 0, -0.07, 0.05),
    ];
  }
  g.indexR = [detail(put(cap(0.012, 0.035, 6, 2), C.glove, 0, -0.028, 0))];
  return g;
}

/** Ink shell for a part: its surface pushed out along smoothed normals, drawn inside out. */
function inkShell(g: BufferGeometry, t: number): BufferGeometry {
  const plain = new BufferGeometry();
  plain.setAttribute('position', g.getAttribute('position').clone());
  if (g.index) plain.setIndex(g.index.clone());
  const m = mergeVertices(plain, 1e-4);
  plain.dispose();
  m.computeVertexNormals();
  const p = m.attributes.position, n = m.attributes.normal;
  for (let i = 0; i < p.count; i++) p.setXYZ(i, p.getX(i) + n.getX(i) * t, p.getY(i) + n.getY(i) * t, p.getZ(i) + n.getZ(i) * t);
  return m;
}

function skin(g: BufferGeometry, bone: number) {
  const n = g.attributes.position.count, idx = new Uint16Array(n * 4), w = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) { idx[i * 4] = bone; w[i * 4] = 1; }
  g.setAttribute('skinIndex', new Uint16BufferAttribute(idx, 4));
  g.setAttribute('skinWeight', new Float32BufferAttribute(w, 4));
  return g;
}

function merge(parts: BufferGeometry[]): BufferGeometry {
  const g = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!g) throw new Error('pilot geometry merge failed');
  g.computeBoundingSphere();
  return g;
}

export interface PilotStats { parts: number; inked: number; perBone: Partial<Record<BoneName, number>> }

interface Built {
  body: BufferGeometry; ink: BufferGeometry; visor: BufferGeometry; valve: BufferGeometry; led: BufferGeometry;
  ring: BufferGeometry; ringInk: BufferGeometry; stats: PilotStats;
}

function buildGeometry(): Built {
  const rest = restPositions();
  const geos = bodyParts();
  const body: BufferGeometry[] = [], ink: BufferGeometry[] = [];
  const stats: PilotStats = { parts: 0, inked: 0, perBone: {} };
  for (const [name] of RIG) {
    const list = geos[name];
    if (!list) continue;
    const bi = BONE_INDEX.get(name)!, o = rest[name];
    stats.perBone[name] = list.length;
    for (const part of list) {
      part.translate(o.x, o.y, o.z);
      stats.parts++;
      if (part.userData.ink) { ink.push(skin(inkShell(part, INK), bi)); stats.inked++; }
      body.push(skin(part, bi));
    }
  }

  // Visor: part of a sphere just outside the shell, a little fuller at the front, tucked under the housing lip.
  const visor = new SphereGeometry(R * 1.065, 24, 10, Math.PI / 2 - 1.2, 2.4, 0.82, 0.9);
  visor.scale(SHELL[0], SHELL[1], SHELL[2] * 1.02).applyMatrix4(HELMET_M);
  visor.computeBoundingSphere();

  const valve = new CylinderGeometry(0.02, 0.021, 0.012, 16);
  const led = new SphereGeometry(0.0085, 10, 8);
  const ring = new TorusGeometry(0.016, 0.0078, 5, 10);
  const ringInk = new TorusGeometry(0.016, 0.0078 + INK * 0.8, 4, 8);
  for (const g of [valve, led, ring, ringInk]) { g.deleteAttribute('uv'); g.computeBoundingSphere(); }
  return { body: merge(body), ink: merge(ink), visor, valve, led, ring, ringInk, stats };
}

let built: Built | null = null;
const geometry = () => (built ??= buildGeometry());

/** Part counts of the shared figure geometry (for checks). */
export const pilotStats = () => geometry().stats;

// ---- materials ----

let ramp: DataTexture | null = null;
/** Four light steps for the toon shading. */
export function toonRamp(): DataTexture {
  if (!ramp) {
    const data = new Uint8Array([92, 158, 218, 255]);
    ramp = new DataTexture(data, data.length, 1, RedFormat);
    ramp.minFilter = ramp.magFilter = NearestFilter;
    ramp.generateMipmaps = false;
    ramp.needsUpdate = true;
  }
  return ramp;
}

const VISOR_VS = /* glsl */ `
varying vec2 vUv;
varying vec3 vN;
varying vec3 vV;
void main() {
  vUv = uv;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vN = normalize(normalMatrix * normal);
  vV = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;

// Dark smoked visor: a deep gradient, a soft sky band in the reflection, a bright rim at grazing
// angles, a fixed cartoon gleam and a streak that sweeps across when uGlint moves.
const VISOR_FS = /* glsl */ `
uniform float uGlint;
uniform float uOpacity;
uniform vec3 uDeep;
uniform vec3 uLow;
uniform vec3 uSky;
uniform vec3 uRim;
varying vec2 vUv;
varying vec3 vN;
varying vec3 vV;
void main() {
  float u = vUv.x, v = vUv.y;
  vec3 col = mix(uLow, uDeep, smoothstep(0.05, 0.8, v));
  float sky = smoothstep(0.6, 0.82, v) * (1.0 - smoothstep(0.93, 1.0, v));
  col += uSky * sky * 0.5;
  float f = pow(1.0 - clamp(dot(normalize(vN), normalize(vV)), 0.0, 1.0), 3.0);
  col += uRim * f * 0.5;
  vec2 d = (vUv - vec2(0.3, 0.72)) * vec2(1.0, 1.9);
  col += vec3(1.0) * (1.0 - smoothstep(0.03, 0.07, length(d))) * 0.8;
  float s = u + 0.45 * v;
  float g = exp(-pow((s - uGlint) / 0.045, 2.0)) + 0.55 * exp(-pow((s - uGlint + 0.12) / 0.018, 2.0));
  col += vec3(1.0, 0.98, 0.92) * g * 0.9;
  gl_FragColor = vec4(col, uOpacity);
  #include <colorspace_fragment>
}`;

function visorMaterial() {
  return new ShaderMaterial({
    vertexShader: VISOR_VS,
    fragmentShader: VISOR_FS,
    uniforms: {
      uGlint: { value: GLINT_OFF },
      uOpacity: { value: 1 },
      uDeep: { value: new Color('#0d1118') },
      uLow: { value: new Color('#3a4a5c') },
      uSky: { value: new Color('#9cc4e6') },
      uRim: { value: new Color('#a9c9e8') },
    },
  });
}

let shadowTex: CanvasTexture | null = null;
function shadowMaterial(): Material {
  if (!shadowTex) {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, 'rgba(0,0,0,0.42)');
    g.addColorStop(0.55, 'rgba(0,0,0,0.18)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    shadowTex = new CanvasTexture(c);
  }
  return new MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false, toneMapped: false });
}

const LED_COLORS: Record<FaceMode, Color> = {
  idle: new Color('#4ade80'), listen: new Color('#38bdf8'), think: new Color('#fbbf24'), talk: new Color('#4ade80'),
};
const LED_OFF = new Color('#2a2f2c');
const VALVE_GLOW = new Color('#7fdcff');

const noRaycast = () => {};

interface Gear {
  visor: ShaderMaterial;
  valve: Mesh;
  valveMat: MeshToonMaterial;
  ledMat: MeshBasicMaterial;
  hose: InstancedMesh;
  hoseInk: InstancedMesh;
  /** Sideways and forward hose sway in metres. */
  sway: Vector2;
}

export interface PilotModel {
  /** Place this in the world: feet at its origin, facing +Z. */
  root: Group;
  bones: Record<BoneName, Object3D>;
  /** Fade the figure (only for figures made with `fade`). Hidden at 0. */
  setOpacity: (o: number) => void;
  /** Free what this figure owns; shared geometry stays for the session. */
  dispose: () => void;
  gear: Gear;
}

/**
 * A new pilot figure. With `fade`, it can fade out on its own. `exposure` darkens the figure's own colours for
 * brightly lit scenes, so he looks the same in the world as in his cam.
 */
export function createPilot(opts: { fade?: boolean; exposure?: number } = {}): PilotModel {
  const geo = geometry();
  const gradientMap = toonRamp();
  const k = opts.exposure ?? 1;
  const bodyMat = new MeshToonMaterial({ vertexColors: true, gradientMap, color: new Color(k, k, k) });
  const inkMat = new MeshBasicMaterial({ color: C.ink, side: BackSide });
  const visorMat = visorMaterial();
  const valveMat = new MeshToonMaterial({ color: '#6c757c', gradientMap, emissive: VALVE_GLOW, emissiveIntensity: 0 });
  const ledMat = new MeshBasicMaterial({ color: LED_COLORS.idle.clone(), toneMapped: false });
  const hoseMat = new MeshToonMaterial({ color: new Color(C.hose).multiplyScalar(k), gradientMap });
  const own: Material[] = [bodyMat, inkMat, visorMat, valveMat, ledMat, hoseMat];

  const root = new Group();
  root.name = 'pilot';
  const bones = {} as Record<BoneName, Object3D>;
  const list: Bone[] = [];
  for (const [name, parent, x, y, z] of RIG) {
    const b = new Bone();
    b.name = name;
    b.position.set(x, y, z);
    (parent ? bones[parent] : root).add(b);
    bones[name] = b;
    list.push(b);
  }
  root.updateMatrixWorld(true);
  const skeleton = new Skeleton(list);
  const skinned = (g: BufferGeometry, m: Material) => {
    const mesh = new SkinnedMesh(g, m);
    mesh.frustumCulled = false;
    mesh.raycast = noRaycast;
    root.add(mesh);
    mesh.bind(skeleton);
    return mesh;
  };
  skinned(geo.body, bodyMat);
  skinned(geo.ink, inkMat);

  const head = bones.head;
  const visor = new Mesh(geo.visor, visorMat);
  const valve = new Mesh(geo.valve, valveMat);
  helmetToHead(VALVE_AT, valve.position);
  valve.rotation.x = Math.PI / 2 + MASK_TILT;
  valve.scale.setScalar(HELMET_SCALE);
  const led = new Mesh(geo.led, ledMat);
  helmetToHead(LED_AT, led.position);
  for (const m of [visor, valve, led]) { m.raycast = noRaycast; head.add(m); }

  const hose = new InstancedMesh(geo.ring, hoseMat, HOSE_RINGS);
  const hoseInk = new InstancedMesh(geo.ringInk, inkMat, HOSE_RINGS);
  for (const m of [hose, hoseInk]) { m.frustumCulled = false; m.raycast = noRaycast; bones.chest.add(m); }

  let disc: Mesh | null = null;
  if (typeof document !== 'undefined') {
    const mat = shadowMaterial();
    own.push(mat);
    disc = new Mesh(new CircleGeometry(0.42, 20), mat);
    disc.rotation.x = -Math.PI / 2;
    disc.position.y = 0.004;
    disc.scale.set(1, 0.75, 1);
    disc.raycast = noRaycast;
    disc.renderOrder = -1;
    root.add(disc);
  }

  const gear: Gear = { visor: visorMat, valve, valveMat, ledMat, hose, hoseInk, sway: new Vector2() };
  const model: PilotModel = { root, bones, gear, setOpacity: () => {}, dispose: () => {} };
  layHose(model);

  let shown = 1;
  model.setOpacity = (o: number) => {
    if (!opts.fade || o === shown) return;
    shown = o;
    root.visible = o > 0.01;
    for (const mat of own) {
      // The ink fades faster so it never shows through the body as it goes.
      mat.opacity = mat === inkMat ? o * o : o;
      const t = o < 0.999 || mat === disc?.material;
      if (mat.transparent !== t) { mat.transparent = t; mat.needsUpdate = true; }
    }
    visorMat.uniforms.uOpacity.value = o;
  };
  model.dispose = () => {
    disc?.geometry.dispose();
    hose.dispose();
    hoseInk.dispose();
    skeleton.dispose();
    for (const mat of own) mat.dispose();
  };
  return model;
}

/** Write a pose onto the figure's bones (and lay the hose from the mask to the chest). */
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
  layHose(m);
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

const h0 = new Vector3(), h1 = new Vector3(), h2 = new Vector3(), h3 = new Vector3(), hp = new Vector3(), ht = new Vector3();
const hq = new Quaternion(), hm = new Matrix4(), hs = new Vector3(1, 1, 1);

/** Point and tangent on the cubic curve h0..h3. */
function bezier(t: number, p: Vector3, d: Vector3) {
  const u = 1 - t;
  p.set(0, 0, 0).addScaledVector(h0, u * u * u).addScaledVector(h1, 3 * u * u * t).addScaledVector(h2, 3 * u * t * t).addScaledVector(h3, t * t * t);
  d.set(0, 0, 0).addScaledVector(h0, -3 * u * u).addScaledVector(h1, 3 * u * u - 6 * u * t).addScaledVector(h2, 6 * u * t - 3 * t * t).addScaledVector(h3, 3 * t * t);
}

/** Ribbed hose from under the mask to the chest port, following the head and swaying a little. */
function layHose(m: PilotModel) {
  const head = m.bones.head, sw = m.gear.sway;
  head.updateMatrix();
  h0.copy(HOSE_START).applyMatrix4(head.matrix);
  h3.copy(HOSE_END);
  h1.copy(h0).add(V.set(sw.x, -0.055, 0.05 + sw.y));
  h2.copy(h3).add(V.set(sw.x * 0.6, 0.075, 0.05 + sw.y * 0.5));
  for (let i = 0; i < HOSE_RINGS; i++) {
    bezier(i / (HOSE_RINGS - 1), hp, ht);
    if (ht.lengthSq() < 1e-12) ht.set(0, -1, 0);
    hq.setFromUnitVectors(Z, ht.normalize());
    hm.compose(hp, hq, hs);
    m.gear.hose.setMatrixAt(i, hm);
    m.gear.hoseInk.setMatrixAt(i, hm);
  }
  m.gear.hose.instanceMatrix.needsUpdate = true;
  m.gear.hoseInk.instanceMatrix.needsUpdate = true;
}

/** Show the face state: visor glint, status light, valve pulse and hose sway. */
export function applyFace(m: PilotModel, f: Face) {
  const g = m.gear, lv = f.level;
  g.visor.uniforms.uGlint.value = f.glint;
  g.ledMat.color.copy(LED_OFF).lerp(LED_COLORS[f.mode], clamp01(f.led));
  g.valve.scale.set(HELMET_SCALE * (1 + 0.22 * lv), HELMET_SCALE * (1 + 0.7 * lv), HELMET_SCALE * (1 + 0.22 * lv));
  g.valveMat.emissiveIntensity = 0.08 + 1.5 * lv;
  g.sway.set(0.012 * f.sway, 0.008 * Math.abs(f.sway));
}

/** World position of the right index fingertip (for the pointing beam). */
export function fingertip(m: PilotModel, out: Vector3): Vector3 {
  return m.bones.indexR.localToWorld(out.set(0, -0.06, 0));
}

/** World position of the hose's first and last ring (for checks). */
export function hoseEnds(m: PilotModel, a: Vector3, b: Vector3) {
  m.gear.hose.getMatrixAt(0, hm);
  a.setFromMatrixPosition(hm);
  m.gear.hose.getMatrixAt(HOSE_RINGS - 1, hm);
  b.setFromMatrixPosition(hm);
  m.bones.chest.localToWorld(a);
  m.bones.chest.localToWorld(b);
}

