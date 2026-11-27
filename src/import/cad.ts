// Turns a user's CAD file into a placeable asset: STEP via a WebAssembly worker,
// GLB/glTF/STL/OBJ via three.js loaders. Every model is scaled to metres, stood
// upright (Y up), recentred on its footprint, measured, and re-exported as GLB.
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { nanoid } from 'nanoid';
import type { AssetDef, Category, Clearance } from '../core/types';
import type { StepPart, StepReply } from './stepWorker';

export const MAX_CAD_BYTES = 60 * 1024 * 1024;
export const CAD_EXTENSIONS = ['.step', '.stp', '.glb', '.gltf', '.stl', '.obj'];

type Up = 'y' | 'z';

/** Machines, benches and robots are taller than deep: the larger of Y and Z is vertical. */
export function detectUp(size: { x: number; y: number; z: number }): Up {
  return size.z > size.y ? 'z' : 'y';
}

/** SolidWorks exports keep Y up; CATIA and NX model with Z up. Null when the header does not say. */
export function headerUp(head: string): Up | null {
  const m = head.match(/FILE_NAME\s*\(([\s\S]*?)\)\s*;/i);
  const text = m ? m[1] : head;
  if (/solidworks|swstep/i.test(text)) return 'y';
  if (/catia|unigraphics|siemens nx/i.test(text) || /\bNX\b/.test(text)) return 'z';
  return null;
}

export function guessCategory(name: string): Category {
  const n = name.toLowerCase();
  if (/robot|irb|kuka|fanuc|yaskawa|cobot|\bur\d/.test(n)) return 'robot';
  if (/vise|vice|jig|fixture|clamp/.test(n)) return 'jig';
  if (/bench|table|desk/.test(n)) return 'bench';
  if (/rack|shelf|shelving|pallet/.test(n)) return 'storage';
  if (/cabinet|locker|cupboard/.test(n)) return 'cabinet';
  if (/conveyor|cart|trolley|agv|forklift/.test(n)) return 'transport';
  if (/fence|guard|barrier/.test(n)) return 'safety';
  if (/cnc|mill|lathe|machine|press|saw|drill|grinder|weld|laser|router/.test(n)) return 'machine';
  return 'generic';
}

const CLEARANCE: Record<Category, Clearance> = {
  product: { front: 2.0, back: 2.0, left: 2.0, right: 2.0 },
  machine: { front: 1.0, back: 0.6, left: 0.6, right: 0.6 },
  bench: { front: 0.9, back: 0.1, left: 0.3, right: 0.3 },
  jig: { front: 0.6, back: 0.2, left: 0.2, right: 0.2 },
  robot: { front: 0.6, back: 0.6, left: 0.6, right: 0.6 },
  storage: { front: 1.0, back: 0, left: 0.1, right: 0.1 },
  cabinet: { front: 0.8, back: 0, left: 0.1, right: 0.1 },
  transport: { front: 0.5, back: 0.5, left: 0.3, right: 0.3 },
  utility: { front: 0.6, back: 0.2, left: 0.2, right: 0.2 },
  safety: { front: 0, back: 0, left: 0, right: 0 },
  generic: { front: 0.5, back: 0.5, left: 0.5, right: 0.5 },
};

const DEFAULT_COLOR = '#9aa3ad';

function extOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i >= 0 ? name.slice(i).toLowerCase() : '';
}

function displayName(fileName: string): string {
  const base = fileName.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return base ? base.charAt(0).toUpperCase() + base.slice(1) : 'Imported model';
}

function makeMaterial(color: THREE.ColorRepresentation): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, metalness: 0.1, roughness: 0.7 });
}

let stepWorker: Worker | null = null;

function runStepWorker(buffer: ArrayBuffer, fileSize: number): Promise<{ parts: StepPart[]; triangles: number }> {
  return new Promise((resolve, reject) => {
    try {
      if (!stepWorker) {
        stepWorker = new Worker(new URL('./stepWorker.ts', import.meta.url), { type: 'module' });
      }
    } catch {
      reject(new Error('This browser cannot start the STEP reader.'));
      return;
    }
    const worker = stepWorker;
    const timer = window.setTimeout(() => {
      cleanup();
      worker.terminate();
      stepWorker = null;
      reject(new Error('Reading the STEP file took too long. Try exporting a simplified model.'));
    }, 180_000);
    const cleanup = () => {
      window.clearTimeout(timer);
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
    };
    const onMessage = (e: MessageEvent<StepReply>) => {
      cleanup();
      if (e.data.ok) resolve({ parts: e.data.parts, triangles: e.data.triangles });
      else reject(new Error(e.data.error));
    };
    const onError = (e: ErrorEvent) => {
      e.preventDefault();
      cleanup();
      worker.terminate();
      stepWorker = null;
      reject(new Error('The STEP reader could not load. Check your connection and try again.'));
    };
    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
    worker.postMessage({ buffer, fileSize }, [buffer]);
  });
}

async function loadStep(file: File): Promise<{ object: THREE.Object3D; scale: number; up: Up | null }> {
  const buffer = await file.arrayBuffer();
  const head = new TextDecoder('latin1').decode(new Uint8Array(buffer, 0, Math.min(4096, buffer.byteLength)));
  if (!/ISO-10303-21/.test(head)) throw new Error('This does not look like a STEP file.');
  const up = headerUp(head);
  const { parts } = await runStepWorker(buffer, file.size);
  const group = new THREE.Group();
  for (const p of parts) {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(p.positions, 3));
    if (p.normals) geom.setAttribute('normal', new THREE.BufferAttribute(p.normals, 3));
    geom.setIndex(new THREE.BufferAttribute(p.indices, 1));
    if (!p.normals) geom.computeVertexNormals();
    const color = p.color ? new THREE.Color(p.color[0], p.color[1], p.color[2]) : new THREE.Color(DEFAULT_COLOR);
    group.add(new THREE.Mesh(geom, makeMaterial(color)));
  }
  return { object: group, scale: 0.001, up };
}

/** STL and OBJ carry no units; anything larger than 50 units across is taken as millimetres. */
function unitScale(object: THREE.Object3D): number {
  const s = new THREE.Box3().setFromObject(object).getSize(new THREE.Vector3());
  return Math.max(s.x, s.y, s.z) > 50 ? 0.001 : 1;
}

async function loadMesh(file: File, ext: string): Promise<{ object: THREE.Object3D; scale: number; up: Up | null }> {
  if (ext === '.glb' || ext === '.gltf') {
    const data = ext === '.glb' ? await file.arrayBuffer() : await file.text();
    const gltf = await new GLTFLoader().parseAsync(data, '');
    // glTF is metres and Y-up by definition.
    return { object: gltf.scene, scale: 1, up: 'y' };
  }
  if (ext === '.stl') {
    const geom = new STLLoader().parse(await file.arrayBuffer());
    if (!geom.getAttribute('normal')) geom.computeVertexNormals();
    const mesh = new THREE.Mesh(geom, makeMaterial(DEFAULT_COLOR));
    return { object: mesh, scale: unitScale(mesh), up: null };
  }
  const group = new OBJLoader().parse(await file.text());
  return { object: group, scale: unitScale(group), up: null };
}

/** Scale, stand upright and recentre: footprint centre at the origin, base on y = 0. */
function normalise(object: THREE.Object3D, scale: number, forcedUp: Up | null) {
  const raw = new THREE.Box3().setFromObject(object, true).getSize(new THREE.Vector3());
  const up = forcedUp ?? detectUp(raw);
  const inner = new THREE.Group();
  inner.add(object);
  inner.scale.setScalar(scale);
  if (up === 'z') inner.rotation.x = -Math.PI / 2; // (x, y, z) → (x, z, -y)
  const root = new THREE.Group();
  root.add(inner);
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root, true);
  if (box.isEmpty()) throw new Error('The model has no visible geometry.');
  const centre = box.getCenter(new THREE.Vector3());
  inner.position.set(-centre.x, -box.min.y, -centre.z);
  root.updateMatrixWorld(true);
  const size = box.getSize(new THREE.Vector3());
  return { root, size };
}

function stats(root: THREE.Object3D): { triangles: number; color: string } {
  let triangles = 0;
  let best = 0;
  let color = DEFAULT_COLOR;
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const g = mesh.geometry;
    const tris = (g.index ? g.index.count : g.getAttribute('position')?.count ?? 0) / 3;
    triangles += tris;
    const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial | undefined;
    if (tris > best && mat?.color) {
      best = tris;
      color = '#' + mat.color.getHexString();
    }
  });
  return { triangles: Math.round(triangles), color };
}

function dispose(root: THREE.Object3D) {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry?.dispose();
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) m?.dispose();
  });
}

async function exportGlb(root: THREE.Object3D): Promise<string> {
  const out = await new GLTFExporter().parseAsync(root, { binary: true });
  if (!(out instanceof ArrayBuffer)) throw new Error('Could not package the model.');
  return URL.createObjectURL(new Blob([out], { type: 'model/gltf-binary' }));
}

const r3 = (v: number) => Math.max(0.001, Math.round(v * 1000) / 1000);

/**
 * Import a CAD or mesh file as a catalog asset with measured real-world size.
 * Rejects with a plain-language Error on any failure.
 */
export async function importCadFile(file: File): Promise<AssetDef> {
  const ext = extOf(file.name);
  if (!CAD_EXTENSIONS.includes(ext)) {
    throw new Error(`"${file.name}" is not a supported model. Use STEP, STP, GLB, glTF, STL or OBJ.`);
  }
  if (file.size > MAX_CAD_BYTES) {
    const mb = Math.round(file.size / 1024 / 1024);
    throw new Error(`"${file.name}" is ${mb} MB. The limit is 60 MB; export a lighter version and try again.`);
  }
  if (file.size === 0) throw new Error(`"${file.name}" is empty.`);

  let root: THREE.Object3D | null = null;
  try {
    const isStep = ext === '.step' || ext === '.stp';
    const loaded = isStep ? await loadStep(file) : await loadMesh(file, ext);
    const norm = normalise(loaded.object, loaded.scale, loaded.up);
    root = norm.root;
    const { triangles, color } = stats(root);
    const url = await exportGlb(root);
    const mm = (v: number) => Math.round(v * 1000);
    const name = displayName(file.name);
    const category = guessCategory(file.name);
    const kind = isStep ? 'STEP' : ext.slice(1).toUpperCase();
    return {
      id: `cad-${nanoid(8)}`,
      name,
      category,
      size: { w: r3(norm.size.x), d: r3(norm.size.z), h: r3(norm.size.y) },
      resizable: false,
      color,
      model: { kind: 'glb', url },
      clearance: { ...CLEARANCE[category] },
      provenance: {
        source: 'cad',
        file: file.name,
        note: `Bounding box measured from ${kind} geometry: ${mm(norm.size.x)}×${mm(norm.size.z)}×${mm(norm.size.y)} mm, ${triangles.toLocaleString('en-US')} triangles`,
      },
    };
  } catch (err) {
    const detail = err instanceof Error && err.message ? err.message : '';
    const friendly = /STEP|model|geometry|browser|took too long|limit|connection/i.test(detail)
      ? detail
      : `The file could not be read${detail ? ` (${detail})` : ''}.`;
    throw new Error(`Could not import "${file.name}". ${friendly}`);
  } finally {
    if (root) dispose(root);
  }
}
