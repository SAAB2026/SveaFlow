import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import {
  CylinderGeometry, Group, Mesh, MeshBasicMaterial, Quaternion, SphereGeometry, Vector3, type BufferGeometry,
} from 'three';
import { useStore } from '../../core/store';
import { walkState } from '../../render/WalkMode';
import { useWorld } from '../../render/scene/world';
import { useJarvis, voiceLevel, type PlanPoint } from '../contract';
import { applyFace, applyPose, fingertip } from './model';
import { stepFace } from './face';
import {
  HEAD_H, SHOULDER_R, beamLevel, effectiveGesture, followBusy, headingToRotY, makeFollow, pickSpot, restHeading,
  snapFollow, stepFollow, stepRig, towardLocal,
} from './pose';
import { pilotLink, planToWorld, readJarvis } from './link';
import { insideItem, spotFree } from './space';
import { useFigure } from './useFigure';

// The pilot inside the main scene. In the walk view he keeps pace about three metres ahead and to the right of
// the viewer on free floor, turns to face them while listening or talking, and turns to the target to point or
// place. When there is nowhere free to stand nearby he fades out instead of standing inside equipment. He also
// prefers spots where he does not stand behind the corner buttons (VR, his own avatar). In every view this layer
// also publishes where the assistant's target sits on screen, so the corner figure can point at it.

export default function PilotCompanion() {
  const view = useStore(s => s.view);
  return (
    <>
      <Projector />
      {view === 'walk' && <Companion />}
    </>
  );
}

function Projector() {
  const camera = useThree(s => s.camera);
  const gl = useThree(s => s.gl);
  useEffect(() => {
    const v = new Vector3();
    const project = (p: PlanPoint) => {
      planToWorld(p, useWorld.getState().world === 'site', false, v).project(camera);
      if (v.z > 1 || v.z < -1) return null;
      const r = gl.domElement.getBoundingClientRect();
      return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
    };
    pilotLink.project = project;
    return () => { if (pilotLink.project === project) pilotLink.project = null; };
  }, [camera, gl]);
  return null;
}

const HEAD = { x: 0, y: HEAD_H, z: 0 };
/** The world is lit far brighter than his cam; this keeps his colours the same. */
const WORLD_EXPOSURE = 0.66;
/** Seconds between searches for a free spot. */
const SEARCH_S = 0.12;
const noRaycast = () => {};
/** His height and half width in metres, for the screen box he covers. */
const BODY_H = 1.95, BODY_HALF_W = 0.45;
/** Corner controls he should not stand behind, re-read at most this often (ms). */
const CHROME_MS = 500;
const CHROME_SEL = 'button[title="Walk in VR"], [data-pilot][data-avatar]';

interface Rect { l: number; t: number; r: number; b: number }

/** Screen boxes of the corner controls, cached briefly. */
function makeChrome() {
  let at = -1e9, rects: Rect[] = [];
  return () => {
    const now = performance.now();
    if (now - at < CHROME_MS) return rects;
    at = now;
    rects = [];
    document.querySelectorAll(CHROME_SEL).forEach(el => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) rects.push({ l: r.left - 8, t: r.top - 8, r: r.right + 8, b: r.bottom + 8 });
    });
    return rects;
  };
}

/** Thin glowing line from the fingertip to the target, with a small dot where it lands. */
function makeBeam() {
  const group = new Group();
  group.visible = false;
  const tube = new CylinderGeometry(1, 1, 1, 6, 1, true);
  const ball = new SphereGeometry(1, 12, 8);
  const mat = (color: string, opacity: number) =>
    new MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, toneMapped: false });
  const core = new Mesh(tube, mat('#7dd3fc', 0.95));
  const halo = new Mesh(tube, mat('#0ea5e9', 0.3));
  const dot = new Mesh(ball, mat('#38bdf8', 0.9));
  for (const m of [core, halo, dot]) { m.raycast = noRaycast; m.renderOrder = 4; m.frustumCulled = false; group.add(m); }
  const up = new Vector3(0, 1, 0), d = new Vector3(), q = new Quaternion();
  return {
    group,
    show(a: Vector3, b: Vector3, level: number) {
      d.subVectors(b, a);
      const len = d.length();
      if (len < 1e-3) { group.visible = false; return; }
      q.setFromUnitVectors(up, d.divideScalar(len));
      for (const m of [core, halo]) { m.position.addVectors(a, b).multiplyScalar(0.5); m.quaternion.copy(q); }
      core.scale.set(0.006, len, 0.006);
      halo.scale.set(0.018, len, 0.018);
      dot.position.copy(b);
      dot.scale.setScalar(0.035 + 0.02 * level);
      (core.material as MeshBasicMaterial).opacity = 0.95 * level;
      (halo.material as MeshBasicMaterial).opacity = 0.3 * level;
      (dot.material as MeshBasicMaterial).opacity = 0.9 * level;
      group.visible = true;
    },
    hide() { group.visible = false; },
    dispose() {
      for (const g of [tube, ball] as BufferGeometry[]) g.dispose();
      for (const m of [core, halo, dot]) (m.material as MeshBasicMaterial).dispose();
    },
  };
}

function Companion() {
  const { model, rig, inp, face: mood } = useFigure(true, WORLD_EXPOSURE);
  const invalidate = useThree(s => s.invalidate);
  const follow = useMemo(makeFollow, []);
  const beam = useMemo(makeBeam, []);
  const frame = useRef({ site: null as boolean | null, building: '' });
  const search = useRef({ at: -1, free: false });
  const v = useMemo(() => ({ target: new Vector3(), aim: new Vector3(), tip: new Vector3(), a: new Vector3(), b: new Vector3() }), []);
  const chrome = useMemo(makeChrome, []);
  const gl = useThree(s => s.gl);

  useEffect(() => useJarvis.subscribe(() => invalidate()), [invalidate]);
  useEffect(() => () => beam.dispose(), [beam]);

  useFrame(({ camera }, delta) => {
    const s = useJarvis.getState();
    readJarvis(inp, s);
    // Standing idle he renders only on demand, so glints start on their own only while he talks, listens or walks.
    const faceActive = stepFace(mood, { phase: s.phase, t: inp.t, still: inp.still, glints: s.phase !== 'idle' || followBusy(follow), voice: voiceLevel() }, delta);
    inp.level = mood.level;
    inp.energy = mood.energy;
    const cam = { x: walkState.x, y: walkState.y, yaw: walkState.yaw };
    const project = useStore.getState().project, site = walkState.site;
    const free = (x: number, y: number) => spotFree(project, site, cam, { x, y });
    // Standing at (x, y), does his on-screen box cover a corner control?
    const rects = chrome();
    const box = gl.domElement.getBoundingClientRect();
    const clear = (x: number, y: number) => {
      if (!rects.length) return true;
      const feet = v.a.set(x, 0, y).project(camera), head = v.b.set(x, BODY_H, y).project(camera);
      if (feet.z > 1 || head.z > 1) return true;
      const fy = box.top + ((1 - feet.y) / 2) * box.height, hy = box.top + ((1 - head.y) / 2) * box.height;
      const cx = box.left + ((feet.x + 1) / 2) * box.width, half = ((fy - hy) / BODY_H) * BODY_HALF_W;
      return !rects.some(r => cx - half < r.r && cx + half > r.l && hy < r.b && fy > r.t);
    };
    // The walk changes frame between the compound and a building's plan: start again beside the viewer.
    const fresh = frame.current.site !== site || frame.current.building !== project.activeBuildingId;
    if (fresh || inp.t - search.current.at > SEARCH_S) {
      const keep = fresh ? null : follow.spot;
      // Rather somewhere clear of the corner controls; anywhere free if no such spot is near.
      const spot = pickSpot(cam, (x, y) => free(x, y) && clear(x, y), keep) ?? pickSpot(cam, free, keep);
      search.current = { at: inp.t, free: !!spot };
      if (spot) follow.spot = spot;
    }
    if (fresh) {
      snapFollow(follow, cam);
      frame.current = { site, building: project.activeBuildingId };
    }
    const g = effectiveGesture(s.gesture, s.phase, inp.since);
    const aiming = (g === 'point' || g === 'place') && !!s.target;
    if (s.target) planToWorld(s.target, walkState.site, s.gesture === 'place', v.target);

    let face: number;
    if (aiming) face = Math.atan2(v.target.z - follow.y, v.target.x - follow.x);
    else if (g === 'listen' || g === 'talk' || s.gesture === 'nod' || s.gesture === 'shake') face = Math.atan2(cam.y - follow.y, cam.x - follow.x);
    else face = restHeading(follow, cam);
    const visible = search.current.free && !insideItem(project, site, follow);
    stepFollow(follow, cam, face, delta, visible);
    model.setOpacity(follow.opacity);

    const rotY = headingToRotY(follow.heading);
    model.root.position.set(follow.x, 0, follow.y);
    model.root.rotation.y = rotY;
    towardLocal(follow.x, follow.y, rotY, HEAD, cam.x, camera.position.y, cam.y, inp.look);
    inp.aim = aiming ? towardLocal(follow.x, follow.y, rotY, SHOULDER_R, v.target.x, v.target.y, v.target.z, v.aim) : null;
    inp.walk = follow.walk;
    inp.stride = follow.stride;
    let active = stepRig(rig, inp, delta) || faceActive;
    applyFace(model, mood);
    applyPose(model, rig.shown);

    const level = s.target && follow.opacity > 0.5 ? beamLevel(s.gesture, inp.since) : 0;
    if (level > 0) {
      model.root.updateMatrixWorld(true);
      beam.show(fingertip(model, v.tip), v.target, level);
      active = true;
    } else beam.hide();
    if ((active && follow.opacity > 0) || followBusy(follow)) invalidate();
  });

  return (
    <>
      <primitive object={model.root} />
      <primitive object={beam.group} />
    </>
  );
}
