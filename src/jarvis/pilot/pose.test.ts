import { describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import {
  BEAM_TO_S, DIM, FOLLOW, GAIT_THIGH, LEG_R, gaitAmount, strideRate, NOD_S, PLACE_RETURN_S, SPOTS, armQuat, beamLevel, chestQuat, createRig, damp,
  effectiveGesture, followBusy, followGoal, gait, handQuat, headingToRotY, makeFollow, makeInput, pickSpot,
  snapFollow, solveArm, spotWorld, stepFollow, stepRig, talkMotion, targetPose, towardLocal, wristOf, zeroPose,
  type ArmAngles, type PilotInput, type Pose,
} from './pose';

const arm = (): ArmAngles => ({ yaw: 0, pitch: 0, twist: 0, elbow: 0, roll: 0 });
const shoulder = (side: 1 | -1) => new Vector3(side * DIM.shoulderX, DIM.shoulderY, 0);

function palmOf(side: 1 | -1, a: ArmAngles) {
  const q = armQuat(0, a.yaw, a.pitch, a.twist, new Quaternion())
    .multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -a.elbow))
    .multiply(handQuat(side, a.roll, 0, new Quaternion()));
  return new Vector3(-side, 0, 0).applyQuaternion(q);
}

function run(inp: PilotInput, seconds: number, rig = createRig(inp)) {
  const dt = 1 / 60;
  for (let t = 0; t < seconds; t += dt) {
    inp.t += dt;
    inp.since += dt;
    stepRig(rig, inp, dt);
  }
  return rig;
}

describe('damp', () => {
  it('settles on the target without overshoot', () => {
    const s = { x: 0, v: 0 };
    let x = 0, v = 0, max = 0;
    for (let i = 0; i < 240; i++) {
      damp(x, v, 1, 10, 1 / 60, s);
      x = s.x; v = s.v;
      max = Math.max(max, x);
    }
    expect(max).toBeLessThanOrEqual(1 + 1e-9);
    expect(x).toBeCloseTo(1, 4);
  });

  it('is independent of the step size', () => {
    const a = { x: 0, v: 0 }, b = { x: 0, v: 0 };
    damp(0, 0, 1, 8, 0.2, a);
    let x = 0, v = 0;
    for (let i = 0; i < 20; i++) { damp(x, v, 1, 8, 0.01, b); x = b.x; v = b.v; }
    expect(x).toBeCloseTo(a.x, 6);
  });
});

describe('solveArm', () => {
  const cases: [1 | -1, [number, number, number], [number, number, number]][] = [
    [1, [0.25, -0.3, 0.02], [0.3, 0, -1]],
    [-1, [-0.25, -0.3, 0.02], [-0.3, 0, -1]],
    [-1, [-0.2, 0.22, 0.5], [-0.5, -1, -0.3]],
    [1, [0.22, 0.33, 0.04], [1, -0.1, 0.5]],
    [-1, [0, 0.2, 0.19], [-0.3, -1, 0]],
    [1, [-0.04, -0.03, 0.2], [1, -0.6, -0.2]],
    [-1, [-0.6, 0.1, 0.1], [-0.2, -1, 0]],
  ];
  it.each(cases)('reaches a reachable wrist target (side %i)', (side, h, p) => {
    const hand = new Vector3(...h);
    const a = solveArm(side, hand, new Vector3(...p), null, arm());
    expect(wristOf(side, a).distanceTo(hand)).toBeLessThan(1e-3);
    expect(a.elbow).toBeGreaterThanOrEqual(0);
    expect(a.elbow).toBeLessThan(Math.PI);
  });

  it('stretches straight toward an out of reach target', () => {
    const dir = new Vector3(-0.3, 0.2, 1).normalize();
    const a = solveArm(-1, shoulder(-1).addScaledVector(dir, 3), new Vector3(0, -1, 0), null, arm());
    const w = wristOf(-1, a).sub(shoulder(-1));
    expect(a.elbow).toBeLessThan(0.05);
    expect(w.normalize().dot(dir)).toBeGreaterThan(0.999);
  });

  it('bends the elbow toward the pole', () => {
    const hand = new Vector3(-0.2, -0.1, 0.3);
    const a = solveArm(-1, hand, new Vector3(0, -1, 0), null, arm());
    const elbow = shoulder(-1).add(new Vector3(0, -DIM.upper, 0).applyQuaternion(armQuat(0, a.yaw, a.pitch, a.twist, new Quaternion())));
    const mid = shoulder(-1).lerp(hand, 0.5);
    expect(elbow.y).toBeLessThan(mid.y);
  });

  it('turns the palm the way it is asked', () => {
    const down = new Vector3(0, -1, 0);
    const a = solveArm(-1, new Vector3(-0.2, -0.05, 0.42), new Vector3(-0.5, -1, -0.3), down, arm());
    expect(palmOf(-1, a).dot(down)).toBeGreaterThan(0.9);
    const b = solveArm(1, new Vector3(0.25, -0.3, 0.02), new Vector3(0.3, 0, -1), new Vector3(-1, 0, 0), arm());
    expect(palmOf(1, b).x).toBeLessThan(-0.9);
  });
});

describe('gestures', () => {
  const base = () => makeInput();

  it('fills in from the phase when no gesture is set', () => {
    expect(effectiveGesture('idle', 'listening', 0)).toBe('listen');
    expect(effectiveGesture('idle', 'thinking', 0)).toBe('think');
    expect(effectiveGesture('idle', 'speaking', 0)).toBe('talk');
    expect(effectiveGesture('point', 'speaking', 0)).toBe('point');
    expect(effectiveGesture('nod', 'idle', 0)).toBe('idle');
    expect(effectiveGesture('place', 'idle', PLACE_RETURN_S + 0.1)).toBe('idle');
  });

  it('points the right arm along the aim', () => {
    for (const d of [[0, 0, 1], [-1, 0.2, 0.6], [0.4, -0.5, 0.7], [-0.8, -0.3, 0.2]] as const) {
      const inp = base();
      inp.gesture = 'point';
      inp.aim = new Vector3(...d).normalize();
      const p = targetPose(inp, zeroPose());
      const a = { yaw: p.rYaw, pitch: p.rPitch, twist: p.rTwist, elbow: p.rElbow };
      const dir = wristOf(-1, a).sub(shoulder(-1)).normalize().applyQuaternion(chestQuat(p, new Quaternion()));
      expect(dir.dot(inp.aim)).toBeGreaterThan(0.995);
      expect(p.rIndex).toBe(1);
    }
  });

  it('lifts the left hand near the ear when listening', () => {
    const inp = base();
    inp.gesture = 'listen';
    const p = targetPose(inp, zeroPose());
    const w = wristOf(1, { yaw: p.lYaw, pitch: p.lPitch, twist: p.lTwist, elbow: p.lElbow });
    expect(w.y).toBeGreaterThan(DIM.shoulderY);
    expect(w.distanceTo(new Vector3(0.16, DIM.neckY + 0.1, 0))).toBeLessThan(0.2);
  });

  it('brings the right hand to the chin when thinking', () => {
    const inp = base();
    inp.gesture = 'think';
    const p = targetPose(inp, zeroPose());
    const w = wristOf(-1, { yaw: p.rYaw, pitch: p.rPitch, twist: p.rTwist, elbow: p.rElbow });
    expect(w.y).toBeGreaterThan(DIM.shoulderY - 0.05);
    expect(w.z).toBeGreaterThan(0.1);
    expect(Math.abs(w.x)).toBeLessThan(0.12);
  });

  it('reaches forward and down to place, then comes back', () => {
    const inp = base();
    inp.gesture = 'place';
    inp.aim = new Vector3(0, -0.2, 1).normalize();
    inp.since = 0;
    const rig = run(inp, 0.5);
    const reach = wristOf(-1, { yaw: rig.pose.rYaw, pitch: rig.pose.rPitch, twist: rig.pose.rTwist, elbow: rig.pose.rElbow });
    expect(reach.z).toBeGreaterThan(0.25);
    run(inp, 1.6, rig);
    const back = wristOf(-1, { yaw: rig.pose.rYaw, pitch: rig.pose.rPitch, twist: rig.pose.rTwist, elbow: rig.pose.rElbow });
    expect(back.z).toBeLessThan(0.12);
    expect(back.y).toBeLessThan(-0.2);
  });

  it('nods and then holds still', () => {
    const inp = base();
    inp.still = true;
    inp.gesture = 'nod';
    inp.since = 0;
    const rig = createRig(inp);
    let lo = 0, hi = 0;
    for (let t = 0; t < NOD_S; t += 1 / 60) {
      inp.since = t;
      stepRig(rig, inp, 1 / 60);
      lo = Math.min(lo, rig.shown.headPitch);
      hi = Math.max(hi, rig.shown.headPitch);
    }
    expect(hi - lo).toBeGreaterThan(0.3);
    inp.since = NOD_S + 1;
    for (let i = 0; i < 120; i++) stepRig(rig, inp, 1 / 60);
    expect(stepRig(rig, inp, 1 / 60)).toBe(false);
  });

  it('settles into rest and reports idle', () => {
    const inp = base();
    inp.still = true;
    const rig = run(inp, 2);
    expect(stepRig(rig, inp, 1 / 60)).toBe(false);
    for (const v of Object.values(rig.shown)) expect(Number.isFinite(v)).toBe(true);
  });

  it('settles at rest even with idle motion on, so rendering can stop', () => {
    const inp = base();
    inp.still = false;
    const rig = run(inp, 3);
    expect(stepRig(rig, inp, 1 / 60)).toBe(false);
    inp.gesture = 'listen';
    run(inp, 2, rig);
    expect(stepRig(rig, inp, 1 / 60)).toBe(false);
  });

  it('blends smoothly between gestures', () => {
    const inp = base();
    inp.still = true;
    const rig = run(inp, 1);
    inp.gesture = 'point';
    inp.since = 0;
    let prev: Pose = { ...rig.shown }, worst = 0;
    for (let i = 0; i < 90; i++) {
      inp.since += 1 / 60;
      stepRig(rig, inp, 1 / 60);
      for (const k of Object.keys(prev) as (keyof Pose)[]) worst = Math.max(worst, Math.abs(rig.shown[k] - prev[k]));
      prev = { ...rig.shown };
    }
    expect(worst).toBeLessThan(0.25);
  });

  it('shows the beam for about 600 ms', () => {
    expect(beamLevel('point', 0)).toBe(0);
    expect(beamLevel('point', 0.4)).toBeGreaterThan(0.5);
    expect(beamLevel('place', 0.4)).toBeGreaterThan(0.5);
    expect(beamLevel('talk', 0.4)).toBe(0);
    expect(beamLevel('point', BEAM_TO_S + 0.01)).toBe(0);
  });
});

describe('gait', () => {
  it('swings the legs in opposition and the arms against them', () => {
    const p = gait(1, Math.PI / 2, zeroPose());
    expect(p.lThigh).toBeGreaterThan(0.3);
    expect(p.rThigh).toBeLessThan(-0.3);
    expect(p.lSwing).toBeLessThan(0);
    expect(p.rSwing).toBeGreaterThan(0);
  });

  it('does nothing when standing', () => {
    expect(gait(0, 1.3, zeroPose())).toEqual(zeroPose());
  });

  it('keeps a held arm out of the swing', () => {
    const p = gait(1, Math.PI / 2, zeroPose(), 1, 0);
    expect(p.rSwing).toBe(0);
  });
});

describe('companion', () => {
  const allFree = () => true;
  /** A companion already shown at his spot beside a viewer at the origin facing east. */
  const ready = () => {
    const f = makeFollow();
    const c = { x: 0, y: 0, yaw: 0 };
    for (let i = 0; i < 60; i++) stepFollow(f, c, null, 1 / 60);
    return { f, c };
  };

  it('prefers a spot about 3 m away, ahead and to the right, with the whole body in view', () => {
    for (const yaw of [0, 1, -2.4]) {
      const c = { x: 3, y: -2, yaw };
      const g = followGoal(c);
      const dx = g.x - c.x, dy = g.y - c.y;
      const ahead = dx * Math.cos(yaw) + dy * Math.sin(yaw);
      const right = -dx * Math.sin(yaw) + dy * Math.cos(yaw);
      expect(ahead).toBeGreaterThanOrEqual(2.6);
      expect(ahead).toBeLessThanOrEqual(3.2);
      expect(right).toBeGreaterThanOrEqual(1.1);
      expect(right).toBeLessThanOrEqual(1.4);
      // Feet inside a 70 degree vertical view from eye height; the figure fills about 40 to 50 % of it.
      const d = Math.hypot(dx, dy), half = Math.tan((35 * Math.PI) / 180);
      expect(1.65 / d).toBeLessThan(half);
      expect((1.65 / d + 0.18 / d) / (2 * half)).toBeGreaterThan(0.38);
    }
  });

  it('picks the preferred spot when free and a nearby one when it is blocked', () => {
    const c = { x: 0, y: 0, yaw: 0 };
    expect(pickSpot(c, allFree, null)).toBe(SPOTS[0]);
    const g = followGoal(c);
    const s = pickSpot(c, (x, y) => Math.hypot(x - g.x, y - g.y) > 0.5, null)!;
    expect(s).not.toBe(SPOTS[0]);
    const w = spotWorld(c, s);
    expect(Math.hypot(w.x - g.x, w.y - g.y)).toBeGreaterThan(0.5);
    expect(s.right).toBeGreaterThan(0);
  });

  it('falls back to the left side, and to nothing when all is blocked', () => {
    const c = { x: 0, y: 0, yaw: 0 };
    expect(pickSpot(c, (_x, y) => y < 0, null)!.right).toBeLessThan(0);
    expect(pickSpot(c, () => false, null)).toBeNull();
  });

  it('keeps its current spot while it stays free', () => {
    const c = { x: 0, y: 0, yaw: 0 };
    const near = SPOTS.find(s => s !== SPOTS[0] && s.right > 0)!;
    expect(pickSpot(c, allFree, near)).toBe(near);
  });

  it('walks to the new spot with the gait when the viewer turns fast, then stops', () => {
    const { f, c } = ready();
    c.yaw = 1.6;
    let walked = 0, jump = 0, px = f.x, py = f.y;
    for (let i = 0; i < 300; i++) {
      stepFollow(f, c, null, 1 / 60);
      walked = Math.max(walked, f.walk);
      jump = Math.max(jump, Math.hypot(f.x - px, f.y - py));
      px = f.x; py = f.y;
    }
    const g = followGoal(c);
    expect(Math.hypot(f.x - g.x, f.y - g.y)).toBeLessThan(0.05);
    expect(walked).toBeGreaterThan(0.5);
    expect(jump).toBeLessThanOrEqual(FOLLOW.maxSpeed / 60 + 1e-9);
    expect(f.walk).toBe(0);
    expect(followBusy(f)).toBe(false);
  });

  it('keeps pace with a viewer walking straight', () => {
    const { f, c } = ready();
    for (let i = 0; i < 240; i++) { c.x += 1.4 / 60; stepFollow(f, c, null, 1 / 60); }
    const g = followGoal(c);
    expect(Math.hypot(f.x - g.x, f.y - g.y)).toBeLessThan(0.15);
    expect(f.walk).toBeGreaterThan(0.8);
  });

  it('never comes closer than 1.2 m', () => {
    const { f, c } = ready();
    for (let i = 0; i < 400; i++) {
      c.x += (3.4 / 60) * Math.cos(i / 40);
      c.y += (3.4 / 60) * Math.sin(i / 70);
      c.yaw = Math.sin(i / 30) * 3;
      stepFollow(f, c, null, 1 / 60);
      expect(Math.hypot(f.x - c.x, f.y - c.y)).toBeGreaterThanOrEqual(FOLLOW.minGap - 1e-9);
    }
  });

  it('fades out when told to hide and comes back at his spot', () => {
    const { f, c } = ready();
    expect(f.opacity).toBe(1);
    for (let i = 0; i < 90; i++) stepFollow(f, c, null, 1 / 60, false);
    expect(f.opacity).toBe(0);
    c.x = 5;
    stepFollow(f, c, null, 1 / 60, true);
    const g = followGoal(c);
    expect(Math.hypot(f.x - g.x, f.y - g.y)).toBeLessThan(0.01);
  });

  it('turns to face a heading while standing', () => {
    const f = makeFollow();
    const c = { x: 0, y: 0, yaw: 0 };
    snapFollow(f, c);
    for (let i = 0; i < 180; i++) stepFollow(f, c, 2, 1 / 60);
    expect(f.heading).toBeCloseTo(2, 2);
  });

  it('maps headings and directions into the figure frame', () => {
    const rotY = headingToRotY(0); // facing plan +x
    const v = towardLocal(0, 0, rotY, { x: 0, y: 0, z: 0 }, 5, 0, 0, new Vector3());
    expect(v.z).toBeCloseTo(1, 6);
    const r = towardLocal(0, 0, rotY, { x: 0, y: 0, z: 0 }, 0, 0, 5, new Vector3()); // plan +y is the right side
    expect(r.x).toBeCloseTo(-1, 6);
  });
});

describe('talking and listening', () => {
  it('nods with the phrase and bobs on stressed syllables', () => {
    const base = { t: 0, level: 0, energy: 0, still: true };
    const quiet = talkMotion(base, zeroPose());
    const phrase = talkMotion({ ...base, level: 0.6, energy: 0.6 }, zeroPose());
    const stress = talkMotion({ ...base, level: 1, energy: 0.6 }, zeroPose());
    expect(phrase.headPitch - quiet.headPitch).toBeGreaterThan(0.05);
    expect(stress.headPitch).toBeGreaterThan(phrase.headPitch + 0.02);
    expect(stress.headPitch).toBeLessThan(0.15);
    expect(talkMotion({ ...base, level: 1, energy: 1 }, zeroPose(), false).rElbow).toBe(0);
  });

  it('moves the head smoothly while he talks, without jitter', () => {
    const inp = makeInput();
    inp.phase = 'speaking';
    inp.gesture = 'talk';
    inp.level = 0.5;
    inp.energy = 0.5;
    const rig = createRig(inp);
    let last = rig.shown.headPitch, maxStep = 0;
    for (let i = 0; i < 240; i++) {
      inp.t += 1 / 60;
      inp.since += 1 / 60;
      // A smoothed level, as the face provides it.
      inp.level = 0.5 + 0.4 * Math.sin(inp.t * 9);
      inp.energy = 0.5 + 0.1 * Math.sin(inp.t * 1.5);
      stepRig(rig, inp, 1 / 60);
      maxStep = Math.max(maxStep, Math.abs(rig.shown.headPitch - last));
      last = rig.shown.headPitch;
    }
    expect(maxStep).toBeLessThan(0.02);
  });

  it('leans in toward the viewer to listen', () => {
    const inp = makeInput();
    inp.still = true;
    const idle = targetPose(inp, zeroPose());
    inp.phase = 'listening';
    const listen = targetPose(inp, zeroPose());
    expect(listen.spinePitch - idle.spinePitch).toBeGreaterThan(0.05);
    expect(Math.abs(listen.headRoll)).toBeGreaterThan(0.1);
  });
});

describe('feet stay planted while walking', () => {
  it('each stance sweeps the foot back as far as the body travels, at any pace', () => {
    for (const speed of [0.4, 1, 1.4, 1.7, 2.5, 3.9, FOLLOW.maxSpeed]) {
      const g = gaitAmount(speed), rate = strideRate(speed, g);
      const stanceS = Math.PI / rate; // half a cycle
      const sweep = 2 * LEG_R * Math.sin(GAIT_THIGH * g);
      expect(Math.abs(speed * stanceS - sweep) / sweep).toBeLessThan(1e-6);
    }
  });

  it('steps at a natural cadence when walking, faster when running', () => {
    const steps = (v: number) => (2 * strideRate(v, gaitAmount(v))) / (2 * Math.PI);
    for (const v of [0.6, 1.4, 1.7]) {
      expect(steps(v)).toBeGreaterThan(1.5);
      expect(steps(v)).toBeLessThan(2.4);
    }
    expect(steps(3.9)).toBeGreaterThan(steps(1.7));
  });

  it('keeps pace with a faster walk without the cycle running away', () => {
    const f = makeFollow(), c = { x: 0, y: 0, yaw: 0 };
    stepFollow(f, c, null, 1 / 60);
    let maxGap = 0;
    for (let i = 0; i < 300; i++) {
      c.x += 1.7 / 60;
      const before = f.stride;
      stepFollow(f, c, null, 1 / 60);
      if (i > 120) {
        maxGap = Math.max(maxGap, Math.hypot(f.x - followGoal(c).x, f.y - followGoal(c).y));
        expect(f.stride - before).toBeLessThan(0.2);
      }
    }
    expect(maxGap).toBeLessThan(0.15);
  });
});

describe('keeps up with a run', () => {
  it('stays near his spot while the viewer runs at 3.9 m/s', () => {
    const f = makeFollow(), c = { x: 0, y: 0, yaw: 0 };
    stepFollow(f, c, null, 1 / 60);
    let gap = 0;
    for (let i = 0; i < 300; i++) {
      c.x += 3.9 / 60;
      stepFollow(f, c, null, 1 / 60);
      if (i > 120) gap = Math.max(gap, Math.hypot(f.x - followGoal(c).x, f.y - followGoal(c).y));
    }
    expect(gap).toBeLessThan(0.3);
  });
});
