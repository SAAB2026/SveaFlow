import { Euler, Quaternion, Vector3 } from 'three';
import type { JarvisPhase, PilotGesture } from '../contract';

// Pose math for the pilot figure. Everything here is plain numbers in, numbers out, so it can be tested
// without a renderer. Figure frame: feet on y = 0, facing +Z, the pilot's left hand on +X.

/** Body measurements in metres, shared by the model and the solver. */
export const DIM = {
  hipY: 0.98,       // pelvis bone above the floor
  spineY: 0.08,     // spine bone above the pelvis
  chestY: 0.2,      // chest bone above the spine
  neckY: 0.29,      // head pivot above the chest bone
  shoulderX: 0.2,
  shoulderY: 0.22,  // shoulder joints above the chest bone
  upper: 0.29,      // shoulder to elbow
  fore: 0.26,       // elbow to wrist
  hipX: 0.095,
  hipJointY: -0.06, // hip joints below the pelvis bone
  thigh: 0.43,
  shin: 0.41,
} as const;

/** Chest bone height above the floor in the rest pose. */
export const CHEST_H = DIM.hipY + DIM.spineY + DIM.chestY;
/** Right shoulder in the figure frame (rest pose). */
export const SHOULDER_R = { x: -DIM.shoulderX, y: CHEST_H + DIM.shoulderY, z: 0 };
/** Head centre in the figure frame (rest pose). */
export const HEAD_H = CHEST_H + DIM.neckY + 0.14;

// One-shot gesture timings, seconds from the gesture start.
export const NOD_S = 1.0;
export const SHAKE_S = 1.1;
export const PLACE_RETURN_S = 1.05;
export const DROP_FROM_S = 0.32;
export const DROP_S = 0.3;
/** The pointing beam shows between these times. */
export const BEAM_FROM_S = 0.12;
export const BEAM_TO_S = 0.72;

export const POSE_KEYS = [
  'hipX', 'hipY', 'hipZ', 'hipPitch', 'hipYaw', 'hipRoll',
  'spinePitch', 'spineYaw', 'spineRoll', 'breath',
  'headPitch', 'headYaw', 'headRoll',
  'lSwing', 'lYaw', 'lPitch', 'lTwist', 'lElbow', 'lWristFlex', 'lWristRoll', 'lGrip',
  'rSwing', 'rYaw', 'rPitch', 'rTwist', 'rElbow', 'rWristFlex', 'rWristRoll', 'rGrip', 'rIndex',
  'lThigh', 'lThighOut', 'lKnee', 'lAnkle',
  'rThigh', 'rThighOut', 'rKnee', 'rAnkle',
] as const;
export type PoseKey = (typeof POSE_KEYS)[number];
/**
 * Joint values. Angles in radians, offsets in metres. Signs: pitch + leans or looks down, yaw + turns toward +X
 * (the pilot's left), head roll + tilts toward the right shoulder, thigh + swings forward, knee + bends,
 * swing + moves the whole arm forward, grip 0 open to 1 fist, index 1 = finger straight out.
 */
export type Pose = Record<PoseKey, number>;

const TAU = Math.PI * 2;
export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
export const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export function zeroPose(): Pose {
  const p = {} as Pose;
  for (const k of POSE_KEYS) p[k] = 0;
  return p;
}

const WRAPS = new Set<PoseKey>(['lYaw', 'lTwist', 'lWristRoll', 'rYaw', 'rTwist', 'rWristRoll']);
const OMEGA: number[] = POSE_KEYS.map(k => (k.startsWith('head') ? 13 : k.startsWith('l') || k.startsWith('r') ? 10 : 8));

/** One exact step of a critically damped spring toward a fixed target: no overshoot from rest. */
export function damp(x: number, v: number, to: number, omega: number, dt: number, out: { x: number; v: number }) {
  const d = x - to, e = Math.exp(-omega * dt), t = (v + omega * d) * dt;
  out.v = (v - omega * t) * e;
  out.x = to + (d + t) * e;
  return out;
}

// ---- arm solver ----

export interface ArmAngles { yaw: number; pitch: number; twist: number; elbow: number; roll: number }

const E = new Euler(0, 0, 0, 'YXZ');
const qa = new Quaternion(), qb = new Quaternion();
const AX = new Vector3(1, 0, 0), AY = new Vector3(0, 1, 0), AZ = new Vector3(0, 0, 1);

/** Upper-arm rotation in the chest frame: swing about the chest's side axis, then yaw, pitch, twist. */
export function armQuat(swing: number, yaw: number, pitch: number, twist: number, out: Quaternion): Quaternion {
  out.setFromAxisAngle(AX, -swing);
  out.multiply(qa.setFromAxisAngle(AY, yaw));
  out.multiply(qa.setFromAxisAngle(AX, pitch));
  return out.multiply(qa.setFromAxisAngle(AY, twist));
}

/** Hand rotation relative to the forearm: roll about the forearm, then flex toward the palm. */
export function handQuat(side: 1 | -1, roll: number, flex: number, out: Quaternion): Quaternion {
  out.setFromAxisAngle(AY, roll);
  return out.multiply(qa.setFromAxisAngle(AZ, -side * flex));
}

/** Chest orientation in the figure frame from the pelvis and spine angles. */
export function chestQuat(p: Pick<Pose, 'hipPitch' | 'hipYaw' | 'hipRoll' | 'spinePitch' | 'spineYaw' | 'spineRoll'>, out: Quaternion) {
  out.setFromEuler(E.set(p.hipPitch, p.hipYaw, p.hipRoll, 'YXZ'));
  return out.multiply(qb.setFromEuler(E.set(p.spinePitch, p.spineYaw, p.spineRoll, 'YXZ')));
}

const vS = new Vector3(), vV = new Vector3(), vP = new Vector3(), vU = new Vector3(), vW = new Vector3();
const vN = new Vector3(), qF = new Quaternion(), qT = new Quaternion();

/**
 * Two-bone arm solve in the chest frame. side +1 = left arm, -1 = right arm. `hand` is the wanted wrist position,
 * `pole` the direction the elbow should point, `palm` the wanted palm normal (optional).
 */
export function solveArm(side: 1 | -1, hand: Vector3, pole: Vector3, palm: Vector3 | null, out: ArmAngles): ArmAngles {
  const L1 = DIM.upper, L2 = DIM.fore;
  vS.set(side * DIM.shoulderX, DIM.shoulderY, 0);
  vV.subVectors(hand, vS);
  let d = vV.length();
  if (d < 1e-6) vV.set(0, -1, 0); else vV.divideScalar(d);
  d = clamp(d, Math.abs(L1 - L2) + 0.02, L1 + L2 - 1e-4);
  out.elbow = Math.PI - Math.acos(clamp((L1 * L1 + L2 * L2 - d * d) / (2 * L1 * L2), -1, 1));
  const alpha = Math.acos(clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1));
  // Pole direction perpendicular to the shoulder-hand line.
  vP.copy(pole).addScaledVector(vV, -pole.dot(vV));
  if (vP.lengthSq() < 1e-9) vP.set(0, 0, -1).addScaledVector(vV, -vV.z);
  if (vP.lengthSq() < 1e-9) vP.set(1, 0, 0);
  vP.normalize();
  vU.copy(vV).multiplyScalar(Math.cos(alpha)).addScaledVector(vP, Math.sin(alpha)); // upper arm
  vW.copy(vV).multiplyScalar(Math.sin(alpha)).addScaledVector(vP, -Math.cos(alpha)); // forearm bend direction
  const a = Math.acos(clamp(-vU.y, -1, 1));
  out.yaw = Math.atan2(vU.x, vU.z);
  out.pitch = -a;
  const cy = Math.cos(out.yaw), sy = Math.sin(out.yaw);
  // Bend direction expressed against the arm's own side (x0) and front (z0) axes.
  const wx = vW.x * cy - vW.z * sy;
  const wz = vW.x * sy * Math.cos(a) + vW.y * Math.sin(a) + vW.z * cy * Math.cos(a);
  out.twist = Math.atan2(wx, wz);
  out.roll = 0;
  if (palm) {
    armQuat(0, out.yaw, out.pitch, out.twist, qF).multiply(qT.setFromAxisAngle(AX, -out.elbow));
    vN.copy(palm).applyQuaternion(qF.invert());
    if (vN.x * vN.x + vN.z * vN.z > 1e-6) out.roll = Math.atan2(side * vN.z, -side * vN.x);
  }
  return out;
}

const fq = new Quaternion(), fv = new Vector3();
/** Wrist position in the chest frame for given arm angles (forward kinematics, for checks and tests). */
export function wristOf(side: 1 | -1, a: Pick<ArmAngles, 'yaw' | 'pitch' | 'twist' | 'elbow'>, swing = 0, out = new Vector3()): Vector3 {
  out.set(side * DIM.shoulderX, DIM.shoulderY, 0);
  armQuat(swing, a.yaw, a.pitch, a.twist, fq);
  out.add(fv.set(0, -DIM.upper, 0).applyQuaternion(fq));
  fq.multiply(qa.setFromAxisAngle(AX, -a.elbow));
  return out.add(fv.set(0, -DIM.fore, 0).applyQuaternion(fq));
}

function setArm(out: Pose, side: 1 | -1, a: ArmAngles) {
  if (side > 0) { out.lYaw = a.yaw; out.lPitch = a.pitch; out.lTwist = a.twist; out.lElbow = a.elbow; out.lWristRoll = a.roll; }
  else { out.rYaw = a.yaw; out.rPitch = a.pitch; out.rTwist = a.twist; out.rElbow = a.elbow; out.rWristRoll = a.roll; }
}

// ---- gestures ----

export interface PilotInput {
  gesture: PilotGesture;
  phase: JarvisPhase;
  /** Seconds since the gesture or its target last changed. */
  since: number;
  /** Running clock in seconds. */
  t: number;
  /** Unit direction from the right shoulder to the target in the figure frame, or null. */
  aim: Vector3 | null;
  /** Unit direction from the head toward the viewer in the figure frame. */
  look: Vector3;
  /** Gait amount: 0 standing, 1 walking, up to 1.25 running. */
  walk: number;
  /** Gait phase in radians. */
  stride: number;
  /** Reduced motion: no idle drift or breathing. */
  still: boolean;
  /** Loudness of his speech 0..1, following each syllable. */
  level: number;
  /** Slow phrase energy of his speech 0..1. */
  energy: number;
}

export function makeInput(): PilotInput {
  return { gesture: 'idle', phase: 'idle', since: 99, t: 0, aim: null, look: new Vector3(0, 0, 1), walk: 0, stride: 0, still: false, level: 0, energy: 0 };
}

/** Gesture the body shows: phases fill in when no gesture is set, and one-shot gestures fall back once done. */
export function effectiveGesture(g: PilotGesture, phase: JarvisPhase, since: number): PilotGesture {
  if (g === 'nod' || g === 'shake' || (g === 'place' && since > PLACE_RETURN_S)) g = 'idle';
  if (g !== 'idle') return g;
  return phase === 'listening' ? 'listen' : phase === 'thinking' ? 'think' : phase === 'speaking' ? 'talk' : 'idle';
}

export const DEFAULT_AIM = new Vector3(-0.45, -0.25, 0.86).normalize();

const tmpA: ArmAngles = { yaw: 0, pitch: 0, twist: 0, elbow: 0, roll: 0 };
const vH = new Vector3(), vPole = new Vector3(), vPalm = new Vector3(), vAim = new Vector3(), vEar = new Vector3(), vLook = new Vector3();
const qC = new Quaternion();

function restArm(out: Pose, side: 1 | -1) {
  vH.set(side * (DIM.shoulderX + 0.05), DIM.shoulderY - 0.52, 0.035);
  solveArm(side, vH, vPole.set(side * 0.3, 0, -1), vPalm.set(-side, 0, 0.2), tmpA);
  setArm(out, side, tmpA);
  if (side > 0) out.lGrip = 0.35; else out.rGrip = 0.35;
}

/** Target pose for the current gesture, before smoothing. Fast motions (nods, gait, breathing) come from `addMotion`. */
export function targetPose(inp: PilotInput, out: Pose): Pose {
  for (const k of POSE_KEYS) out[k] = 0;
  const g = effectiveGesture(inp.gesture, inp.phase, inp.since);
  const lookYaw = Math.atan2(inp.look.x, inp.look.z);
  const lookPitch = -Math.asin(clamp(inp.look.y, -1, 1));

  // Relaxed stance. Nothing here may depend on the clock, so a figure at rest settles and stops rendering.
  out.lThigh = out.rThigh = 0.03;
  out.lKnee = out.rKnee = 0.07;
  restArm(out, 1);
  restArm(out, -1);
  out.headYaw = clamp(lookYaw * 0.35, -0.6, 0.6);

  if (g === 'listen') {
    // Left hand to the helmet ear, head tilted toward it and turned to the viewer.
    out.headYaw = clamp(lookYaw * 0.9, -1, 1);
    out.headPitch = clamp(lookPitch * 0.6, -0.4, 0.4) + 0.06;
    out.headRoll = -0.18;
    out.spinePitch += 0.08; // lean in
    vEar.set(0.16, 0.1, 0).applyEuler(E.set(out.headPitch, out.headYaw, out.headRoll, 'YXZ'));
    vH.set(vEar.x + 0.03, vEar.y + DIM.neckY - 0.12, vEar.z + 0.09);
    solveArm(1, vH, vPole.set(0.25, -1, 0.55), vPalm.set(-1, 0, -0.1), tmpA);
    setArm(out, 1, tmpA);
    out.lGrip = 0.2;
    out.lWristFlex = 0.1;
  } else if (g === 'think') {
    // Right fist under the mask chin, left forearm across the waist, head turned up and aside.
    out.headYaw = 0.3;
    out.headPitch = -0.16;
    out.headRoll = 0.06;
    out.spinePitch += 0.03;
    vEar.set(0, 0.03, 0.15).applyEuler(E.set(out.headPitch, out.headYaw, out.headRoll, 'YXZ'));
    vH.set(vEar.x - 0.04, vEar.y + DIM.neckY - 0.11, vEar.z + 0.06);
    solveArm(-1, vH, vPole.set(-0.55, -0.75, 0.6), vPalm.set(0.3, 0, -1), tmpA);
    setArm(out, -1, tmpA);
    out.rGrip = 0.85;
    solveArm(1, vH.set(-0.04, -0.03, 0.2), vPole.set(1, -0.6, -0.2), vPalm.set(0, 1, 0), tmpA);
    setArm(out, 1, tmpA);
    out.lGrip = 0.3;
  } else if (g === 'talk') {
    out.headYaw = clamp(lookYaw * 0.85, -1, 1);
    out.headPitch = clamp(lookPitch * 0.5, -0.3, 0.3);
    solveArm(-1, vH.set(-0.24, 0, 0.24), vPole.set(-0.4, -1, -0.3), vPalm.set(0.6, 0.8, 0), tmpA);
    setArm(out, -1, tmpA);
    out.rGrip = 0.25;
  } else if (g === 'point' || g === 'place') {
    aimPose(inp, out, g === 'place');
  }
  // Feet flat on the floor whatever the knees do.
  out.lAnkle = out.lThigh - out.lKnee;
  out.rAnkle = out.rThigh - out.rKnee;
  return out;
}

function aimPose(inp: PilotInput, out: Pose, place: boolean) {
  const aim = vAim.copy(inp.aim ?? DEFAULT_AIM);
  const yawAim = Math.atan2(aim.x, aim.z);
  out.hipYaw = clamp(yawAim * 0.12, -0.2, 0.2);
  out.spineYaw = clamp(yawAim * 0.25, -0.4, 0.4);
  if (place) {
    // Lean in and bend the knees to set the item down.
    out.spinePitch = 0.2;
    out.hipPitch = 0.06;
    out.lThigh = out.rThigh = 0.18;
    out.lKnee = out.rKnee = 0.28;
  }
  const look = vLook.copy(aim);
  aim.applyQuaternion(chestQuat(out, qC).invert());
  let reach = (DIM.upper + DIM.fore) * 0.985;
  if (place) { aim.y -= 0.6; aim.normalize(); reach = 0.47; }
  vH.set(-DIM.shoulderX, DIM.shoulderY, 0).addScaledVector(aim, reach);
  solveArm(-1, vH, vPole.set(-0.5, -1, -0.3), place ? vPalm.set(0, -1, 0) : vPalm.set(0.35, -1, 0.1), tmpA);
  setArm(out, -1, tmpA);
  out.rGrip = place ? 0.45 : 1;
  out.rIndex = place ? 0 : 1;
  out.headYaw = clamp(yawAim - out.spineYaw - out.hipYaw, -1.1, 1.1);
  out.headPitch = clamp(-Math.asin(clamp(look.y, -1, 1)) * 0.8, -0.5, 0.7) + (place ? 0.15 - out.spinePitch * 0.5 : 0);
}

/** Weights for how free each arm is to swing while walking. */
export function armFreedom(g: PilotGesture): [number, number] {
  if (g === 'listen') return [0, 1];
  if (g === 'think') return [0, 0];
  if (g === 'point' || g === 'place') return [1, 0];
  if (g === 'talk') return [1, 0.4];
  return [1, 1];
}

/** Fast layered motion on top of the smoothed pose: breathing, nods, head shakes, the drop flick and the gait. */
export function addMotion(inp: PilotInput, p: Pose, freeL = 1, freeR = 1): Pose {
  const { t, since } = inp;
  const g = effectiveGesture(inp.gesture, inp.phase, since);
  if (!inp.still) {
    // Slow weight shift from foot to foot, faded out while walking.
    const w = Math.sin((TAU * t) / 7.5) * (1 - Math.min(1, inp.walk));
    p.hipX += 0.016 * w;
    p.hipRoll += 0.028 * w;
    p.spineRoll -= 0.032 * w;
    if (w > 0) { p.rKnee += 0.08 * w; p.rAnkle -= 0.08 * w; } else { p.lKnee -= 0.08 * w; p.lAnkle += 0.08 * w; }
    const b = 0.5 + 0.5 * Math.sin((TAU * t) / 4.2);
    p.breath += b;
    p.spinePitch += 0.012 * (b - 0.5);
    p.headYaw += 0.05 * Math.sin((TAU * t) / 9.3) + 0.02 * Math.sin((TAU * t) / 3.7 + 1);
    p.headPitch += 0.03 * Math.sin((TAU * t) / 6.1);
    p.headRoll += 0.02 * Math.sin((TAU * t) / 7.7 + 2);
    if (g === 'think') p.headYaw += 0.08 * Math.sin((TAU * t) / 5);
  } else p.breath += 0.5;

  if (g === 'talk' || inp.phase === 'speaking') talkMotion(inp, p, g === 'talk');
  if (inp.gesture === 'nod' && since < NOD_S) {
    p.headPitch += 0.3 * Math.sin((Math.PI * since) / NOD_S) * Math.sin(TAU * 2.2 * since);
  }
  if (inp.gesture === 'shake' && since < SHAKE_S) {
    p.headYaw += 0.42 * Math.sin((Math.PI * since) / SHAKE_S) * Math.sin(TAU * 2.6 * since);
  }
  if (inp.gesture === 'place' && since > DROP_FROM_S && since < DROP_FROM_S + DROP_S) {
    const env = Math.sin((Math.PI * (since - DROP_FROM_S)) / DROP_S);
    p.rSwing -= 0.18 * env;
    p.rWristFlex += 0.5 * env;
    p.rGrip -= 0.45 * env;
  }
  gait(inp.walk, inp.stride, p, freeL, freeR);
  return plantFeet(p);
}

/**
 * Head and hand motion while he talks, from his speech loudness: a nod with each phrase, a small bob on stressed
 * syllables, and a slow sway so he never looks frozen between words.
 */
export function talkMotion(inp: Pick<PilotInput, 't' | 'level' | 'energy' | 'still'>, p: Pose, hands = true): Pose {
  const { t, level, energy } = inp;
  const sway = inp.still ? 0 : 1;
  p.headPitch += 0.1 * energy + 0.07 * (level - energy) - 0.02;
  p.headRoll += sway * 0.035 * Math.sin(TAU * 0.37 * t + 0.8) * (0.5 + energy);
  p.headYaw += sway * 0.05 * Math.sin(TAU * 0.23 * t + 2);
  p.spinePitch += 0.02 * energy;
  p.breath += 0.5 * energy;
  if (hands) {
    p.rElbow += 0.16 * energy + 0.1 * (level - energy);
    p.rSwing += 0.08 * energy;
    p.rWristFlex += 0.15 * (level - energy);
  }
  return p;
}

/** Ankle height above the floor for one leg of a pose (pelvis tilt and leg angles; small spine effects ignored). */
export function ankleHeight(p: Pose, side: 1 | -1): number {
  const thigh = (side > 0 ? p.lThigh : p.rThigh) - p.hipPitch;
  const knee = side > 0 ? p.lKnee : p.rKnee;
  const out = side > 0 ? p.lThighOut : p.rThighOut;
  const leg = (DIM.thigh * Math.cos(thigh) + DIM.shin * Math.cos(thigh - knee)) * Math.cos(p.hipRoll + side * out);
  return DIM.hipY + p.hipY + side * DIM.hipX * Math.sin(p.hipRoll) + DIM.hipJointY * Math.cos(p.hipRoll) - leg;
}

/** Ankle height when standing straight. */
export const ANKLE_H = DIM.hipY + DIM.hipJointY - DIM.thigh - DIM.shin;

/** Raise or lower the pelvis so the lower foot rests on the floor. */
export function plantFeet(p: Pose): Pose {
  p.hipY += ANKLE_H - Math.min(ankleHeight(p, 1), ankleHeight(p, -1));
  return p;
}

/** Thigh swing at full gait (amount 1), radians either side of straight down. */
export const GAIT_THIGH = 0.38;
/** Hip joint height above the floor: the radius the planted leg swings through. */
export const LEG_R = DIM.hipY + DIM.hipJointY;
/** Gait amount at a speed (m/s): grows with the pace up to a long running stride. */
export const gaitAmount = (speed: number) => Math.min(1.3, speed / 1.4);

/**
 * How fast the gait cycle turns (radians per second) for the body to move at `speed` with gait `amount`, so the
 * planted foot stays put: over one stance it sweeps back exactly as far as the body travels (2 L sin(swing)).
 */
export function strideRate(speed: number, amount: number): number {
  const swing = Math.max(0.05, GAIT_THIGH * amount);
  return Math.min(18, (Math.PI * speed) / (2 * LEG_R * Math.sin(swing)));
}

/** Walking cycle added to a pose. amount 0..1.3, phase in radians (one cycle = two steps). */
export function gait(amount: number, phase: number, p: Pose, freeL = 1, freeR = 1): Pose {
  if (amount <= 1e-4) return p;
  const g = amount, sn = Math.sin(phase);
  const leg = (ph: number) => {
    const thigh = GAIT_THIGH * g * Math.sin(ph);
    const lift = Math.max(0, Math.cos(ph + 0.4));
    const knee = g * (0.06 + 0.8 * lift);
    return { thigh, knee, ankle: -0.4 * g * lift * 0.8 };
  };
  const L = leg(phase), R = leg(phase + Math.PI);
  p.lThigh += L.thigh; p.lKnee += L.knee; p.lAnkle += L.ankle;
  p.rThigh += R.thigh; p.rKnee += R.knee; p.rAnkle += R.ankle;
  p.hipRoll += 0.035 * g * sn;
  p.hipYaw -= 0.1 * g * sn;
  p.spineYaw += 0.14 * g * sn;
  p.spinePitch += 0.05 * g;
  p.lSwing -= 0.35 * g * sn * freeL;
  p.rSwing += 0.35 * g * sn * freeR;
  p.lElbow += 0.25 * g * freeL;
  p.rElbow += 0.25 * g * freeR;
  return p;
}

// ---- smoothing ----

export interface Rig { pose: Pose; vel: Pose; target: Pose; shown: Pose; freeL: number; freeR: number }

export function createRig(inp: PilotInput = makeInput()): Rig {
  const target = targetPose(inp, zeroPose());
  const shown = addMotion(inp, { ...target });
  return { pose: { ...target }, vel: zeroPose(), target, shown, freeL: 1, freeR: 1 };
}

const sp = { x: 0, v: 0 };

/**
 * Advance the figure by dt seconds: blend toward the gesture's pose with a critically damped spring, then
 * layer the fast motion. Returns true while something is still moving (the caller keeps rendering).
 */
export function stepRig(rig: Rig, inp: PilotInput, dt: number): boolean {
  const h = clamp(dt, 0, 0.1);
  targetPose(inp, rig.target);
  let busy = 0;
  for (let i = 0; i < POSE_KEYS.length; i++) {
    const k = POSE_KEYS[i];
    const to = WRAPS.has(k) ? rig.pose[k] + wrapAngle(rig.target[k] - rig.pose[k]) : rig.target[k];
    damp(rig.pose[k], rig.vel[k], to, OMEGA[i], h, sp);
    rig.pose[k] = WRAPS.has(k) ? wrapAngle(sp.x) : sp.x;
    rig.vel[k] = sp.v;
    busy = Math.max(busy, Math.abs(sp.v), Math.abs(to - sp.x));
  }
  const g = effectiveGesture(inp.gesture, inp.phase, inp.since);
  const [fl, fr] = armFreedom(g);
  const e = 1 - Math.exp(-h * 8);
  rig.freeL += (fl - rig.freeL) * e;
  rig.freeR += (fr - rig.freeR) * e;
  for (const k of POSE_KEYS) rig.shown[k] = rig.pose[k];
  addMotion(inp, rig.shown, rig.freeL, rig.freeR);
  return busy > 2e-3 || timedMotion(inp) || Math.abs(fl - rig.freeL) + Math.abs(fr - rig.freeR) > 0.01;
}

/** True while a time-driven motion is playing (needs frames even when the targets hold still). */
export function timedMotion(inp: PilotInput): boolean {
  const g = effectiveGesture(inp.gesture, inp.phase, inp.since);
  return (
    g === 'talk' || inp.phase === 'speaking' || inp.walk > 0.01 ||
    (inp.gesture === 'nod' && inp.since < NOD_S) || (inp.gesture === 'shake' && inp.since < SHAKE_S) ||
    (inp.gesture === 'place' && inp.since < PLACE_RETURN_S + 0.2) ||
    ((inp.gesture === 'point' || inp.gesture === 'place') && inp.since < BEAM_TO_S)
  );
}

/** Beam brightness 0..1 for a pointing or placing gesture `since` seconds old. */
export function beamLevel(g: PilotGesture, since: number): number {
  if ((g !== 'point' && g !== 'place') || since < BEAM_FROM_S || since > BEAM_TO_S) return 0;
  const k = (since - BEAM_FROM_S) / (BEAM_TO_S - BEAM_FROM_S);
  return Math.min(1, k * 6) * Math.min(1, (1 - k) * 3);
}

// ---- companion following (walk view, plan coordinates: x east, y south, yaw 0 = east) ----

/** Where he likes to stand: far enough that his whole body shows at about half the screen height. */
export const FOLLOW = { ahead: 2.9, right: 1.25, minGap: 1.2, maxSpeed: 4.5, omega: 4, snap: 12 } as const;

export interface Spot { ahead: number; right: number }
export interface CamPose { x: number; y: number; yaw: number }
export interface Follow {
  x: number; y: number; vx: number; vy: number;
  heading: number; turn: number; stride: number; walk: number;
  /** Chosen offset from the viewer, or null when nowhere nearby is free. */
  spot: Spot | null;
  /** 0 hidden .. 1 shown. */
  opacity: number;
  /** Viewer pose last frame, for following their own motion without lag. */
  cam: CamPose | null;
}

export function makeFollow(): Follow {
  return { x: 0, y: 0, vx: 0, vy: 0, heading: 0, turn: 0, stride: 0, walk: 0, spot: null, opacity: 0, cam: null };
}

const spotCost = (s: Spot) => (s.ahead - FOLLOW.ahead) ** 2 + 1.5 * (Math.abs(s.right) - FOLLOW.right) ** 2 + (s.right < 0 ? 4 : 0);

/** Candidate offsets, best first: around the preferred spot on the right, then mirrored on the left. */
export const SPOTS: Spot[] = (() => {
  const out: Spot[] = [];
  for (const ahead of [2.9, 2.6, 3.2, 3.5, 2.3, 3.9, 2.0])
    for (const r of [1.25, 1.1, 1.4, 1.7, 0.85, 2.0]) out.push({ ahead, right: r }, { ahead, right: -r });
  return out.sort((a, b) => spotCost(a) - spotCost(b));
})();

export function spotWorld(c: CamPose, s: Spot, out = { x: 0, y: 0 }) {
  const cs = Math.cos(c.yaw), sn = Math.sin(c.yaw);
  out.x = c.x + cs * s.ahead - sn * s.right;
  out.y = c.y + sn * s.ahead + cs * s.right;
  return out;
}

/** Spot at the preferred offset from the viewer, ahead and to the right. */
export const followGoal = (c: CamPose, out = { x: 0, y: 0 }) => spotWorld(c, SPOTS[0], out);

const sw = { x: 0, y: 0 };
/**
 * Best free spot near the preferred offset. The current spot is kept while it stays free unless a clearly
 * better one opens, so he does not hop between spots as the viewer looks around.
 */
export function pickSpot(c: CamPose, free: (x: number, y: number) => boolean, current: Spot | null): Spot | null {
  let best: Spot | null = null;
  for (const s of SPOTS) {
    spotWorld(c, s, sw);
    if (free(sw.x, sw.y)) { best = s; break; }
  }
  if (best && current && best !== current && spotCost(current) - spotCost(best) < 0.6) {
    spotWorld(c, current, sw);
    if (free(sw.x, sw.y)) return current;
  }
  return best;
}

/** Jump straight to his spot, facing the viewer at three quarters. */
export function snapFollow(f: Follow, c: CamPose) {
  const g = spotWorld(c, f.spot ?? SPOTS[0]);
  f.x = g.x; f.y = g.y; f.vx = 0; f.vy = 0; f.turn = 0; f.walk = 0;
  f.cam = { ...c };
  f.heading = restHeading(f, c);
}

/** Facing when standing by: mostly toward the viewer, partly along their view. */
export function restHeading(f: Pick<Follow, 'x' | 'y'>, c: CamPose): number {
  const toCam = Math.atan2(c.y - f.y, c.x - f.x);
  return wrapAngle(toCam + wrapAngle(c.yaw - toCam) * 0.35);
}

const goal = { x: 0, y: 0 };
const hs = { x: 0, v: 0 };

/**
 * Ease toward his spot with a critically damped spring that also carries the viewer's own walking speed (so
 * he keeps pace instead of trailing), keep out of their personal space, turn to `face` when standing, and fade
 * when `visible` is false (no free spot, or passing through equipment).
 */
export function stepFollow(f: Follow, c: CamPose, face: number | null, dt: number, visible = true) {
  const h = clamp(dt, 0, 0.1);
  if (!f.cam) snapFollow(f, c);
  spotWorld(c, f.spot ?? SPOTS[0], goal);
  // Hidden and far off: reappear at the spot rather than walk in from nowhere.
  if (Math.hypot(goal.x - f.x, goal.y - f.y) > FOLLOW.snap || (f.opacity < 0.03 && visible)) snapFollow(f, c);
  const prev = f.cam!;
  const cvx = h > 1e-4 ? (c.x - prev.x) / h : 0, cvy = h > 1e-4 ? (c.y - prev.y) / h : 0;
  const keep = Math.hypot(cvx, cvy) < 8; // a teleport is not walking speed
  f.cam = { ...c };
  const w = FOLLOW.omega, n = Math.max(1, Math.ceil(h / (1 / 60)));
  for (let i = 0; i < n; i++) {
    const s = h / n;
    const ax = w * w * (goal.x - f.x) + 2 * w * ((keep ? cvx : 0) - f.vx);
    const ay = w * w * (goal.y - f.y) + 2 * w * ((keep ? cvy : 0) - f.vy);
    f.vx += ax * s; f.vy += ay * s;
    const sp = Math.hypot(f.vx, f.vy);
    if (sp > FOLLOW.maxSpeed) { f.vx *= FOLLOW.maxSpeed / sp; f.vy *= FOLLOW.maxSpeed / sp; }
    f.x += f.vx * s; f.y += f.vy * s;
  }
  if (Math.hypot(goal.x - f.x, goal.y - f.y) < 0.004 && Math.hypot(f.vx, f.vy) < 0.01) { f.x = goal.x; f.y = goal.y; f.vx = 0; f.vy = 0; }
  const ox = f.x - c.x, oy = f.y - c.y, od = Math.hypot(ox, oy);
  if (od < FOLLOW.minGap) {
    const gx = goal.x - c.x, gy = goal.y - c.y, gl = Math.hypot(gx, gy) || 1;
    const ux = od > 1e-6 ? ox / od : gx / gl, uy = od > 1e-6 ? oy / od : gy / gl;
    f.x = c.x + ux * FOLLOW.minGap;
    f.y = c.y + uy * FOLLOW.minGap;
    const vin = f.vx * ux + f.vy * uy;
    if (vin < 0) { f.vx -= vin * ux; f.vy -= vin * uy; }
  }
  const speed = Math.hypot(f.vx, f.vy);
  const wantHeading = speed > 0.35 ? Math.atan2(f.vy, f.vx) : face ?? f.heading;
  damp(wrapAngle(f.heading - wantHeading), f.turn, 0, 7, h, hs);
  f.heading = wrapAngle(wantHeading + hs.x);
  f.turn = Math.abs(hs.v) < 1e-3 && Math.abs(hs.x) < 1e-3 ? 0 : hs.v;
  const walkWant = Math.max(gaitAmount(speed), Math.min(0.5, Math.abs(f.turn) * 0.22));
  f.walk += (walkWant - f.walk) * (1 - Math.exp(-h * 8));
  if (f.walk < 0.003 && walkWant === 0) f.walk = 0;
  // The cycle follows the distance actually covered with the stride actually shown, so his feet do not skate at any
  // pace (the viewer's walking speed is followed, never assumed). Turning on the spot steps at a calm rate.
  const rate = Math.max(strideRate(speed, f.walk), (TAU * Math.abs(f.turn) * 0.35) / 1.5);
  f.stride = (f.stride + rate * h) % (TAU * 1000);
  const o = visible ? 1 : 0;
  f.opacity += (o - f.opacity) * (1 - Math.exp(-h * 7));
  if (Math.abs(o - f.opacity) < 0.01) f.opacity = o;
}

/** True while following still needs frames. */
export const followBusy = (f: Follow) => f.vx !== 0 || f.vy !== 0 || f.walk > 0 || f.turn !== 0 || (f.opacity > 0 && f.opacity < 1);

/** Figure rotation about Y for a plan heading (the figure faces +Z; plan x = 3D X, plan y = 3D Z). */
export const headingToRotY = (heading: number) => Math.PI / 2 - heading;

/** Direction from a figure-frame point to a world point, expressed in the figure frame. */
export function towardLocal(px: number, pz: number, rotY: number, from: { x: number; y: number; z: number }, tx: number, ty: number, tz: number, out: Vector3): Vector3 {
  const wx = tx - px, wz = tz - pz, c = Math.cos(rotY), s = Math.sin(rotY);
  // Inverse of a rotation about Y by rotY.
  out.set(wx * c - wz * s - from.x, ty - from.y, wx * s + wz * c - from.z);
  const L = out.length();
  return L > 1e-6 ? out.divideScalar(L) : out.set(0, 0, 1);
}
