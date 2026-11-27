import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import type { Hall, ViewMode } from '../../core/types';
import { useStore } from '../../core/store';
import { sceneRef } from '../sceneRef';
import WalkMode from '../WalkMode';
import { lift, clamp01, easeInOut } from './lift';

const PLAN_FOV = 12;      // perspective stand-in for the plan view during transitions
const ORBIT_FOV = 40;
const PLAN_HEIGHT = 120;
const TRANSITION_MS = 600;
const INTRO_MS = 1800;
const TOP = 1e-4;         // polar angle of the top view: straight down, north up

interface Pose { target: THREE.Vector3; r: number; phi: number; theta: number; fov: number }
interface Size { width: number; height: number }
interface Anim { t0: number; dur: number; from: Pose; to: Pose; intro: boolean; done: () => void }

const PLAN_MOUSE = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
const PLAN_TOUCH = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_PAN };
const sph = new THREE.Spherical();
const tmp = new THREE.Vector3();
const halfTan = (fov: number) => Math.tan(THREE.MathUtils.degToRad(fov) / 2);
const clonePose = (p: Pose): Pose => ({ ...p, target: p.target.clone() });

/** Plan framing that keeps the hall clear of the side panels. */
function planFrame(hall: Hall, size: Size) {
  const wide = size.width > 900;
  const padL = wide ? 300 : 24, padR = wide ? 40 : 24, padT = 76, padB = 56;
  const zoom = Math.max(2, Math.min(
    Math.max(200, size.width - padL - padR) / (hall.width + 1.5),
    Math.max(200, size.height - padT - padB) / (hall.depth + 1.5),
  ));
  const target = new THREE.Vector3(hall.width / 2 - (padL - padR) / 2 / zoom, 0, hall.depth / 2 - (padT - padB) / 2 / zoom);
  return { target, zoom };
}

const planPose = (target: THREE.Vector3, zoom: number, size: Size): Pose =>
  ({ target: target.clone(), r: size.height / zoom / (2 * halfTan(PLAN_FOV)), phi: TOP, theta: 0, fov: PLAN_FOV });

function orbitDefault(hall: Hall, size: Size): Pose {
  const tv = halfTan(ORBIT_FOV), th = tv * (size.width / Math.max(1, size.height));
  const phi = 0.98, theta = -0.42;
  const projW = hall.width * Math.abs(Math.cos(theta)) + hall.depth * Math.abs(Math.sin(theta));
  const projD = hall.width * Math.abs(Math.sin(theta)) + hall.depth * Math.abs(Math.cos(theta));
  const projH = projD * Math.cos(phi) + hall.height * Math.sin(phi);
  const r = Math.max((projW * 1.4) / (2 * th), (projH * 1.45) / (2 * tv), 6);
  return { target: new THREE.Vector3(hall.width / 2, 0, hall.depth / 2), r, phi, theta, fov: ORBIT_FOV };
}

function applyPose(cam: THREE.PerspectiveCamera, p: Pose) {
  sph.set(p.r, Math.max(TOP, p.phi), p.theta);
  cam.position.setFromSpherical(sph).add(p.target);
  cam.up.set(0, 1, 0);
  cam.fov = p.fov;
  cam.near = THREE.MathUtils.clamp(p.r * 0.04, 0.05, 10);
  cam.far = Math.max(600, p.r * 10);
  cam.updateProjectionMatrix();
  cam.lookAt(p.target);
}

function lerpPose(a: Pose, b: Pose, e: number, out: Pose) {
  out.target.lerpVectors(a.target, b.target, e);
  out.fov = a.fov + (b.fov - a.fov) * e;
  // Interpolate the framed size, not the distance, so a field-of-view change reads as one smooth move.
  const sa = a.r * halfTan(a.fov), sb = b.r * halfTan(b.fov);
  out.r = (sa * Math.pow(sb / sa, e)) / halfTan(out.fov);
  out.phi = a.phi + (b.phi - a.phi) * e;
  const d = Math.atan2(Math.sin(b.theta - a.theta), Math.cos(b.theta - a.theta));
  out.theta = a.theta + d * e;
}

function poseFromCamera(cam: THREE.PerspectiveCamera, target?: THREE.Vector3): Pose {
  let t = target?.clone();
  if (!t) {
    const dir = cam.getWorldDirection(new THREE.Vector3());
    const k = dir.y < -0.05 ? Math.min(30, -cam.position.y / dir.y) : 8;
    t = cam.position.clone().addScaledVector(dir, k);
    t.y = Math.max(0, t.y);
  }
  sph.setFromVector3(tmp.copy(cam.position).sub(t));
  return { target: t, r: Math.max(0.5, sph.radius), phi: sph.phi, theta: sph.theta, fov: cam.fov };
}

export default function CameraRig() {
  const view = useStore(s => s.view);
  const intro = useStore(s => s.intro);
  const dragging = useStore(s => s.gestureBase !== null);
  const hallW = useStore(s => s.project.hall.width);
  const hallD = useStore(s => s.project.hall.depth);
  const size = useThree(s => s.size);
  const setThree = useThree(s => s.set);
  const invalidate = useThree(s => s.invalidate);
  const scene = useThree(s => s.scene);

  const persp = useMemo(() => Object.assign(new THREE.PerspectiveCamera(ORBIT_FOV, 1, 0.1, 600), { manual: true }), []);
  const ortho = useMemo(() => Object.assign(new THREE.OrthographicCamera(-1, 1, 1, -1, 1, PLAN_HEIGHT * 2), { manual: true }), []);

  const [mode, setMode] = useState<ViewMode>(() => useStore.getState().view);
  const [animating, setAnimating] = useState(false);
  const modeRef = useRef<ViewMode>(mode);
  const ctrl = useRef<OrbitControlsImpl>(null);
  const goal = useRef(new THREE.Vector3());
  const orbitSaved = useRef<Pose | null>(null);
  const planSaved = useRef<{ target: THREE.Vector3; zoom: number } | null>(null);
  const anim = useRef<Anim | null>(null);
  const live = useRef<Pose>({ target: new THREE.Vector3(), r: 20, phi: 1, theta: 0, fov: ORBIT_FOV });
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const lastIntro = useRef(useStore.getState().intro);
  const inited = useRef(false);
  const firstHall = useRef(true);

  const placeOrtho = (target: THREE.Vector3, zoom: number) => {
    ortho.position.set(target.x, PLAN_HEIGHT, target.z + PLAN_HEIGHT * TOP);
    ortho.up.set(0, 1, 0);
    ortho.zoom = zoom;
    ortho.updateProjectionMatrix();
    ortho.lookAt(target.x, 0, target.z);
    goal.current.set(target.x, 0, target.z);
  };

  useLayoutEffect(() => {
    persp.aspect = size.width / Math.max(1, size.height);
    persp.updateProjectionMatrix();
    Object.assign(ortho, { left: -size.width / 2, right: size.width / 2, top: size.height / 2, bottom: -size.height / 2 });
    ortho.updateProjectionMatrix();
    invalidate();
  }, [size, persp, ortho, invalidate]);

  useLayoutEffect(() => {
    if (inited.current) return;
    inited.current = true;
    const hall = useStore.getState().project.hall;
    if (modeRef.current === 'plan') { const f = planFrame(hall, size); placeOrtho(f.target, f.zoom); }
    else { const p = orbitDefault(hall, size); applyPose(persp, p); goal.current.copy(p.target); }
  }, []);

  const active = mode === 'plan' && !animating ? ortho : persp;
  useLayoutEffect(() => {
    setThree({ camera: active });
    sceneRef.camera = active;
    invalidate();
  }, [active, setThree, invalidate]);

  // Freshly mounted controls pick up the target the rig wants.
  useEffect(() => {
    const c = ctrl.current;
    if (!c) return;
    c.target.copy(goal.current);
    c.update();
    invalidate();
  }, [mode, animating, invalidate]);

  const stopAnim = () => {
    if (anim.current?.intro) { lift.active = false; lift.t = 1; }
    anim.current = null;
  };

  const currentPose = (): Pose => {
    if (anim.current) return clonePose(live.current);
    if (modeRef.current === 'plan') {
      const t = ctrl.current ? ctrl.current.target.clone() : new THREE.Vector3(ortho.position.x, 0, ortho.position.z);
      return planPose(t, ortho.zoom, sizeRef.current);
    }
    if (modeRef.current === 'orbit') return poseFromCamera(persp, ctrl.current?.target);
    return poseFromCamera(persp);
  };

  const remember = () => {
    if (anim.current) return;
    if (modeRef.current === 'orbit') orbitSaved.current = poseFromCamera(persp, ctrl.current?.target);
    if (modeRef.current === 'plan') {
      const t = ctrl.current ? ctrl.current.target.clone() : new THREE.Vector3(ortho.position.x, 0, ortho.position.z);
      planSaved.current = { target: t, zoom: ortho.zoom };
    }
  };

  const finish = (m: ViewMode, to: Pose) => {
    if (m === 'plan') placeOrtho(to.target, sizeRef.current.height / (2 * to.r * halfTan(PLAN_FOV)));
    else { applyPose(persp, to); goal.current.copy(to.target); }
    setAnimating(false);
  };

  const start = (from: Pose, to: Pose, dur: number, intro: boolean, done: () => void) => {
    anim.current = { t0: performance.now(), dur, from, to, intro, done };
    live.current = clonePose(from);
    applyPose(persp, from);
    setAnimating(true);
    invalidate();
  };

  useEffect(() => {
    if (view === modeRef.current) return;
    const s = sizeRef.current, hall = useStore.getState().project.hall;
    remember();
    const from = currentPose();
    stopAnim();
    modeRef.current = view;
    setMode(view);
    if (view === 'walk') {
      applyPose(persp, { ...from, fov: ORBIT_FOV, r: Math.min(from.r, 30), phi: Math.max(from.phi, 0.6) });
      setAnimating(false);
      return;
    }
    let to: Pose;
    if (view === 'plan') {
      const f = planSaved.current ?? planFrame(hall, s);
      to = planPose(f.target, f.zoom, s);
    } else to = orbitSaved.current ?? orbitDefault(hall, s);
    start(from, to, TRANSITION_MS, false, () => finish(view, to));
  }, [view]);

  useEffect(() => {
    if (firstHall.current) { firstHall.current = false; return; }
    orbitSaved.current = null;
    planSaved.current = null;
    if (anim.current) return;
    const s = sizeRef.current, hall = useStore.getState().project.hall;
    if (modeRef.current === 'plan') { const f = planFrame(hall, s); placeOrtho(f.target, f.zoom); }
    else if (modeRef.current === 'orbit') { const p = orbitDefault(hall, s); applyPose(persp, p); goal.current.copy(p.target); }
    if (ctrl.current) { ctrl.current.target.copy(goal.current); ctrl.current.update(); }
    invalidate();
  }, [hallW, hallD]);

  // Signature moment: the flat plan lifts into the 3D hall.
  useEffect(() => {
    if (!intro || intro === lastIntro.current) return;
    lastIntro.current = intro;
    const s = sizeRef.current, hall = useStore.getState().project.hall;
    stopAnim();
    const f = planFrame(hall, s);
    const from = planPose(f.target, f.zoom, s);
    const to = orbitDefault(hall, s);
    orbitSaved.current = null;
    planSaved.current = null;
    lift.active = true;
    lift.t = 0;
    modeRef.current = 'orbit';
    setMode('orbit');
    start(from, to, INTRO_MS, true, () => {
      finish('orbit', to);
      const st = useStore.getState();
      if (st.view !== 'orbit') st.set({ view: 'orbit' });
    });
  }, [intro]);

  useFrame(() => {
    const a = anim.current;
    if (a) {
      const raw = clamp01((performance.now() - a.t0) / a.dur);
      let ct = raw;
      if (a.intro) { lift.t = raw; ct = clamp01((raw - 0.14) / 0.86); }
      lerpPose(a.from, a.to, easeInOut(ct), live.current);
      applyPose(persp, live.current);
      if (raw >= 1) {
        anim.current = null;
        if (a.intro) { lift.active = false; lift.t = 1; }
        a.done();
      }
      invalidate();
    } else if (modeRef.current === 'orbit' && ctrl.current) {
      const near = THREE.MathUtils.clamp(persp.position.distanceTo(ctrl.current.target) * 0.04, 0.05, 10);
      if (Math.abs(near - persp.near) / persp.near > 0.15) { persp.near = near; persp.updateProjectionMatrix(); }
    }
    const fog = scene.fog;
    if (fog instanceof THREE.Fog) {
      let d = 30;
      if (a) d = live.current.r;
      else if (modeRef.current === 'plan') d = 1e4;
      else if (modeRef.current === 'orbit' && ctrl.current) d = persp.position.distanceTo(ctrl.current.target);
      fog.near = d * 1.4 + 12;
      fog.far = d * 4.5 + 90;
    }
  });

  const keepNearHall = () => {
    const c = ctrl.current;
    if (!c) return;
    const h = useStore.getState().project.hall, m = 15;
    const x = THREE.MathUtils.clamp(c.target.x, -m, h.width + m), z = THREE.MathUtils.clamp(c.target.z, -m, h.depth + m);
    if (x === c.target.x && z === c.target.z) return;
    c.object.position.x += x - c.target.x;
    c.object.position.z += z - c.target.z;
    c.target.x = x;
    c.target.z = z;
  };

  return (
    <>
      {!animating && mode === 'orbit' && (
        <OrbitControls key="orbit" ref={ctrl} camera={persp} makeDefault enableDamping dampingFactor={0.12} enabled={!dragging}
          screenSpacePanning={false} maxPolarAngle={Math.PI / 2 - 0.08} minDistance={1.5} maxDistance={150} zoomToCursor onChange={keepNearHall} />
      )}
      {!animating && mode === 'plan' && (
        <OrbitControls key="plan" ref={ctrl} camera={ortho} makeDefault enableRotate={false} enableDamping dampingFactor={0.2} enabled={!dragging}
          screenSpacePanning minZoom={3} maxZoom={600} zoomToCursor mouseButtons={PLAN_MOUSE} touches={PLAN_TOUCH} onChange={keepNearHall} />
      )}
      {mode === 'walk' && <WalkMode />}
    </>
  );
}
