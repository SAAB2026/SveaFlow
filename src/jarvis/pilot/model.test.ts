import { describe, expect, it } from 'vitest';
import { BackSide, Box3, Vector3, type InstancedMesh, type Material, type Mesh } from 'three';
import { HELMET_SCALE, HOSE_RINGS, applyFace, applyPose, createPilot, fingertip, hoseEnds, pilotStats } from './model';
import { makeFace } from './face';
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

  it('stays cheap: a handful of draw calls and a modest triangle count', () => {
    const m = createPilot();
    const mats = new Set<Material>();
    let tris = 0, meshes = 0;
    m.root.traverse(o => {
      const mesh = o as Mesh;
      if (!mesh.isMesh) return;
      meshes++;
      mats.add(mesh.material as Material);
      const g = mesh.geometry, n = g.index ? g.index.count / 3 : g.attributes.position.count / 3;
      tris += n * ((mesh as InstancedMesh).isInstancedMesh ? (mesh as InstancedMesh).count : 1);
    });
    expect(meshes).toBeLessThanOrEqual(9);
    expect(mats.size).toBeLessThanOrEqual(7);
    expect(tris).toBeLessThan(24000);
  });

  it('inks the silhouette with one inside-out hull and keeps small details clean', () => {
    const m = createPilot();
    const hulls: Mesh[] = [];
    m.root.traverse(o => { const mesh = o as Mesh; if (mesh.isMesh && (mesh.material as Material).side === BackSide) hulls.push(mesh); });
    expect(hulls.length).toBe(2); // body and hose rings
    const st = pilotStats();
    expect(st.inked).toBeGreaterThan(30);
    expect(st.inked).toBeLessThan(st.parts);
    for (const b of ['hips', 'spine', 'torso', 'head', 'armL', 'foreR', 'handL', 'thighR', 'shinL', 'footR', 'indexR'] as const) {
      expect(st.perBone[b]).toBeGreaterThan(0);
    }
  });

  it('wears a big friendly helmet', () => {
    const m = createPilot();
    applyPose(m, zeroPose());
    m.root.updateMatrixWorld(true);
    const b = new Box3().setFromObject(m.root);
    const head = m.bones.head.getWorldPosition(new Vector3());
    // Helmet reaches about 0.3 m above the neck and is clearly wider than the neck and narrower than the shoulders.
    expect(b.max.y - head.y).toBeGreaterThan(0.28);
    expect(b.max.y - head.y).toBeLessThan(0.34);
    expect(HELMET_SCALE).toBeGreaterThan(1.1);
  });

  it('runs the hose from under the mask down to the chest, also when the head turns', () => {
    for (const [pitch, yaw] of [[0, 0], [0.3, 0.6], [-0.2, -0.8]]) {
      const m = createPilot();
      const p = zeroPose();
      p.headPitch = pitch; p.headYaw = yaw;
      applyPose(m, p);
      m.root.updateMatrixWorld(true);
      const a = new Vector3(), z = new Vector3();
      hoseEnds(m, a, z);
      const head = m.bones.head.getWorldPosition(new Vector3());
      const chest = m.bones.chest.getWorldPosition(new Vector3());
      expect(a.distanceTo(head)).toBeLessThan(0.26);
      expect(a.y).toBeGreaterThan(z.y + 0.1);
      expect(z.distanceTo(chest)).toBeLessThan(0.25);
      expect(z.z).toBeGreaterThan(chest.z + 0.12);
      expect(m.gear.hose.count).toBe(HOSE_RINGS);
    }
  });

  it('pulses the valve and lights the status light from the face state', () => {
    const m = createPilot();
    const f = makeFace();
    applyFace(m, f);
    const rest = m.gear.valve.scale.y, glow = m.gear.valveMat.emissiveIntensity;
    f.level = 1;
    f.mode = 'think';
    f.led = 1;
    applyFace(m, f);
    expect(m.gear.valve.scale.y).toBeGreaterThan(rest * 1.5);
    expect(m.gear.valveMat.emissiveIntensity).toBeGreaterThan(glow + 1);
    expect(m.gear.ledMat.color.r).toBeGreaterThan(m.gear.ledMat.color.b);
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
