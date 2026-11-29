import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import type { Hall, Vec2, ViewMode, Zone } from '../../core/types';
import { walkLink } from '../WalkMode';
import { useStore } from '../../core/store';
import { footprint, rad } from '../../core/geometry';
import { buildingFootprint, fromSite, resolvedBuildings, toSite } from '../../core/site';
import { sceneRef } from '../sceneRef';
import WalkMode from '../WalkMode';
import { lift, clamp01, easeInOut } from './lift';
import { itemsRoot } from './Items';
import { setVeil, useWorld, type World } from './world';
import { cameraTouch, poseSource, siteShowcase, type CameraPose } from './pose';
import { setLook, useElevation, type Look } from './elevation';

const PLAN_FOV = 12;      // perspective stand-in for the plan view during transitions
const ORBIT_FOV = 40;
const SITE_FOV = 30;      // a longer lens for the compound, so it reads like an architectural model
const PLAN_HEIGHT = 120;
const TRANSITION_MS = 600;
const DIVE_MS = 900;      // site to building and back
const HOP_MS = 1250;      // building to building, through the site
const INTRO_MS = 1800;
const TOP = 1e-4;         // polar angle of the top view: straight down, north up
const FRAME_MS = 650;
const ORBIT_PHI = 0.96;   // ~35 degrees above the horizon
const ORBIT_THETA = -0.5;
const SITE_PHI = 0.9;     // ~38 degrees above the horizon
const SAFE_T = 64;        // px kept clear under the top controls
const SAFE_B = 80;        // px kept clear above the dock
const SAFE_R = 16;        // px gutter on the right
const PAD = 0.06;         // share of the safe area left as margin around the hall
const SITE_PAD = 0.03;
const WALL_CUT = 0.9;     // wall cutaway height drawn by Walls
const SWAP_OUT = 0.18;    // share of a dive spent inside the building before the site takes over
const SWAP_IN = 0.82;     // share of a dive after which the building takes over
const VEIL_FADE_MS = 240;
const PAN_KEYS = new Set(['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright']);
const SHOWCASE_MS = 1400; // fly-in after a project opens on the site
const DRIFT_MS = 14000;   // then a slow turn around the compound
const DRIFT = THREE.MathUtils.degToRad(20);
const BIG_SITE = 500;     // m; larger compounds are framed around their buildings and runway, not the empty field
const RUNWAY_RUN = 90;    // m of runway either side of its centre kept in frame
const UP = new THREE.Vector3(0, 1, 0);

type Focus = NonNullable<ReturnType<typeof useStore.getState>['focus']>;
interface Pose { target: THREE.Vector3; r: number; phi: number; theta: number; fov: number }
interface Size { width: number; height: number }
/** Where a building's local plan sits on the site. */
interface Xf { id: string; origin: Vec2; rotation: number }
/** A move between worlds. Its poses are in site coordinates; the building is drawn at either end. */
interface Cross { fromXf: Xf | null; toXf: Xf | null; veilStart: number }
interface Anim { t0: number; dur: number; from: Pose; to: Pose; intro: boolean; done: () => void; cross?: Cross }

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
const smooth = (x: number) => { const k = clamp01(x); return k * k * (3 - 2 * k); };
const siteLevel = (m: ViewMode) => m === 'site' || m === 'world';
const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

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

function activeXf(): Xf {
  const p = useStore.getState().project;
  const b = p.buildings?.find(x => x.id === p.activeBuildingId);
  return { id: p.activeBuildingId ?? '', origin: b ? { ...b.origin } : { x: 0, y: 0 }, rotation: b?.rotation ?? 0 };
}

/** A pose in a building's local coordinates, expressed on the site, and back. */
function toSitePose(p: Pose, xf: Xf): Pose {
  const v = toSite(xf, { x: p.target.x, y: p.target.z });
  return { ...p, target: new THREE.Vector3(v.x, p.target.y, v.y), theta: p.theta + rad(xf.rotation) };
}
function localPose(p: Pose, xf: Xf): Pose {
  const v = fromSite(xf, { x: p.target.x, y: p.target.z });
  return { ...p, target: new THREE.Vector3(v.x, p.target.y, v.y), theta: p.theta - rad(xf.rotation) };
}

interface Box { x0: number; z0: number; x1: number; z1: number }

/** Outer extent of the hall walls on the floor (plan x, y as world x, z). */
function hallBox(hall: Hall): Box {
  let x0 = 0, z0 = 0, x1 = hall.width, z1 = hall.depth;
  for (const w of hall.walls) {
    const t = w.thickness / 2;
    for (const p of [w.a, w.b]) {
      x0 = Math.min(x0, p.x - t); x1 = Math.max(x1, p.x + t);
      z0 = Math.min(z0, p.y - t); z1 = Math.max(z1, p.y + t);
    }
  }
  return { x0, z0, x1, z1 };
}

function polyBox(pts: Vec2[]): Box {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const p of pts) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.y); z1 = Math.max(z1, p.y); }
  return { x0, z0, x1, z1 };
}

/** Stage area left free by the sidebar, the top controls and the bottom dock, in canvas px. */
function safeRect(size: Size, side: number) {
  const l = side > 0 ? side : SAFE_R;
  return {
    l, t: SAFE_T,
    r: Math.max(l + 120, size.width - SAFE_R),
    b: Math.max(SAFE_T + 120, size.height - SAFE_B),
  };
}

/** Floating panels over the stage's bottom corners in plan view, in canvas px (gaps included). */
const MINI = { w: 200 + 24, h: 150 + 24 };                   // minimap, bottom-left of the stage
const pilotCard = (width: number) => (width >= 1400 ? { w: 220 + 24, h: 260 + 24 } : { w: 180 + 24, h: 230 + 24 }); // pilot, bottom-right

/**
 * The largest free rectangle for a box of this aspect: each bottom corner panel is cleared either by
 * narrowing that side or by lifting the bottom edge, whichever leaves the box bigger.
 */
function planRect(b: Box, size: Size, side: number) {
  const S = safeRect(size, side);
  const P = pilotCard(size.width);
  const bw = Math.max(1, b.x1 - b.x0), bh = Math.max(1, b.z1 - b.z0);
  let best = S, bestZoom = -1;
  for (const cutL of [false, true]) {
    for (const cutR of [false, true]) {
      const l = cutL ? Math.max(S.l, side + MINI.w) : S.l;
      const r = cutR ? Math.min(S.r, size.width - P.w) : S.r;
      let bot = S.b;
      if (!cutL) bot = Math.min(bot, size.height - MINI.h);
      if (!cutR) bot = Math.min(bot, size.height - P.h);
      if (r - l < 120 || bot - S.t < 120) continue;
      const z = Math.min((r - l) / bw, (bot - S.t) / bh);
      if (z > bestZoom) { bestZoom = z; best = { l, t: S.t, r, b: bot }; }
    }
  }
  return best;
}

/**
 * Plan framing: a box centred in the safe area with a little padding, clear of the corner panels.
 * The projection is shifted right of the sidebar (view offset), so the camera axis lands at x = (w + side) / 2.
 */
function planFit(b: Box, size: Size, side: number, pad: number) {
  const S = planRect(b, size, side);
  const zoom = THREE.MathUtils.clamp(Math.min(
    ((S.r - S.l) * (1 - 2 * pad)) / Math.max(1, b.x1 - b.x0),
    ((S.b - S.t) * (1 - 2 * pad)) / Math.max(1, b.z1 - b.z0),
  ), 2, 600);
  const dx = (S.l + S.r) / 2 - (size.width + side) / 2, dy = (S.t + S.b) / 2 - size.height / 2;
  const target = new THREE.Vector3((b.x0 + b.x1) / 2 - dx / zoom, 0, (b.z0 + b.z1) / 2 - dy / zoom);
  return { target, zoom };
}
const planFrame = (hall: Hall, size: Size, side: number) => planFit(hallBox(hall), size, side, PAD);

const planPose = (target: THREE.Vector3, zoom: number, size: Size): Pose =>
  ({ target: target.clone(), r: size.height / zoom / (2 * halfTan(PLAN_FOV)), phi: TOP, theta: 0, fov: PLAN_FOV });

type Elev = Exclude<Look, 'persp'>;

/**
 * Elevation framing: Front looks north from the south wall, Side looks west from the east wall, the hall's
 * width (or depth) by its height centred in the safe area.
 */
function elevFit(l: Elev, hall: Hall, size: Size, side: number) {
  const b = hallBox(hall), S = safeRect(size, side);
  let H = Math.max(hall.height, 1);
  for (const it of useStore.getState().project.items) H = Math.max(H, it.elevation + it.size.h);
  const across = l === 'side' ? b.z1 - b.z0 : b.x1 - b.x0;
  const zoom = THREE.MathUtils.clamp(Math.min(
    ((S.r - S.l) * (1 - 2 * PAD)) / Math.max(1, across),
    ((S.b - S.t) * (1 - 2 * PAD)) / H,
  ), 2, 600);
  const dx = (S.l + S.r) / 2 - (size.width + side) / 2, dy = (S.t + S.b) / 2 - size.height / 2;
  const cx = (b.x0 + b.x1) / 2, cz = (b.z0 + b.z1) / 2, cy = H / 2 + dy / zoom;
  const target = l === 'side' ? new THREE.Vector3(cx, cy, cz + dx / zoom) : new THREE.Vector3(cx - dx / zoom, cy, cz);
  return { target, zoom };
}

/** Perspective stand-in for an elevation during transitions (a long lens from far away, like the plan's). */
const elevPose = (l: Elev, target: THREE.Vector3, zoom: number, size: Size): Pose =>
  ({ target: target.clone(), r: size.height / zoom / (2 * halfTan(PLAN_FOV)), phi: Math.PI / 2 - 1e-3, theta: l === 'side' ? Math.PI / 2 : 0, fov: PLAN_FOV });

const fitCam = new THREE.PerspectiveCamera(ORBIT_FOV, 1, 0.1, 600);
const fitPt = new THREE.Vector3();

/**
 * A view from (phi, theta) that projects the given points exactly into the safe area, centred with padding.
 * A few fixed-point steps solve distance and target together.
 */
function fitPose(pts: THREE.Vector3[], phi: number, theta: number, fov: number, size: Size, side: number, pad: number, minR: number): Pose {
  const w = Math.max(1, size.width), h = Math.max(1, size.height);
  const S = safeRect(size, side);
  let bx0 = Infinity, bz0 = Infinity, bx1 = -Infinity, bz1 = -Infinity;
  for (const p of pts) { bx0 = Math.min(bx0, p.x); bx1 = Math.max(bx1, p.x); bz0 = Math.min(bz0, p.z); bz1 = Math.max(bz1, p.z); }
  const right = new THREE.Vector3(Math.cos(theta), 0, -Math.sin(theta));
  const ahead = new THREE.Vector3(-Math.sin(theta), 0, -Math.cos(theta));
  const sw = (S.r - S.l) * (1 - 2 * pad), sh = (S.b - S.t) * (1 - 2 * pad);
  const scx = (S.l + S.r) / 2, scy = (S.t + S.b) / 2;
  fitCam.setViewOffset(w, h, -side / 2, 0, w, h);
  const pose: Pose = {
    target: new THREE.Vector3((bx0 + bx1) / 2, 0, (bz0 + bz1) / 2),
    r: Math.max(minR, Math.max(bx1 - bx0, bz1 - bz0) * 1.4), phi, theta, fov,
  };
  for (let k = 0; k < 12; k++) {
    applyPose(fitCam, pose);
    fitCam.updateMatrixWorld();
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of pts) {
      fitPt.copy(p).project(fitCam);
      const px = ((fitPt.x + 1) / 2) * w, py = ((1 - fitPt.y) / 2) * h;
      x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
    }
    const wpp = (2 * pose.r * halfTan(fov)) / h;
    pose.target.addScaledVector(right, ((x0 + x1) / 2 - scx) * wpp);
    pose.target.addScaledVector(ahead, (-((y0 + y1) / 2 - scy) * wpp) / Math.max(0.2, Math.cos(phi)));
    pose.r = Math.max(minR, pose.r * Math.max((x1 - x0) / sw, (y1 - y0) / sh));
  }
  return pose;
}

/** Inviting three-quarter view of the hall: walls at cut height plus every tall item's top. */
function orbitDefault(hall: Hall, size: Size, side: number): Pose {
  const b = hallBox(hall);
  const pts: THREE.Vector3[] = [];
  for (const y of [0, WALL_CUT]) for (const x of [b.x0, b.x1]) for (const z of [b.z0, b.z1]) pts.push(new THREE.Vector3(x, y, z));
  for (const it of useStore.getState().project.items) {
    const { x, y } = it.position;
    if (x < b.x0 || x > b.x1 || y < b.z0 || y > b.z1) continue;
    const top = it.elevation + it.size.h;
    if (top <= WALL_CUT) continue;
    for (const c of footprint(it)) pts.push(new THREE.Vector3(c.x, top, c.y));
  }
  return fitPose(pts, ORBIT_PHI, ORBIT_THETA, ORBIT_FOV, size, side, PAD, 6);
}

/**
 * The whole compound as a model on a table: site extent on the ground plus every roof.
 * A very large site (an airfield) is mostly open ground, so it frames the buildings and the runway centre instead.
 */
function siteDefault(size: Size, side: number, theta = ORBIT_THETA, pad = SITE_PAD): Pose {
  const p = useStore.getState().project;
  const W = p.site?.width ?? p.hall.width, D = p.site?.depth ?? p.hall.depth;
  const roofs: THREE.Vector3[] = [];
  for (const b of resolvedBuildings(p)) for (const c of buildingFootprint(b)) roofs.push(new THREE.Vector3(c.x, b.doc.hall.height, c.y));
  let pts: THREE.Vector3[];
  if (Math.max(W, D) > BIG_SITE && roofs.length) {
    pts = [...roofs, ...roofs.map(v => v.clone().setY(0))];
    const inSite = (q: Vec2) => ({ x: THREE.MathUtils.clamp(q.x, 0, W), y: THREE.MathUtils.clamp(q.y, 0, D) });
    for (const e of p.site?.elements ?? []) {
      if (e.kind !== 'runway' || !e.path || e.path.length < 2) continue;
      const a = inSite(e.path[0]), b = inSite(e.path[e.path.length - 1]);
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      if (L < 1) continue;
      const ux = (b.x - a.x) / L, uy = (b.y - a.y) / L, h = Math.min(L / 2, RUNWAY_RUN);
      const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
      pts.push(new THREE.Vector3(cx - ux * h, 0, cy - uy * h), new THREE.Vector3(cx + ux * h, 0, cy + uy * h));
    }
  } else {
    pts = [new THREE.Vector3(0, 0, 0), new THREE.Vector3(W, 0, 0), new THREE.Vector3(0, 0, D), new THREE.Vector3(W, 0, D), ...roofs];
  }
  return fitPose(pts, SITE_PHI, theta, SITE_FOV, size, side, pad, 20);
}

/** One building on the site, framed with room around it. */
function buildingSitePose(id: string, theta: number, size: Size, side: number): Pose | null {
  const b = resolvedBuildings(useStore.getState().project).find(x => x.id === id);
  if (!b) return null;
  const pts: THREE.Vector3[] = [];
  for (const c of buildingFootprint(b)) for (const y of [0, b.doc.hall.height]) pts.push(new THREE.Vector3(c.x, y, c.y));
  return fitPose(pts, SITE_PHI, theta, SITE_FOV, size, side, 0.16, 10);
}

function zonePts(z: Zone) {
  const pts: THREE.Vector3[] = [];
  for (const p of z.polygon) for (const y of [0, 1.6]) pts.push(new THREE.Vector3(p.x, y, p.y));
  return pts;
}

/** Far plane floor while the site is drawn (scales with the compound); 0 inside a building. */
const lens = { siteFar: 0 };

function applyPose(cam: THREE.PerspectiveCamera, p: Pose) {
  sph.set(p.r, Math.max(TOP, p.phi), p.theta);
  cam.position.setFromSpherical(sph).add(p.target);
  cam.up.set(0, 1, 0);
  cam.fov = p.fov;
  cam.near = THREE.MathUtils.clamp(p.r * 0.04, 0.05, 10);
  cam.far = lens.siteFar > 0 ? lens.siteFar : Math.max(600, p.r * 10);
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

/** Veil opacity along a cross-world move: a soft pulse peaking exactly where the drawn world swaps. */
function veilAt(c: Cross, t: number) {
  let v = 0;
  if (c.fromXf) v = t < SWAP_OUT ? smooth(t / SWAP_OUT) : 1 - smooth((t - SWAP_OUT) / 0.24);
  else if (c.veilStart > 0) v = c.veilStart * (1 - smooth(t / 0.26));
  if (c.toXf) v = Math.max(v, t < SWAP_IN ? smooth((t - 0.6) / (SWAP_IN - 0.6)) : 1 - smooth((t - SWAP_IN) / (1 - SWAP_IN)));
  return v;
}

export default function CameraRig() {
  const view = useStore(s => s.view);
  const intro = useStore(s => s.intro);
  const focus = useStore(s => s.focus);
  const activeId = useStore(s => s.project.activeBuildingId);
  const dragging = useStore(s => s.gestureBase !== null);
  const started = useStore(s => s.started);
  const siteDiag = useStore(s => Math.hypot(s.project.site?.width ?? s.project.hall.width, s.project.site?.depth ?? s.project.hall.depth));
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
  const siteSaved = useRef<Pose | null>(null);
  const siteR = useRef(200);
  const anim = useRef<Anim | null>(null);
  const live = useRef<Pose>({ target: new THREE.Vector3(), r: 20, phi: 1, theta: 0, fov: ORBIT_FOV });
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const sideRef = useRef(0);
  const keys = useRef(new Set<string>());
  const lastIntro = useRef(useStore.getState().intro);
  const inited = useRef(false);
  const firstHall = useRef(true);
  const worldRef = useRef<World>(useWorld.getState().world);
  const siteDiagRef = useRef(siteDiag);
  siteDiagRef.current = siteDiag;
  if (worldRef.current === 'site') lens.siteFar = Math.max(600, 3 * siteDiag);
  const xfRef = useRef<Xf>(activeXf());
  const veilV = useRef(0);
  const lastFocus = useRef(useStore.getState().focus?.t ?? -1);
  const pendingFocus = useRef<Focus | null>(null);
  const lastActive = useRef(useStore.getState().project.activeBuildingId);
  // While a view still shows its automatic framing, resizing the window re-frames it.
  const auto = useRef<Record<ViewMode, boolean>>({ world: true, site: true, orbit: true, plan: true, walk: true });
  // Slow turn around the site after a project opens; any touch ends it.
  const drift = useRef<{ t0: number; done: number } | null>(null);
  const [showTick, setShowTick] = useState(0);
  // Front or side elevation shown on the orthographic camera (the 3D view's flat looks).
  const look = useElevation(s => s.look);
  const elevRef = useRef<Look>('persp');
  const [elevShown, setElevShown] = useState(false);

  const placeOrtho = (target: THREE.Vector3, zoom: number) => {
    ortho.near = 1;
    ortho.far = PLAN_HEIGHT * 2;
    ortho.position.set(target.x, PLAN_HEIGHT, target.z + PLAN_HEIGHT * TOP);
    ortho.up.set(0, 1, 0);
    ortho.zoom = zoom;
    ortho.updateProjectionMatrix();
    ortho.lookAt(target.x, 0, target.z);
    goal.current.set(target.x, 0, target.z);
  };

  /** Orthographic elevation; the near plane sits just inside the near wall, so the view is a section of the hall. */
  const placeElev = (l: Elev, target: THREE.Vector3, zoom: number) => {
    const hall = useStore.getState().project.hall, b = hallBox(hall);
    const half = l === 'side' ? (b.x1 - b.x0) / 2 : (b.z1 - b.z0) / 2;
    const wall = Math.max(0.2, ...hall.walls.map(w => w.thickness));
    const dist = Math.max(PLAN_HEIGHT, half + 40);
    ortho.position.set(target.x + (l === 'side' ? dist : 0), target.y, target.z + (l === 'side' ? 0 : dist));
    ortho.near = Math.max(0.1, dist - half + wall + 0.02);
    ortho.far = dist + half + 60;
    ortho.up.set(0, 1, 0);
    ortho.zoom = zoom;
    ortho.updateProjectionMatrix();
    ortho.lookAt(target);
    goal.current.copy(target);
  };
  const frameElev = (l: Elev) => {
    const f = elevFit(l, useStore.getState().project.hall, sizeRef.current, sideRef.current);
    placeElev(l, f.target, f.zoom);
  };

  const siteHome = () => {
    const p = siteDefault(sizeRef.current, sideRef.current);
    siteR.current = p.r;
    return p;
  };

  const setWorld = (w: World, xf?: Xf | null) => {
    worldRef.current = w;
    lens.siteFar = w === 'site' ? Math.max(600, 3 * siteDiagRef.current) : 0;
    if (xf) xfRef.current = xf;
    if (useWorld.getState().world !== w) useWorld.setState({ world: w });
  };

  const setModeNow = (m: ViewMode) => {
    modeRef.current = m;
    setMode(m);
  };

  // Shift the projection so the view centre sits in the middle of the stage area right of the sidebar.
  useLayoutEffect(() => {
    const w = Math.max(1, size.width), h = Math.max(1, size.height);
    const sidePx = sidebarPx(gl.domElement, w);
    sideRef.current = sidePx;
    persp.setViewOffset(w, h, -sidePx / 2, 0, w, h);
    Object.assign(ortho, { left: -w / 2, right: w / 2, top: h / 2, bottom: -h / 2 });
    ortho.setViewOffset(w, h, -sidePx / 2, 0, w, h);
    if (inited.current && !anim.current) {
      const m = modeRef.current, hall = useStore.getState().project.hall;
      if (m === 'plan' && auto.current.plan) { const f = planFrame(hall, size, sidePx); placeOrtho(f.target, f.zoom); }
      else if (m === 'orbit' && elevRef.current !== 'persp') frameElev(elevRef.current);
      else if (m === 'orbit' && auto.current.orbit) { const p = orbitDefault(hall, size, sidePx); applyPose(persp, p); goal.current.copy(p.target); }
      else if (siteLevel(m) && auto.current[m]) { const p = siteHome(); applyPose(persp, p); goal.current.copy(p.target); }
      if (ctrl.current && m !== 'walk') { ctrl.current.target.copy(goal.current); ctrl.current.update(); }
    }
    invalidate();
  }, [size, persp, ortho, gl, invalidate]);

  useLayoutEffect(() => {
    if (inited.current) return;
    inited.current = true;
    // The stage may open straight into a building (a project brought back after a reload, a share link).
    setWorld(siteLevel(modeRef.current) ? 'site' : 'building', activeXf());
    const hall = useStore.getState().project.hall;
    if (modeRef.current === 'plan') { const f = planFrame(hall, size, sideRef.current); placeOrtho(f.target, f.zoom); }
    else if (siteLevel(modeRef.current)) { const p = siteHome(); applyPose(persp, p); goal.current.copy(p.target); }
    else { const p = orbitDefault(hall, size, sideRef.current); applyPose(persp, p); goal.current.copy(p.target); }
  }, []);

  const active = (mode === 'plan' || (mode === 'orbit' && elevShown)) && !animating ? ortho : persp;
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
  }, [mode, animating, elevShown, invalidate]);

  const clearAnim = () => {
    if (anim.current?.intro) { lift.active = false; lift.t = 1; }
    anim.current = null;
    drift.current = null;
  };
  /** Stop any move; whatever comes next is a perspective view, so an elevation ends here. */
  const stopAnim = () => {
    clearAnim();
    if (elevRef.current !== 'persp') { elevRef.current = 'persp'; setElevShown(false); }
    setLook('persp');
  };

  /** Camera pose in the coordinates of the world currently drawn (site coordinates during a cross move). */
  const currentPose = (): Pose => {
    if (anim.current) return clonePose(live.current);
    const m = modeRef.current;
    if (m === 'orbit' && elevRef.current !== 'persp') return elevPose(elevRef.current, (ctrl.current?.target ?? goal.current).clone(), ortho.zoom, sizeRef.current);
    if (m === 'plan') {
      const t = ctrl.current ? ctrl.current.target.clone() : new THREE.Vector3(ortho.position.x, 0, ortho.position.z);
      return planPose(t, ortho.zoom, sizeRef.current);
    }
    if (m === 'orbit' || siteLevel(m)) return poseFromCamera(persp, ctrl.current?.target ?? goal.current);
    return poseFromCamera(persp);
  };

  /** Current camera pose expressed in world w. */
  const poseIn = (w: World): Pose => {
    const cross = !!anim.current?.cross;
    const p = currentPose();
    const pw: World = cross ? 'site' : worldRef.current;
    if (pw === w) return p;
    return w === 'site' ? toSitePose(p, xfRef.current) : localPose(p, xfRef.current);
  };

  const remember = () => {
    if (anim.current) return;
    const m = modeRef.current;
    if (m === 'orbit' && elevRef.current === 'persp') orbitSaved.current = auto.current.orbit ? null : poseFromCamera(persp, ctrl.current?.target);
    if (m === 'site') siteSaved.current = auto.current.site ? null : poseFromCamera(persp, ctrl.current?.target);
    if (m === 'plan') {
      const t = ctrl.current ? ctrl.current.target.clone() : new THREE.Vector3(ortho.position.x, 0, ortho.position.z);
      planSaved.current = auto.current.plan ? null : { target: t, zoom: ortho.zoom };
    }
  };

  const finish = (m: ViewMode, to: Pose) => {
    // A move always settles in the world its mode draws, on the live building, even if a request raced a swap.
    if (siteLevel(m)) { if (worldRef.current !== 'site') setWorld('site'); }
    else if (worldRef.current !== 'building' || xfRef.current.id !== useStore.getState().project.activeBuildingId) setWorld('building', activeXf());
    if (m === 'plan') placeOrtho(to.target, sizeRef.current.height / (2 * to.r * halfTan(PLAN_FOV)));
    else { applyPose(persp, to); goal.current.copy(to.target); }
    setAnimating(false);
  };

  const start = (from: Pose, to: Pose, dur: number, intro: boolean, done: () => void) => {
    drift.current = null;
    anim.current = { t0: performance.now(), dur, from, to, intro, done };
    live.current = clonePose(from);
    applyPose(persp, from);
    setAnimating(true);
    invalidate();
  };

  const applyFocusRef = useRef<(f: Focus) => void>(() => {});
  const flushFocus = () => {
    const f = pendingFocus.current;
    pendingFocus.current = null;
    if (f && f.t !== lastFocus.current) applyFocusRef.current(f);
  };

  /**
   * Fly to `to` and settle in mode m. `to` is in site coordinates for the site, otherwise in the active
   * building's local coordinates. Moves between worlds fly through the site: the building sits at its
   * site origin, so the camera path is continuous and only the drawn world swaps, under a soft veil.
   */
  const go = (m: ViewMode, to: Pose, tw: World, dur: number) => {
    const txf = tw === 'building' ? activeXf() : null;
    const fw = worldRef.current;
    const ms = reducedMotion() ? 1 : dur;
    const done = () => { finish(m, to); flushFocus(); };
    if (fw === tw && (tw === 'site' || xfRef.current.id === txf!.id)) {
      const from = poseIn(fw);
      stopAnim();
      setModeNow(m);
      start(from, to, ms, false, done);
      return;
    }
    const from = poseIn('site');
    // The building's own content stays drawn for the first moments only if it is still the live one.
    const fromXf = fw === 'building' && xfRef.current.id === useStore.getState().project.activeBuildingId ? xfRef.current : null;
    stopAnim();
    setModeNow(m);
    anim.current = {
      t0: performance.now(), dur: ms, from, to: txf ? toSitePose(to, txf) : clonePose(to), intro: false, done,
      cross: { fromXf, toXf: txf, veilStart: fw === 'building' && !fromXf ? 1 : veilV.current },
    };
    live.current = clonePose(from);
    setAnimating(true);
    invalidate();
  };

  const takeFocus = (): Focus | null => {
    const f = useStore.getState().focus;
    if (!f || f.t === lastFocus.current) return null;
    lastFocus.current = f.t;
    return f;
  };

  const itemPose = (id: string, m: ViewMode, cur: Pose | null): Pose | null => {
    const it = useStore.getState().project.items.find(i => i.id === id);
    if (!it) return null;
    const s = sizeRef.current, ext = Math.max(it.size.w, it.size.d, it.size.h * 0.8, 0.5);
    if (m === 'plan') {
      const zoom = THREE.MathUtils.clamp(Math.min(s.width - sideRef.current, s.height) / (ext * 3.2 + 2.5), 3, 600);
      return planPose(new THREE.Vector3(it.position.x, 0, it.position.y), zoom, s);
    }
    return {
      target: new THREE.Vector3(it.position.x, it.elevation + it.size.h * 0.35, it.position.y),
      r: THREE.MathUtils.clamp(ext * 3 + 3, 4, 60),
      phi: cur ? THREE.MathUtils.clamp(cur.phi, 0.7, 1.1) : ORBIT_PHI, theta: cur ? cur.theta : ORBIT_THETA, fov: ORBIT_FOV,
    };
  };

  /** A saved view (see getCameraPose) as a pose for mode m, in that level's coordinates. */
  const explicitPose = (fp: CameraPose, m: ViewMode): Pose => {
    const t = new THREE.Vector3(...fp.target);
    sph.setFromVector3(tmp.set(...fp.position).sub(t));
    const r = Math.max(0.5, sph.radius), s = sizeRef.current;
    if (m === 'plan') return planPose(t.setY(0), THREE.MathUtils.clamp(s.height / (2 * r * halfTan(PLAN_FOV)), 3, 600), s);
    return { target: t, r, phi: sph.phi, theta: sph.theta, fov: siteLevel(m) ? SITE_FOV : ORBIT_FOV };
  };

  /** Destination inside the active building for a focus request (null when it does not apply there). */
  const localPoseFor = (f: Focus, m: ViewMode, cur: Pose | null): Pose | null => {
    const p = useStore.getState().project, s = sizeRef.current, sd = sideRef.current;
    if (f.kind === 'pose') return f.pose ? explicitPose(f.pose, m) : null;
    if (f.kind === 'hall' || f.kind === 'building') {
      if (f.kind === 'building' && f.id && f.id !== p.activeBuildingId) return null;
      if (m === 'plan') { const pf = planFrame(p.hall, s, sd); return planPose(pf.target, pf.zoom, s); }
      return orbitDefault(p.hall, s, sd);
    }
    if (f.kind === 'zone') {
      const z = p.zones.find(x => x.id === f.id);
      if (!z || z.polygon.length < 3) return null;
      if (m === 'plan') { const pf = planFit(polyBox(z.polygon), s, sd, 0.14); return planPose(pf.target, pf.zoom, s); }
      const phi = cur ? THREE.MathUtils.clamp(cur.phi, 0.75, 1.05) : ORBIT_PHI;
      return fitPose(zonePts(z), phi, cur ? cur.theta : ORBIT_THETA, ORBIT_FOV, s, sd, 0.1, 4);
    }
    return f.id ? itemPose(f.id, m, cur) : null;
  };

  /** Destination on the site for a focus request. */
  const sitePoseFor = (f: Focus, theta = ORBIT_THETA): Pose | null => {
    if (f.kind === 'pose') return f.pose ? explicitPose(f.pose, 'site') : null;
    const id = f.kind === 'building' ? f.id : f.kind === 'hall' ? useStore.getState().project.activeBuildingId : undefined;
    return id ? buildingSitePose(id, theta, sizeRef.current, sideRef.current) : null;
  };

  useLayoutEffect(() => {
    if (view === modeRef.current) return;
    remember();
    const s = sizeRef.current, hall = useStore.getState().project.hall;
    const f = takeFocus(); // a focus sent together with the view change becomes the destination
    if (siteLevel(view)) {
      // The world level is drawn over the site by its own overlay; the camera simply rests on the compound.
      const near = worldRef.current === 'site' && !anim.current?.cross;
      go(view, (f && sitePoseFor(f)) || siteSaved.current || siteHome(), 'site', near ? FRAME_MS : DIVE_MS);
      return;
    }
    const inHall = worldRef.current === 'building' && !anim.current?.cross && xfRef.current.id === useStore.getState().project.activeBuildingId;
    if (view === 'walk') {
      if (inHall) {
        const from = currentPose();
        stopAnim();
        setModeNow('walk');
        applyPose(persp, { ...from, fov: ORBIT_FOV, r: Math.min(from.r, 30), phi: Math.max(from.phi, 0.6) });
        setAnimating(false);
        return;
      }
      go('walk', orbitSaved.current ?? orbitDefault(hall, s, sideRef.current), 'building', DIVE_MS);
      return;
    }
    let to: Pose;
    if (view === 'plan') {
      const pf = planSaved.current ?? planFrame(hall, s, sideRef.current);
      to = planPose(pf.target, pf.zoom, s);
    } else to = orbitSaved.current ?? orbitDefault(hall, s, sideRef.current);
    if (f) to = localPoseFor(f, view, null) ?? to;
    go(view, to, 'building', inHall ? TRANSITION_MS : DIVE_MS);
  }, [view]);

  // Another building became active: fly out of the current one, across the site, into the next.
  useLayoutEffect(() => {
    const prev = lastActive.current;
    lastActive.current = activeId;
    if (prev === activeId) return;
    orbitSaved.current = null;
    planSaved.current = null;
    auto.current = { ...auto.current, orbit: true, plan: true, walk: true };
    const a = anim.current;
    if (a?.cross?.toXf?.id === activeId) return; // already heading there
    if (a?.cross?.fromXf && a.cross.fromXf.id !== activeId) { a.cross.fromXf = null; a.cross.veilStart = Math.max(veilV.current, 0.6); }
    const m = modeRef.current;
    if (siteLevel(m)) return;
    // Walking through a doorway into another building: swap worlds in place, no camera hop.
    if (m === 'walk' && walkLink.crossing === activeId) { setWorld('building', activeXf()); invalidate(); return; }
    const s = sizeRef.current, hall = useStore.getState().project.hall;
    const f = takeFocus();
    let to: Pose;
    if (m === 'plan') { const pf = planFrame(hall, s, sideRef.current); to = planPose(pf.target, pf.zoom, s); }
    else to = orbitDefault(hall, s, sideRef.current);
    if (f && m !== 'walk') to = localPoseFor(f, m, null) ?? to;
    go(m, to, 'building', HOP_MS);
  }, [activeId]);

  useEffect(() => {
    if (firstHall.current) { firstHall.current = false; return; }
    // While a wall is being dragged the camera holds still; it refits once on release via the committed size.
    if (useStore.getState().gestureBase) return;
    orbitSaved.current = null;
    planSaved.current = null;
    auto.current = { ...auto.current, orbit: true, plan: true, walk: true };
    if (anim.current) return;
    const s = sizeRef.current, hall = useStore.getState().project.hall;
    if (modeRef.current === 'plan') { const f = planFrame(hall, s, sideRef.current); placeOrtho(f.target, f.zoom); }
    else if (modeRef.current === 'orbit' && elevRef.current !== 'persp') frameElev(elevRef.current);
    else if (modeRef.current === 'orbit') { const p = orbitDefault(hall, s, sideRef.current); applyPose(persp, p); goal.current.copy(p.target); }
    else return;
    if (ctrl.current) { ctrl.current.target.copy(goal.current); ctrl.current.update(); }
    invalidate();
  }, [hallW, hallD]);

  // A project opened (preset, new site, sample, file): forget the old views; on the site, present the new compound.
  useEffect(() => {
    const unsub = useStore.subscribe((s, prev) => {
      if (s.project === prev.project) return;
      const loaded = s.project.id !== prev.project.id
        || (!s.past.length && !s.future.length && !s.gestureBase && (prev.past.length > 0 || prev.future.length > 0));
      if (!loaded) return;
      siteSaved.current = orbitSaved.current = null;
      planSaved.current = null;
      auto.current = { world: true, site: true, orbit: true, plan: true, walk: true };
      setShowTick(n => n + 1);
    });
    siteShowcase.request = () => setShowTick(n => n + 1);
    return () => { unsub(); siteShowcase.request = () => {}; };
  }, []);

  const beginDrift = () => {
    if (reducedMotion() || modeRef.current !== 'site') return;
    drift.current = { t0: performance.now(), done: 0 };
    invalidate();
  };

  // Fly in to frame the compound, then turn slowly through ~20 degrees until the user takes over.
  useLayoutEffect(() => {
    if (!showTick || modeRef.current !== 'site' || !useStore.getState().started) return;
    siteSaved.current = null;
    auto.current.site = true;
    const to = siteDefault(sizeRef.current, sideRef.current, ORBIT_THETA - DRIFT / 2, SITE_PAD * 2);
    siteR.current = Math.max(siteR.current, to.r);
    const arrive = () => { finish('site', to); flushFocus(); beginDrift(); };
    const a = anim.current;
    if (a) {
      if (a.intro || a.cross?.toXf) return;
      // Already flying to the site (a view change in the same step): retarget that move.
      a.to = to;
      a.dur = Math.max(a.dur, reducedMotion() ? 1 : SHOWCASE_MS);
      a.done = arrive;
      return;
    }
    const from = currentPose();
    stopAnim();
    start(from, to, reducedMotion() ? 1 : SHOWCASE_MS, false, arrive);
  }, [showTick]);

  // Any touch ends the slow turn at once.
  useEffect(() => {
    const halt = () => { drift.current = null; };
    const kinds = ['pointerdown', 'wheel', 'keydown', 'touchstart'] as const;
    for (const k of kinds) window.addEventListener(k, halt, { capture: true, passive: true });
    return () => { for (const k of kinds) window.removeEventListener(k, halt, { capture: true }); };
  }, []);

  // Front / Side / Perspective from the view switch: fly through a long-lens stand-in, then hand over to the flat camera.
  useLayoutEffect(() => {
    const cur = elevRef.current;
    if (look === cur) return;
    if (look !== 'persp' && (modeRef.current !== 'orbit' || anim.current?.cross || worldRef.current !== 'building')) { setLook(cur); return; }
    const s = sizeRef.current, hall = useStore.getState().project.hall;
    const from = currentPose();
    if (cur === 'persp') remember();
    elevRef.current = 'persp';
    setElevShown(false);
    clearAnim();
    const ms = reducedMotion() ? 1 : TRANSITION_MS;
    if (look === 'persp') {
      const to = orbitSaved.current ?? orbitDefault(hall, s, sideRef.current);
      start(from, to, ms, false, () => finish('orbit', to));
      return;
    }
    const l = look, f = elevFit(l, hall, s, sideRef.current);
    start(from, elevPose(l, f.target, f.zoom, s), ms, false, () => {
      elevRef.current = l;
      placeElev(l, f.target, f.zoom);
      setElevShown(true);
      setAnimating(false);
    });
  }, [look]);

  /** Orbit input on an elevation hands the view back to the perspective camera, right where it is. */
  const elevInput = () => {
    const c = ctrl.current, l = elevRef.current;
    if (!c || l === 'persp') return;
    const az = c.getAzimuthalAngle(), pol = c.getPolarAngle(), th = l === 'side' ? Math.PI / 2 : 0;
    if (Math.abs(pol - Math.PI / 2) < 0.02 && Math.abs(Math.atan2(Math.sin(az - th), Math.cos(az - th))) < 0.02) return;
    const pose: Pose = {
      target: c.target.clone(), r: sizeRef.current.height / ortho.zoom / (2 * halfTan(ORBIT_FOV)),
      phi: THREE.MathUtils.clamp(pol, 0.2, Math.PI / 2 - 0.08), theta: az, fov: ORBIT_FOV,
    };
    elevRef.current = 'persp';
    setElevShown(false);
    setLook('persp');
    auto.current.orbit = false;
    applyPose(persp, pose);
    goal.current.copy(pose.target);
    invalidate();
  };

  /** Smoothly move the current view (site, plan or 3D) to a new pose in its own world. */
  const glide = (to: Pose) => {
    const m = modeRef.current;
    if (m === 'walk' || anim.current?.cross) return;
    remember();
    const from = currentPose();
    stopAnim();
    start(from, to, FRAME_MS, false, () => finish(m, to));
  };

  const frameHall = () => {
    const s = sizeRef.current, hall = useStore.getState().project.hall;
    if (siteLevel(modeRef.current)) {
      siteSaved.current = null;
      auto.current.site = auto.current.world = true;
      glide(siteHome());
      return;
    }
    orbitSaved.current = null;
    planSaved.current = null;
    auto.current = { ...auto.current, orbit: true, plan: true, walk: true };
    if (modeRef.current === 'plan') { const f = planFrame(hall, s, sideRef.current); glide(planPose(f.target, f.zoom, s)); }
    else glide(orbitDefault(hall, s, sideRef.current));
  };

  const frameItem = (id: string) => {
    const m = modeRef.current;
    if (siteLevel(m) || m === 'walk') return;
    const p = itemPose(id, m, currentPose());
    if (!p) return;
    auto.current[m] = false;
    glide(p);
  };

  const applyFocus = (f: Focus) => {
    const m = modeRef.current;
    const st = useStore.getState();
    if (siteLevel(m) && (f.kind === 'zone' || f.kind === 'item')) {
      // A room or a machine: go inside; the view change picks this request up as its destination.
      st.set({ view: 'orbit' });
      return;
    }
    lastFocus.current = f.t;
    if (m === 'walk') return;
    if (siteLevel(m)) {
      const p = sitePoseFor(f, currentPose().theta);
      if (p) { auto.current[m] = false; glide(p); }
      return;
    }
    if (f.kind === 'building' && f.id && f.id !== st.project.activeBuildingId) return; // the switch itself flies there
    if (f.kind === 'hall' || f.kind === 'building') { frameHall(); return; }
    const p = localPoseFor(f, m, currentPose());
    if (p) { auto.current[m] = false; glide(p); }
  };
  applyFocusRef.current = applyFocus;

  // Saved views read the settled destination while a move is still running.
  poseSource.read = (): CameraPose => {
    const a = anim.current;
    const p = a ? (a.cross?.toXf ? localPose(a.to, a.cross.toXf) : clonePose(a.to)) : currentPose();
    const pos = new THREE.Vector3().setFromSpherical(new THREE.Spherical(p.r, Math.max(TOP, p.phi), p.theta)).add(p.target);
    return { position: [pos.x, pos.y, pos.z], target: [p.target.x, p.target.y, p.target.z] };
  };
  useEffect(() => () => { poseSource.read = null; }, []);
  const frameHallRef = useRef(frameHall);
  frameHallRef.current = frameHall;
  const frameItemRef = useRef(frameItem);
  frameItemRef.current = frameItem;

  useLayoutEffect(() => {
    if (!focus || focus.t === lastFocus.current) return;
    if (anim.current?.cross) { pendingFocus.current = focus; return; }
    applyFocusRef.current(focus);
  }, [focus]);

  // Game-style keys: WASD / arrows pan, Home frames the hall (or the site). Arrows stay with nudging while something movable is selected.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || isTyping()) return;
      const s = useStore.getState();
      if (!s.started || s.modal !== 'none' || modeRef.current === 'walk' || modeRef.current === 'world' || anim.current?.cross) return;
      const k = e.key.toLowerCase();
      if (k === 'home') { e.preventDefault(); frameHallRef.current(); return; }
      if (!PAN_KEYS.has(k) || elevRef.current !== 'persp') return;
      if (k.startsWith('arrow') && modeRef.current !== 'site' && s.project.items.some(i => !i.locked && s.selection.includes(i.id))) return;
      if (k.startsWith('arrow')) e.preventDefault();
      auto.current[modeRef.current] = false;
      cameraTouch.at = performance.now();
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
      if (!root || worldRef.current !== 'building' || anim.current?.cross) return;
      if (modeRef.current === 'walk' || siteLevel(modeRef.current) || s.placing || s.tool !== 'select') return;
      const r = el.getBoundingClientRect();
      ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      caster.setFromCamera(ndc, sceneRef.camera ?? persp);
      for (const h of caster.intersectObject(root, true)) {
        const id = itemIdOf(h.object);
        if (id) { cameraTouch.at = performance.now(); frameItemRef.current(id); return; }
      }
    };
    el.addEventListener('dblclick', dbl);
    return () => el.removeEventListener('dblclick', dbl);
  }, [gl, persp]);

  // Signature moment: the flat plan lifts into the 3D hall.
  useEffect(() => {
    if (!intro || intro === lastIntro.current) return;
    lastIntro.current = intro;
    // The lift is a building-level moment: never pull the user out of the site or world view.
    const v = useStore.getState().view;
    if (v === 'site' || v === 'world') return;
    const s = sizeRef.current, hall = useStore.getState().project.hall;
    stopAnim();
    setWorld('building', activeXf());
    veilV.current = 0;
    const f = planFrame(hall, s, sideRef.current);
    const from = planPose(f.target, f.zoom, s);
    const to = orbitDefault(hall, s, sideRef.current);
    orbitSaved.current = null;
    planSaved.current = null;
    auto.current = { ...auto.current, orbit: true, plan: true, walk: true };
    lift.active = true;
    lift.t = 0;
    setModeNow('orbit');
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
        keepNear();
        c.update();
      }
      invalidate();
    }
    if (a) {
      const raw = clamp01((performance.now() - a.t0) / a.dur);
      let ct = raw;
      if (a.intro) { lift.t = raw; ct = clamp01((raw - 0.14) / 0.86); }
      lerpPose(a.from, a.to, easeInOut(ct), live.current);
      const cr = a.cross;
      if (cr) {
        let xf: Xf | null = null;
        if (cr.fromXf && raw < SWAP_OUT) xf = cr.fromXf;
        else if (cr.toXf && raw >= SWAP_IN) xf = cr.toXf;
        setWorld(xf ? 'building' : 'site', xf);
        applyPose(persp, xf ? localPose(live.current, xf) : live.current);
        veilV.current = veilAt(cr, raw);
      } else applyPose(persp, live.current);
      if (raw >= 1) {
        anim.current = null;
        if (a.intro) { lift.active = false; lift.t = 1; }
        a.done();
      }
      invalidate();
    } else if ((modeRef.current === 'orbit' || siteLevel(modeRef.current)) && ctrl.current && elevRef.current === 'persp') {
      const near = THREE.MathUtils.clamp(persp.position.distanceTo(ctrl.current.target) * 0.04, 0.05, 10);
      if (Math.abs(near - persp.near) / persp.near > 0.15) { persp.near = near; persp.updateProjectionMatrix(); }
    }
    const dr = drift.current;
    if (dr && !anim.current) {
      const oc = ctrl.current;
      if (modeRef.current !== 'site') drift.current = null;
      else if (oc && !keys.current.size) {
        const k = clamp01((performance.now() - dr.t0) / DRIFT_MS);
        const want = DRIFT * smooth(k);
        tmp.copy(oc.object.position).sub(oc.target).applyAxisAngle(UP, want - dr.done);
        oc.object.position.copy(oc.target).add(tmp);
        dr.done = want;
        oc.update();
        if (k >= 1) drift.current = null;
      }
      invalidate();
    }
    if (!anim.current?.cross && veilV.current > 0) {
      veilV.current = Math.max(0, veilV.current - (Math.min(delta, 0.05) * 1000) / VEIL_FADE_MS);
      invalidate();
    }
    setVeil(veilV.current);
    const fog = scene.fog;
    if (fog instanceof THREE.Fog) {
      let d: number;
      if (anim.current) d = live.current.r;
      else if (ctrl.current && modeRef.current !== 'plan' && elevRef.current === 'persp') d = persp.position.distanceTo(ctrl.current.target);
      else d = siteLevel(modeRef.current) ? siteR.current : 1e4;
      if (worldRef.current === 'site') { fog.near = d * 1.25 + 40; fog.far = d * 3.6 + 320; }
      else { fog.near = d * 1.4 + 12; fog.far = d * 4.5 + 90; }
    }
  });

  const userMoved = () => {
    auto.current[modeRef.current] = false;
    drift.current = null;
    cameraTouch.at = performance.now();
  };

  const keepNear = () => {
    const c = ctrl.current;
    if (!c) return;
    let x0: number, z0: number, x1: number, z1: number;
    const p = useStore.getState().project;
    if (siteLevel(modeRef.current)) {
      const W = p.site?.width ?? p.hall.width, D = p.site?.depth ?? p.hall.depth, m = Math.max(W, D) * 0.25;
      x0 = -m; z0 = -m; x1 = W + m; z1 = D + m;
    } else {
      const m = 15;
      x0 = -m; z0 = -m; x1 = p.hall.width + m; z1 = p.hall.depth + m;
    }
    const x = THREE.MathUtils.clamp(c.target.x, x0, x1), z = THREE.MathUtils.clamp(c.target.z, z0, z1);
    if (x === c.target.x && z === c.target.z) return;
    c.object.position.x += x - c.target.x;
    c.object.position.z += z - c.target.z;
    c.target.x = x;
    c.target.z = z;
  };

  // Large compounds (an airfield runs to about 1 km) still fit: zoom-out and far plane scale with the site diagonal.
  const siteMax = Math.max(150, 1.6 * siteDiag, siteR.current * 1.1);

  return (
    <>
      {!animating && siteLevel(mode) && (
        <OrbitControls key="site" ref={ctrl} camera={persp} makeDefault enableDamping dampingFactor={0.1} enabled={!dragging}
          screenSpacePanning={false} minPolarAngle={0.12} maxPolarAngle={1.25} minDistance={10} maxDistance={siteMax} zoomToCursor
          onChange={keepNear} onStart={userMoved} />
      )}
      {!animating && mode === 'orbit' && elevShown && (
        <OrbitControls key="elev" ref={ctrl} camera={ortho} makeDefault enableDamping dampingFactor={0.2} enabled={!dragging}
          screenSpacePanning minZoom={2} maxZoom={600} zoomToCursor onChange={elevInput} onStart={userMoved} />
      )}
      {!animating && mode === 'orbit' && !elevShown && (
        <OrbitControls key="orbit" ref={ctrl} camera={persp} makeDefault enableDamping dampingFactor={0.12} enabled={!dragging}
          screenSpacePanning={false} maxPolarAngle={Math.PI / 2 - 0.08} minDistance={1.5} maxDistance={150} zoomToCursor onChange={keepNear} onStart={userMoved}
          autoRotate={!started} autoRotateSpeed={0.45} />
      )}
      {!animating && mode === 'plan' && (
        <OrbitControls key="plan" ref={ctrl} camera={ortho} makeDefault enableRotate={false} enableDamping dampingFactor={0.2} enabled={!dragging}
          screenSpacePanning minZoom={3} maxZoom={600} zoomToCursor mouseButtons={PLAN_MOUSE} touches={PLAN_TOUCH} onChange={keepNear} onStart={userMoved} />
      )}
      {mode === 'walk' && !animating && <WalkMode />}
    </>
  );
}
