import { describe, expect, it } from 'vitest';
import { Box3, Vector3, type Mesh } from 'three';
import { applyPose, createPilot, fingertip } from './model';
import type { PilotGesture } from '../contract';
import { HEAD_H, SHOULDER_R, createRig, makeInput, stepRig, targetPose, zeroPose } from './pose';

function settle(gesture: PilotGesture, aim: Vector3 | null = null, seconds = 2) {
  const inp = makeInput();
  inp.still = true;
  inp.gesture = gesture;
  inp.aim = aim;
  inp.since = 0;
  const rig = createRig(inp);
  for (let i = 0; i < seconds * 60; i++) { inp.since += 1 / 60; stepRig(rig, inp, 1 / 60); }
  return rig;
}

describe('pilot model', () => {
  it('stands about 1.8 m tall with the boots on the floor', () => {
    const m = createPilot();
    applyPose(m, targetPose({ ...makeInput(), still: true }, zeroPose()));
    m.root.updateMatrixWorld(true);
    const b = new Box3().setFromObject(m.root);
    expect(b.max.y).toBeGreaterThan(1.76);
    expect(b.max.y).toBeLessThan(1.88);
    expect(b.min.y).toBeGreaterThan(-0.02);
    expect(b.min.y).toBeLessThan(0.02);
    expect(b.max.x - b.min.x).toBeLessThan(0.8);
  });

  it('stays cheap: one shared body material and a few thousand vertices', () => {
    const m = createPilot();
    const mats = new Set<unknown>();
    let verts = 0, meshes = 0;
    m.root.traverse(o => {
      const mesh = o as Mesh;
      if (!mesh.isMesh) return;
      meshes++;
      mats.add(mesh.material);
      verts += mesh.geometry.attributes.position.count;
    });
    expect(mats.size).toBeLessThanOrEqual(3);
    expect(meshes).toBeLessThanOrEqual(24);
    expect(verts).toBeLessThan(8000);
  });

  it('puts the head where the pose math expects it', () => {
    const m = createPilot();
    applyPose(m, zeroPose());
    m.root.updateMatrixWorld(true);
    const head = m.bones.head.getWorldPosition(new Vector3());
    expect(head.y + 0.14).toBeCloseTo(HEAD_H, 3);
  });

  it('points the index finger along the aim, also when the figure is turned', () => {
    for (const [d, yaw] of [[[0, 0, 1], 0], [[-0.7, 0.1, 0.7], 0.8], [[0.3, -0.4, 0.86], -1.2]] as const) {
      const aim = new Vector3(...d).normalize();
      const rig = settle('point', aim);
      const m = createPilot();
      m.root.rotation.y = yaw;
      m.root.position.set(4, 0, -2);
      applyPose(m, rig.shown);
      m.root.updateMatrixWorld(true);
      const tip = fingertip(m, new Vector3());
      const shoulder = m.root.localToWorld(new Vector3(SHOULDER_R.x, SHOULDER_R.y, SHOULDER_R.z));
      const want = aim.clone().applyAxisAngle(new Vector3(0, 1, 0), yaw);
      expect(tip.sub(shoulder).normalize().dot(want)).toBeGreaterThan(0.99);
    }
  });

  it('cups the left hand over the helmet ear when listening', () => {
    const rig = settle('listen');
    const m = createPilot();
    applyPose(m, rig.shown);
    m.root.updateMatrixWorld(true);
    const tip = m.bones.fingersL.localToWorld(new Vector3(0, -0.03, 0));
    const ear = m.bones.head.localToWorld(new Vector3(0.15, 0.11, 0));
    expect(tip.distanceTo(ear)).toBeLessThan(0.1);
  });

  it('turns the palm down to place', () => {
    const rig = settle('place', new Vector3(0, -0.1, 1).normalize(), 0.9);
    const m = createPilot();
    applyPose(m, rig.pose);
    m.root.updateMatrixWorld(true);
    const hand = m.bones.handR;
    const o = hand.localToWorld(new Vector3());
    const palm = hand.localToWorld(new Vector3(1, 0, 0)).sub(o); // right palm faces local +X
    expect(palm.y).toBeLessThan(-0.8);
  });
});
