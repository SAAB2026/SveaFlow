import { Color, Matrix4 } from 'three';

// Low-poly kinematic rigs for the life layer. Every part is a unit box, cylinder or sphere placed by a
// matrix, so all robots and operators in a hall share three instanced meshes.

export type Part = 'box' | 'cyl' | 'sph';
export type Emit = (part: Part, m: Matrix4, color: Color) => void;

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
export const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

const T = new Matrix4();
const M = new Matrix4();
const stack = Array.from({ length: 8 }, () => new Matrix4());

/** out = F · translate(x, y, z) · [rotZ 90° for X-axis cylinders] · scale(sx, sy, sz). */
function place(F: Matrix4, x: number, y: number, z: number, sx: number, sy: number, sz: number, alongX = false): Matrix4 {
  M.copy(F).multiply(T.makeTranslation(x, y, z));
  if (alongX) M.multiply(T.makeRotationZ(Math.PI / 2));
  return M.multiply(T.makeScale(sx, sy, sz));
}

/** out = F · translate · rotY(ry) · rotX(rx) · rotZ(rz). */
function joint(out: Matrix4, F: Matrix4, x: number, y: number, z: number, ry = 0, rx = 0, rz = 0): Matrix4 {
  out.copy(F).multiply(T.makeTranslation(x, y, z));
  if (ry) out.multiply(T.makeRotationY(ry));
  if (rx) out.multiply(T.makeRotationX(rx));
  if (rz) out.multiply(T.makeRotationZ(rz));
  return out;
}

// ---- 6-axis arm ----

export interface ArmPose { yaw: number; shoulder: number; elbow: number; roll: number; pitch: number; tool: number; grip: number }

export const HOME: ArmPose = { yaw: 0, shoulder: -0.17, elbow: Math.PI / 2 + 0.17, roll: 0, pitch: Math.PI / 2, tool: 0, grip: 0 };

/** Pick at one side, place at the other: base yaw ±60°, reach down at each end, gripper closed while carrying. */
export function armCycle(p: number, out: ArmPose): ArmPose {
  const u = p * Math.PI * 2;
  const sn = Math.sin(u);
  const down = smooth(0.55, 0.97, Math.abs(sn));
  out.yaw = (Math.PI / 3) * clamp(1.2 * sn, -1, 1);
  out.shoulder = 0.25 + 0.5 * down;
  out.elbow = 1.35 + 0.35 * down;
  out.roll = 0.1 * Math.sin(2 * u);
  out.pitch = Math.PI - out.shoulder - out.elbow;
  out.tool = (Math.PI / 2) * (1 - down) * Math.sign(Math.cos(u) || 1);
  out.grip = smooth(-0.12, 0.12, Math.cos(u));
  return out;
}

export function mixPose(a: ArmPose, b: ArmPose, k: number, out: ArmPose): ArmPose {
  for (const key of Object.keys(a) as (keyof ArmPose)[]) out[key] = a[key] + (b[key] - a[key]) * k;
  return out;
}

export interface ArmColors { main: Color; dark: Color; steel: Color; base: Color; black: Color; accent: Color; part: Color }

/** Pedestal robot in item space (base at y = 0, front +Z), sized from the item's height. */
export function emitArm(F0: Matrix4, w: number, d: number, h: number, pose: ArmPose, c: ArmColors, emit: Emit) {
  const s = clamp(Math.min(w, d), h * 0.32, h * 0.7);
  const ped = h * 0.2;
  const L1 = h * 0.42, L2 = h * 0.34;
  emit('box', place(F0, 0, 0.015, 0, s * 0.62, 0.03, s * 0.62), c.base);
  emit('box', place(F0, 0, 0.03 + (ped - 0.03) / 2, 0, s * 0.4, ped - 0.03, s * 0.4), c.steel);
  const F1 = joint(stack[0], F0, 0, ped, 0, pose.yaw);
  emit('cyl', place(F1, 0, h * 0.04, 0, s * 0.2, h * 0.08, s * 0.2), c.main);
  emit('box', place(F1, 0, h * 0.14, 0, s * 0.28, h * 0.12, s * 0.3), c.main);
  emit('cyl', place(F1, 0, h * 0.14, 0, h * 0.06, s * 0.36, h * 0.06, true), c.dark);
  const F2 = joint(stack[1], F1, 0, h * 0.14, 0, 0, pose.shoulder);
  emit('box', place(F2, 0, L1 / 2, 0, h * 0.09, L1, h * 0.1), c.main);
  const F3 = joint(stack[2], F2, 0, L1, 0, 0, pose.elbow);
  emit('cyl', place(F3, 0, 0, 0, h * 0.05, Math.min(s * 0.28, h * 0.16), h * 0.05, true), c.dark);
  emit('box', place(F3, 0, -h * 0.04, 0, h * 0.08, h * 0.1, h * 0.08), c.dark);
  emit('box', place(F3, 0, L2 / 2, 0, h * 0.065, L2, h * 0.07), c.main);
  const F4 = joint(stack[3], F3, 0, L2, 0, pose.roll, pose.pitch);
  emit('cyl', place(F4, 0, 0, 0, h * 0.035, h * 0.08, h * 0.035, true), c.dark);
  emit('box', place(F4, 0, h * 0.05, 0, h * 0.04, h * 0.1, h * 0.04), c.steel);
  const F5 = joint(stack[4], F4, 0, h * 0.1, 0, pose.tool);
  emit('cyl', place(F5, 0, h * 0.02, 0, h * 0.03, h * 0.04, h * 0.03), c.black);
  const gap = h * (0.016 + 0.018 * (1 - pose.grip));
  for (const sx of [-1, 1]) emit('box', place(F5, sx * gap, h * 0.065, 0, h * 0.012, h * 0.05, h * 0.03), c.accent);
  if (pose.grip > 0.6) emit('box', place(F5, 0, h * 0.07, 0, h * 0.03, h * 0.03, h * 0.03), c.part);
}

// ---- operator ----

export interface BodyPose { twist: number; lean: number; sway: number; nod: number; armL: number; bendL: number; armR: number; bendR: number }

const TAU = Math.PI * 2;

/** Standing at ease: weight shifts and loose arms. */
export function idleBody(t: number, ph: number, out: BodyPose): BodyPose {
  const a = (t / 4.2 + ph) * TAU;
  out.twist = 0.05 * Math.sin(a * 0.5);
  out.lean = 0.02 + 0.01 * Math.sin(a);
  out.sway = 0.025 * Math.sin(a);
  out.nod = 0.04 * Math.sin(a * 0.7);
  out.armL = 0.06 + 0.04 * Math.sin(a + 1);
  out.armR = 0.06 + 0.04 * Math.sin(a + 2.4);
  out.bendL = 0.12; out.bendR = 0.12;
  return out;
}

/** Working at the bench in front: torso turned toward it, hands moving over the work. */
export function workBody(t: number, ph: number, toward: number, out: BodyPose): BodyPose {
  const a = (t / 1.7 + ph) * TAU;
  const b = (t / 5.3 + ph) * TAU;
  out.twist = clamp(toward, -0.45, 0.45) + 0.06 * Math.sin(b);
  out.lean = 0.14 + 0.04 * Math.sin(b * 0.8);
  out.sway = 0.02 * Math.sin(b);
  out.nod = 0.3 + 0.05 * Math.sin(a * 0.5);
  out.armL = 0.6 + 0.12 * Math.sin(a);
  out.armR = 0.6 + 0.12 * Math.sin(a + Math.PI * 0.8);
  out.bendL = 0.5 + 0.2 * Math.sin(a + 0.7);
  out.bendR = 0.5 + 0.2 * Math.sin(a + Math.PI * 0.8 + 0.7);
  return out;
}

export interface BodyColors { cloth: Color; vest: Color; skin: Color; boots: Color; band: Color; hat: Color }

const S = new Matrix4();

/** Operator figure in item space, scaled to the item like the static model. */
export function emitBody(F: Matrix4, w: number, d: number, h: number, pose: BodyPose, c: BodyColors, emit: Emit) {
  const k = Math.min(h / 1.75, w / 0.5, d / 0.3);
  const F0 = stack[0].copy(F).multiply(S.makeScale(k, k, k));
  for (const sx of [-1, 1]) {
    emit('box', place(F0, sx * 0.09, 0.035, 0.02, 0.1, 0.07, 0.24), c.boots);
    emit('box', place(F0, sx * 0.09, 0.46, 0, 0.13, 0.78, 0.15), c.cloth);
  }
  emit('box', place(F0, 0, 0.85, 0, 0.32, 0.14, 0.18), c.cloth);
  const FT = joint(stack[1], F0, 0, 0.88, 0, pose.twist, pose.lean, pose.sway);
  emit('box', place(FT, 0, 0.27, 0, 0.34, 0.5, 0.21), c.vest);
  emit('box', place(FT, 0, 0.1575, 0, 0.345, 0.035, 0.215), c.band);
  emit('box', place(FT, 0, 0.2975, 0, 0.345, 0.035, 0.215), c.band);
  const FH = joint(stack[2], FT, 0, 0.52, 0, 0, pose.nod);
  emit('cyl', place(FH, 0, 0.03, 0, 0.05, 0.06, 0.05), c.skin);
  emit('sph', place(FH, 0, 0.16, 0, 0.11, 0.11, 0.11), c.skin);
  emit('sph', place(FH, 0, 0.205, 0, 0.127, 0.1, 0.127), c.hat);
  emit('cyl', place(FH, 0, 0.2, 0.01, 0.14, 0.012, 0.14), c.hat);
  for (const sx of [-1, 1]) {
    const arm = sx < 0 ? pose.armL : pose.armR;
    const bend = sx < 0 ? pose.bendL : pose.bendR;
    const FA = joint(stack[3], FT, sx * 0.205, 0.48, 0, 0, -arm, sx * 0.06);
    emit('box', place(FA, 0, -0.14, 0, 0.08, 0.28, 0.1), c.cloth);
    const FE = joint(stack[4], FA, 0, -0.28, 0, 0, -bend);
    emit('box', place(FE, 0, -0.12, 0, 0.075, 0.24, 0.09), c.cloth);
    emit('sph', place(FE, 0, -0.27, 0.01, 0.042, 0.042, 0.042), c.skin);
  }
}

// ---- machine status anchors (item space, from the procedural builders' proportions) ----

export interface Anchors {
  /** Status light: x, y, z, radius. */
  beacon: [number, number, number, number];
  /** Spindle or chuck: x, y, z, radius, rotation axis. */
  spindle?: [number, number, number, number, 'x' | 'y'];
}

export const MACHINE_SHAPES = new Set(['cnc-mill', 'lathe', 'drill', 'press']);

export function machineAnchors(shape: string, variant: string, w: number, d: number, h: number): Anchors | null {
  if (shape === 'cnc-mill') {
    const pd = clamp(d * 0.1, 0.06, 0.2), zf = d / 2 - pd, pw = clamp(w * 0.18, 0.25, 0.55);
    const base = h * 0.07, top = h * 0.84, roof = top + h * 0.03;
    const dx0 = -w / 2 + w * 0.07, dx1 = w / 2 - pw - w * 0.03, ww = dx1 - dx0;
    const gx0 = dx0 + ww * 0.12, gx1 = dx1 - ww * 0.12, gy0 = base + h * 0.32, gy1 = top - h * 0.11;
    const cav = clamp(d * 0.32, 0.15, 0.7), zc = zf - 0.004 - cav, gw = gx1 - gx0, gh = gy1 - gy0;
    const hh = Math.min(0.24, h - roof);
    return {
      beacon: [w / 2 - 0.12, roof + hh * 0.8, -d / 2 + 0.15, clamp(hh * 0.15, 0.012, 0.03)],
      spindle: [(gx0 + gx1) / 2, gy0 + gh * 0.3, zc + cav * 0.5, Math.min(gw * 0.06, cav * 0.2), 'y'],
    };
  }
  if (shape === 'lathe') {
    const hsx1 = -w / 2 + w * 0.25, hsTop = h * 0.86, bedTop = h * 0.62;
    const ay = bedTop + (hsTop - bedTop) * 0.5, cr = Math.min((ay - bedTop) * 0.9, d * 0.18);
    const hh = Math.min(0.24, h - hsTop);
    return {
      beacon: [-w / 2 + w * 0.05, hsTop + hh * 0.8, -d / 2 + d * 0.22, clamp(hh * 0.15, 0.012, 0.03)],
      spindle: [hsx1 + w * 0.075, ay, -d * 0.05, cr * 0.8, 'x'],
    };
  }
  if (shape === 'drill') {
    const s = Math.min(w, d), hy0 = h * 0.66;
    return {
      beacon: [w * 0.105, hy0 + h * 0.055, d * 0.22 + 0.02, Math.min(0.012, h * 0.01)],
      spindle: [0, hy0 - h * 0.11, d * 0.08, s * 0.035, 'y'],
    };
  }
  if (shape === 'press') {
    const fx0 = -w / 2, fx1 = w / 2 - w * 0.28, fw = fx1 - fx0, pt = clamp(fw * 0.12, 0.06, 0.15);
    if (variant.includes('cframe')) return { beacon: [(fx1 + 0.03 + w / 2) / 2, h * 0.6, d * 0.25, 0.012] };
    const hh = Math.min(0.24, h * 0.08);
    return { beacon: [fx0 + 0.02 + pt / 2, h * 0.92 + hh * 0.8, d * 0.25 - Math.min(0.05, pt * 0.4), clamp(hh * 0.15, 0.012, 0.03)] };
  }
  return null;
}
