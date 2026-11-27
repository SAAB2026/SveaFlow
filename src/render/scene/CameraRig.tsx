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
import { itemsRoot } from './Items';

const PLAN_FOV = 12;      // perspective stand-in for the plan view during transitions
const ORBIT_FOV = 40;
const PLAN_HEIGHT = 120;
const TRANSITION_MS = 600;
const INTRO_MS = 1800;
const TOP = 1e-4;         // polar angle of the top view: straight down, north up
const FRAME_MS = 650;
const ORBIT_PHI = 0.96;   // ~35 degrees above the horizon
const ORBIT_THETA = -0.5;
const FILL = 0.8;         // share of the visible stage the hall fills
const PAN_KEYS = new Set(['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright']);

interface Pose { target: THREE.Vector3; r: number; phi: number; theta: number; fov: number }
interface Size { width: number; height: number }
interface Anim { t0: number; dur: number; from: Pose; to: Pose; intro: boolean; done: () => void }

const PLAN_MOUSE = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
const PLAN_TOUCH = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_PAN };
const sph = new THREE.Spherical();
const tmp = new THREE.Vector3();
const halfTan = (fov: number) => Math.tan(THREE.MathUtils.degToRad(fov) / 2);
const clonePose = (p: Pose): Pose => ({ ...p, target: p.target.clone() });
const ndc = new THREE.Vector2();
const caster = new THREE.Raycaster();
const fwd = new THREE.Vector3();
const side = new THREE.Vector3();

/** Width in px of the opaque sidebar covering the left of the stage (0 on narrow screens). */
function sidebarPx(el: HTMLElement | null, width: number) {
  if (width < 760) return 0;
  const v = el ? parseFloat(getComputedStyle(el).getPropertyValue('--sidebar-w')) : NaN;
  return Number.isFinite(v) && v >= 0 ? v : 280;
}

const isTyping = () => {
  const el = document.activeElement as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
};

function itemIdOf(o: THREE.Object3D | null): string | null {
  for (let x = o; x; x = x.parent) if (typeof x.userData?.itemId === 'string') return x.userData.itemId as string;
  return null;
}

/**
 * Plan framing in the visible stage. The projection is already shifted right of the sidebar (view offset),
 * so only the top controls and bottom dock need padding.
 */
function planFrame(hall: Hall, size: Size, side: number) {
  const padX = 40, padT = 76, padB = 88;
  const zoom = Math.max(2, Math.min(
    Math.max(200, size.width - side - padX * 2) / (hall.width + 1.5),
    Math.max(200, size.height - padT - padB) / (hall.depth + 1.5),
  ));
  const target = new THREE.Vector3(hall.width / 2, 0, hall.depth / 2 - (padT - padB) / 2 / zoom);
  return { target, zoom };
}

const planPose = (target: THREE.Vector3, zoom: number, size: Size): Pose =>
  ({ target: target.clone(), r: size.height / zoom / (2 * halfTan(PLAN_FOV)), phi: TOP, theta: 0, fov: PLAN_FOV });

/** Inviting three-quarter view that fills most of the visible stage (right of the sidebar). */
function orbitDefault(hall: Hall, size: Size, side: number): Pose {
  const tv = halfTan(ORBIT_FOV), th = tv * (Math.max(200, size.width - side) / Math.max(1, size.height));
  const phi = ORBIT_PHI, theta = ORBIT_THETA;
  const projW = hall.width * Math.abs(Math.cos(theta)) + hall.depth * Math.abs(Math.sin(theta));
  const projD = hall.width * Math.abs(Math.sin(theta)) + hall.depth * Math.abs(Math.cos(theta));
  const projH = projD * Math.cos(phi) + 1.5 * Math.sin(phi);
  const r = Math.max(projW / (2 * th * FILL), projH / (2 * tv * 0.72), 6);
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
  const started = useStore(s => s.started);
  const gl = useThree(s => s.gl);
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
  const sideRef = useRef(0);
  const keys = useRef(new Set<string>());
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

  // Shift the projection so the view centre sits in the middle of the stage area right of the sidebar.
  useLayoutEffect(() => {
    const w = Math.max(1, size.width), h = Math.max(1, size.height);
    const sidePx = sidebarPx(gl.domElement, w);
    sideRef.current = sidePx;
    persp.setViewOffset(w, h, -sidePx / 2, 0, w, h);
    Object.assign(ortho, { left: -w / 2, right: w / 2, top: h / 2, bottom: -h / 2 });
    ortho.setViewOffset(w, h, -sidePx / 2, 0, w, h);
    invalidate();
  }, [size, persp, ortho, gl, invalidate]);

  useLayoutEffect(() => {
    if (inited.current) return;
    inited.current = true;
    const hall = useStore.getState().project.hall;
    if (modeRef.current === 'plan') { const f = planFrame(hall, size, sideRef.current); placeOrtho(f.target, f.zoom); }
    else { const p = orbitDefault(hall, size, sideRef.current); applyPose(persp, p); goal.current.copy(p.target); }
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
      const f = planSaved.current ?? planFrame(hall, s, sideRef.current);
      to = planPose(f.target, f.zoom, s);
    } else to = orbitSaved.current ?? orbitDefault(hall, s, sideRef.current);
    start(from, to, TRANSITION_MS, false, () => finish(view, to));
  }, [view]);

  useEffect(() => {
    if (firstHall.current) { firstHall.current = false; return; }
    orbitSaved.current = null;
    planSaved.current = null;
    if (anim.current) return;
    const s = sizeRef.current, hall = useStore.getState().project.hall;
    if (modeRef.current === 'plan') { const f = planFrame(hall, s, sideRef.current); placeOrtho(f.target, f.zoom); }
    else if (modeRef.current === 'orbit') { const p = orbitDefault(hall, s, sideRef.current); applyPose(persp, p); goal.current.copy(p.target); }
    if (ctrl.current) { ctrl.current.target.copy(goal.current); ctrl.current.update(); }
    invalidate();
  }, [hallW, hallD]);

  /** Smoothly move the current view (plan or 3D) to a new pose. */
  const glide = (to: Pose) => {
    const m = modeRef.current;
    if (m === 'walk') return;
    remember();
    const from = currentPose();
    stopAnim();
    start(from, to, FRAME_MS, false, () => finish(m, to));
  };

  const frameHall = () => {
    const s = sizeRef.current, hall = useStore.getState().project.hall;
    orbitSaved.current = null;
    planSaved.current = null;
    if (modeRef.current === 'plan') { const f = planFrame(hall, s, sideRef.current); glide(planPose(f.target, f.zoom, s)); }
    else glide(orbitDefault(hall, s, sideRef.current));
  };

  const frameItem = (id: string) => {
    const it = useStore.getState().project.items.find(i => i.id === id);
    if (!it) return;
    const s = sizeRef.current, ext = Math.max(it.size.w, it.size.d, it.size.h * 0.8, 0.5);
    if (modeRef.current === 'plan') {
      const zoom = THREE.MathUtils.clamp(Math.min(s.width - sideRef.current, s.height) / (ext * 3.2 + 2.5), 3, 600);
      glide(planPose(new THREE.Vector3(it.position.x, 0, it.position.y), zoom, s));
    } else {
      const cur = currentPose();
      glide({
        target: new THREE.Vector3(it.position.x, it.elevation + it.size.h * 0.35, it.position.y),
        r: THREE.MathUtils.clamp(ext * 3 + 3, 4, 60),
        phi: THREE.MathUtils.clamp(cur.phi, 0.7, 1.1), theta: cur.theta, fov: ORBIT_FOV,
      });
    }
  };
  const frameHallRef = useRef(frameHall);
  frameHallRef.current = frameHall;
  const frameItemRef = useRef(frameItem);
  frameItemRef.current = frameItem;

  // Game-style keys: WASD / arrows pan, Home frames the hall. Arrows stay with nudging while something movable is selected.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || isTyping()) return;
      const s = useStore.getState();
      if (!s.started || s.modal !== 'none' || modeRef.current === 'walk') return;
      const k = e.key.toLowerCase();
      if (k === 'home') { e.preventDefault(); frameHallRef.current(); return; }
      if (!PAN_KEYS.has(k)) return;
      if (k.startsWith('arrow') && s.project.items.some(i => !i.locked && s.selection.includes(i.id))) return;
      if (k.startsWith('arrow')) e.preventDefault();
      keys.current.add(k);
      invalidate();
    };
    const up = (e: KeyboardEvent) => { keys.current.delete(e.key.toLowerCase()); };
    const clear = () => keys.current.clear();
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', clear);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', clear);
    };
  }, [invalidate]);

  // Double-click a piece of equipment to fly to it.
  useEffect(() => {
    const el = gl.domElement;
    const dbl = (e: MouseEvent) => {
      const s = useStore.getState();
      const root = itemsRoot.current;
      if (!root || modeRef.current === 'walk' || s.placing || s.tool !== 'select') return;
      const r = el.getBoundingClientRect();
      ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      caster.setFromCamera(ndc, sceneRef.camera ?? persp);
      for (const h of caster.intersectObject(root, true)) {
        const id = itemIdOf(h.object);
        if (id) { frameItemRef.current(id); return; }
      }
    };
    el.addEventListener('dblclick', dbl);
    return () => el.removeEventListener('dblclick', dbl);
  }, [gl, persp]);

  // Signature moment: the flat plan lifts into the 3D hall.
  useEffect(() => {
    if (!intro || intro === lastIntro.current) return;
    lastIntro.current = intro;
    const s = sizeRef.current, hall = useStore.getState().project.hall;
    stopAnim();
    const f = planFrame(hall, s, sideRef.current);
    const from = planPose(f.target, f.zoom, s);
    const to = orbitDefault(hall, s, sideRef.current);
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

  useFrame((_, delta) => {
    const a = anim.current;
    const c = ctrl.current;
    if (!a && c && keys.current.size && modeRef.current !== 'walk') {
      const k = keys.current;
      const f = (k.has('w') || k.has('arrowup') ? 1 : 0) - (k.has('s') || k.has('arrowdown') ? 1 : 0);
      const rt = (k.has('d') || k.has('arrowright') ? 1 : 0) - (k.has('a') || k.has('arrowleft') ? 1 : 0);
      if (f || rt) {
        let speed: number;
        if (modeRef.current === 'plan') {
          fwd.set(0, 0, -1);
          speed = (sizeRef.current.height / ortho.zoom) * 0.5;
        } else {
          fwd.subVectors(c.target, persp.position).setY(0);
          if (fwd.lengthSq() < 1e-8) fwd.set(0, 0, -1);
          fwd.normalize();
          speed = Math.max(2, persp.position.distanceTo(c.target)) * 0.5;
        }
        side.set(-fwd.z, 0, fwd.x);
        const step = fwd.multiplyScalar(f).addScaledVector(side, rt).normalize().multiplyScalar(speed * Math.min(delta, 0.05));
        c.target.add(step);
        c.object.position.add(step);
        keepNearHall();
        c.update();
      }
      invalidate();
    }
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
          screenSpacePanning={false} maxPolarAngle={Math.PI / 2 - 0.08} minDistance={1.5} maxDistance={150} zoomToCursor onChange={keepNearHall}
          autoRotate={!started} autoRotateSpeed={0.45} />
      )}
      {!animating && mode === 'plan' && (
        <OrbitControls key="plan" ref={ctrl} camera={ortho} makeDefault enableRotate={false} enableDamping dampingFactor={0.2} enabled={!dragging}
          screenSpacePanning minZoom={3} maxZoom={600} zoomToCursor mouseButtons={PLAN_MOUSE} touches={PLAN_TOUCH} onChange={keepNearHall} />
      )}
      {mode === 'walk' && <WalkMode />}
    </>
  );
}
