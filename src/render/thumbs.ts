import {
  ACESFilmicToneMapping, Box3, DirectionalLight, Group, MathUtils, Mesh, PerspectiveCamera, PlaneGeometry,
  PMREMGenerator, Scene, Sphere, Vector3, WebGLRenderer, type Color, type Material, type Object3D, type Texture,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { AssetDef } from '../core/types';
import { buildModel, resolveShape, variantFlags } from './models/shapes';
import { roleMaterial, shadowMaterial, type Look } from './models/materials';

/**
 * Equipment thumbnails: each asset is rendered once from its real 3D model by a single shared
 * offscreen renderer, then kept as a PNG data URL in memory and in localStorage.
 */

const VERSION = 'v3';
const PREFIX = 'sveaflow.thumb.';
const PX = 256;
const FOV = 30;
const ELEVATION = MathUtils.degToRad(35);
const AZIMUTH = MathUtils.degToRad(40);
const FILL = 0.86; // half-extent of the framed model in NDC
const IDLE_MS = 30_000;
const LOOK: Look = { ghost: false, xray: false, selected: false, hovered: false };

// ---- cache keys ----

const r3 = (n: number) => Math.round(n * 1000) / 1000;

function modelSig(asset: AssetDef) {
  return asset.model.kind === 'glb' ? asset.model.url : asset.model.shape;
}

/** Stable key for an asset's look: id, size, colour, model and renderer version. */
export function thumbKey(asset: AssetDef): string {
  const { w, d, h } = asset.size;
  return `${VERSION}|${asset.id}|${r3(w)}x${r3(d)}x${r3(h)}|${asset.color}|${modelSig(asset)}`;
}

const persistable = (asset: AssetDef) =>
  asset.model.kind !== 'glb' || !/^(blob|data):/.test(asset.model.url);

const memory = new Map<string, string>();
const inflight = new Map<string, Promise<string>>();

let swept = false;
function sweepOldVersions() {
  if (swept) return;
  swept = true;
  try {
    const stale: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(PREFIX) && !k.startsWith(PREFIX + VERSION + '|')) stale.push(k);
    }
    stale.forEach(k => localStorage.removeItem(k));
  } catch { /* storage unavailable */ }
}

function readStored(key: string): string | null {
  sweepOldVersions();
  try {
    return localStorage.getItem(PREFIX + key);
  } catch {
    return null;
  }
}

function store(key: string, url: string) {
  try {
    localStorage.setItem(PREFIX + key, url);
  } catch {
    // Quota full: drop every stored thumbnail (they are cheap to re-render) and try once more.
    try {
      const ours: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(PREFIX)) ours.push(k);
      }
      ours.forEach(k => localStorage.removeItem(k));
      localStorage.setItem(PREFIX + key, url);
    } catch { /* keep it in memory only */ }
  }
}

/** Synchronous lookup: the thumbnail if it is already rendered (this session or a previous one). */
export function peekThumb(asset: AssetDef): string | null {
  const key = thumbKey(asset);
  const hit = memory.get(key);
  if (hit) return hit;
  if (!persistable(asset)) return null;
  const stored = readStored(key);
  if (stored) memory.set(key, stored);
  return stored;
}

// ---- shared offscreen renderer ----

interface Stage {
  renderer: WebGLRenderer;
  scene: Scene;
  camera: PerspectiveCamera;
  env: Texture;
  shadow: Mesh;
}

let stage: Stage | null = null;
let unavailable = false;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

function getStage(): Stage {
  if (stage) return stage;
  if (unavailable) throw new Error('WebGL unavailable');
  let renderer: WebGLRenderer;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = PX;
    renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true, preserveDrawingBuffer: true, powerPreference: 'low-power' });
  } catch (e) {
    unavailable = true;
    throw e;
  }
  renderer.setPixelRatio(1);
  renderer.setSize(PX, PX, false);
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.domElement.addEventListener('webglcontextlost', () => teardown(), { once: true });

  const scene = new Scene();
  const pmrem = new PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const env = pmrem.fromScene(room, 0.04).texture;
  room.dispose();
  pmrem.dispose();
  scene.environment = env;
  scene.environmentIntensity = 0.7;

  const key = new DirectionalLight('#ffffff', 1.5);
  key.position.set(-4, 9, 6);
  scene.add(key, key.target);

  const plane = new PlaneGeometry(1, 1);
  plane.rotateX(-Math.PI / 2);
  const shadow = new Mesh(plane, shadowMaterial());
  shadow.renderOrder = -1;
  scene.add(shadow);

  const camera = new PerspectiveCamera(FOV, 1, 0.01, 100);
  stage = { renderer, scene, camera, env, shadow };
  return stage;
}

function teardown() {
  if (!stage) return;
  const s = stage;
  stage = null;
  s.env.dispose();
  s.shadow.geometry.dispose();
  s.renderer.dispose();
  s.renderer.forceContextLoss();
}

function scheduleIdle() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { if (!queue.length && !pending) teardown(); }, IDLE_MS);
}

// ---- sequential queue: at most one render per animation frame ----

const queue: (() => void)[] = [];
let scheduled = false;
let pending = 0; // GLB loads that will enqueue a render later

function enqueue<T>(job: () => T): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    queue.push(() => {
      try { resolve(job()); } catch (e) { reject(e); }
    });
    pump();
  });
}

function pump() {
  if (scheduled || !queue.length) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    queue.shift()?.();
    if (queue.length) pump();
    else scheduleIdle();
  });
}

// ---- model building ----

function proceduralModel(asset: AssetDef, forceBox = false): Group {
  const { w, d, h } = asset.size;
  const shape = forceBox
    ? 'box'
    : resolveShape([asset.model.kind === 'procedural' ? asset.model.shape : undefined, asset.id, asset.name], asset.category);
  const group = new Group();
  for (const [role, geometry] of buildModel(shape, forceBox ? '' : variantFlags(asset.name), w, d, h)) {
    group.add(new Mesh(geometry, roleMaterial(role, asset.color, LOOK)));
  }
  return group;
}

/** Loads a GLB and fits it to the asset's footprint and height, base at y = 0 (same fit as the hall). */
async function glbModel(asset: AssetDef, url: string): Promise<Group> {
  const gltf = await new GLTFLoader().loadAsync(url);
  const obj = gltf.scene;
  // CAD exports often carry near-white materials; give those a brushed-steel finish (as in the hall).
  obj.traverse(o => {
    const m = o as Mesh;
    if (!m.isMesh) return;
    const fixPale = (mat: Material) => {
      const std = mat as Material & { color?: Color; metalness?: number; roughness?: number };
      if (!std.color) return mat;
      const { r, g, b } = std.color;
      if (0.2126 * r + 0.7152 * g + 0.0722 * b < 0.72) return mat;
      const c = mat.clone() as typeof std;
      c.color!.set('#7d8794');
      if (c.metalness !== undefined) c.metalness = 0.55;
      if (c.roughness !== undefined) c.roughness = 0.42;
      return c;
    };
    m.material = Array.isArray(m.material) ? m.material.map(fixPale) : fixPale(m.material);
  });
  obj.updateMatrixWorld(true);
  const bounds = new Box3().setFromObject(obj);
  const size = bounds.isEmpty() ? new Vector3(1, 1, 1) : bounds.getSize(new Vector3());
  const centre = bounds.isEmpty() ? new Vector3() : bounds.getCenter(new Vector3());
  const minY = bounds.isEmpty() ? 0 : bounds.min.y;
  const s = (v: number, len: number) => (len > 1e-6 ? v / len : 1);
  const inner = new Group();
  inner.position.set(-centre.x, -minY, -centre.z);
  inner.add(obj);
  const outer = new Group();
  outer.scale.set(s(asset.size.w, size.x), s(asset.size.h, size.y), s(asset.size.d, size.z));
  outer.add(inner);
  outer.userData.disposable = true;
  return outer;
}

function disposeTree(root: Object3D) {
  root.traverse(o => {
    const m = o as Mesh;
    if (!m.isMesh) return;
    m.geometry.dispose();
    const mats = (Array.isArray(m.material) ? m.material : [m.material]) as Material[];
    for (const mat of mats) {
      for (const v of Object.values(mat)) if (v && (v as Texture).isTexture) (v as Texture).dispose();
      mat.dispose();
    }
  });
}

// ---- one render ----

const tmpBox = new Box3();
const tmpSphere = new Sphere();
const tmpV = new Vector3();
const dir = new Vector3(Math.cos(ELEVATION) * Math.sin(AZIMUTH), Math.sin(ELEVATION), Math.cos(ELEVATION) * Math.cos(AZIMUTH));

function draw(model: Group, asset: AssetDef): string {
  const { renderer, scene, camera, shadow } = getStage();
  scene.add(model);
  try {
    model.updateMatrixWorld(true);
    tmpBox.setFromObject(model);
    if (tmpBox.isEmpty()) tmpBox.set(new Vector3(-0.5, 0, -0.5), new Vector3(0.5, 1, 0.5));

    // Soft elliptical contact shadow under the footprint.
    const fw = Math.max(asset.size.w, tmpBox.max.x - tmpBox.min.x);
    const fd = Math.max(asset.size.d, tmpBox.max.z - tmpBox.min.z);
    const pad = 0.12 * Math.max(fw, fd);
    shadow.scale.set(fw * 1.3 + pad, 1, fd * 1.3 + pad);
    shadow.position.set((tmpBox.min.x + tmpBox.max.x) / 2, 0.002, (tmpBox.min.z + tmpBox.max.z) / 2);

    // Frame the bounding sphere from a 3/4 view, then tighten to the projected box.
    tmpBox.getBoundingSphere(tmpSphere);
    const centre = tmpSphere.center;
    const radius = Math.max(1e-3, tmpSphere.radius);
    const dist = radius / Math.sin(MathUtils.degToRad(FOV / 2));
    camera.clearViewOffset();
    camera.zoom = 1;
    camera.position.copy(centre).addScaledVector(dir, dist);
    camera.near = Math.max(dist / 1000, dist - radius * 2);
    camera.far = dist + radius * 2;
    camera.lookAt(centre);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    const b = tmpBox;
    for (let i = 0; i < 8; i++) {
      tmpV.set(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z).project(camera);
      minX = Math.min(minX, tmpV.x); maxX = Math.max(maxX, tmpV.x);
      minY = Math.min(minY, tmpV.y); maxY = Math.max(maxY, tmpV.y);
    }
    const half = Math.max(maxX - minX, maxY - minY) / 2;
    const zoom = half > 1e-4 ? MathUtils.clamp(FILL / half, 0.5, 2.5) : 1;
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    camera.zoom = zoom;
    camera.setViewOffset(PX, PX, cx * zoom * (PX / 2), -cy * zoom * (PX / 2), PX, PX);
    camera.updateProjectionMatrix();

    renderer.render(scene, camera);
    return renderer.domElement.toDataURL('image/png');
  } finally {
    scene.remove(model);
    if (model.userData.disposable) disposeTree(model);
  }
}

async function produce(asset: AssetDef): Promise<string> {
  if (asset.model.kind === 'glb') {
    const url = asset.model.url;
    let model: Group;
    pending++;
    try {
      model = await glbModel(asset, url);
    } catch {
      model = proceduralModel(asset, true);
    } finally {
      pending--;
    }
    return enqueue(() => draw(model, asset));
  }
  return enqueue(() => draw(proceduralModel(asset), asset));
}

/**
 * Renders the asset's real 3D model (procedural or GLB) to a 256×256 PNG data URL.
 * Renders are queued one per animation frame and cached by id, size, colour and model.
 */
export function renderThumb(asset: AssetDef): Promise<string> {
  const key = thumbKey(asset);
  const hit = peekThumb(asset);
  if (hit) return Promise.resolve(hit);
  const running = inflight.get(key);
  if (running) return running;
  const job = produce(asset).then(
    url => {
      memory.set(key, url);
      if (persistable(asset)) store(key, url);
      inflight.delete(key);
      return url;
    },
    err => {
      inflight.delete(key);
      throw err;
    },
  );
  inflight.set(key, job);
  return job;
}
