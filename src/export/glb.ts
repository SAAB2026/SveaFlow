import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { sceneRef } from '../render/sceneRef';
import { SHADOW_LAYER } from '../render/scene/Shadows';
import { useStore } from '../core/store';
import { downloadBlob } from './download';

// The GLB is the plan as geometry: walls, floor slab, zones, equipment and site
// buildings. On-screen aids (shadows, fades, clearance overlays, grid lines,
// labels, lens effects, lights) are left out, and the live scene is never touched:
// the export works on a pruned copy that shares geometry with the view.

type AnyRecord = Record<string, unknown>;

/** Image sources the glTF writer can encode. Render targets, data and offscreen textures cannot. */
function encodable(img: unknown): boolean {
  if (!img) return false;
  if (typeof HTMLImageElement !== 'undefined' && img instanceof HTMLImageElement) return img.complete && img.naturalWidth > 0;
  if (typeof HTMLCanvasElement !== 'undefined' && img instanceof HTMLCanvasElement) return img.width > 0 && img.height > 0;
  if (typeof ImageBitmap !== 'undefined' && img instanceof ImageBitmap) return img.width > 0 && img.height > 0;
  return false;
}

const materialsOf = (m: THREE.Mesh): THREE.Material[] =>
  (Array.isArray(m.material) ? m.material : m.material ? [m.material] : []).filter(Boolean);

function textures(mat: THREE.Material): [string, THREE.Texture][] {
  const out: [string, THREE.Texture][] = [];
  for (const [k, v] of Object.entries(mat as unknown as AnyRecord)) {
    if (v && (v as THREE.Texture).isTexture) out.push([k, v as THREE.Texture]);
  }
  return out;
}

/** Screen aids and effects: drawn for the view, not part of the plan. */
function isAid(o: THREE.Object3D): boolean {
  const a = o as unknown as AnyRecord;
  if (o.userData?.noExport) return true;
  if (a.isLight || a.isCamera || a.isLine || a.isPoints || a.isSprite || /text/i.test(o.type)) return true;
  if (!a.isMesh) return false;
  const m = o as THREE.Mesh;
  // Shadows, ground fades and map tiles draw underneath everything else.
  if (m.renderOrder < 0) return true;
  // Text and other instanced-geometry effects have no single shape to write.
  if ((m.geometry as unknown as AnyRecord)?.isInstancedBufferGeometry) return true;
  if ((m as unknown as AnyRecord).isInstancedMesh && (m as THREE.InstancedMesh).count === 0) return true;
  return materialsOf(m).some(mat => {
    const t = mat as unknown as AnyRecord;
    if (t.isShaderMaterial || t.isRawShaderMaterial || t.isShadowMaterial || t.isMeshDepthMaterial || t.isMeshDistanceMaterial) return true;
    // See-through decals: baked shadows, fades, the background drawing, clearance overlays.
    return mat.transparent && !mat.depthWrite && (!!t.map || !!t.alphaMap || !!mat.vertexColors);
  });
}

/** Copy of the mesh's materials without textures the writer cannot encode. */
function cleanMaterials(m: THREE.Mesh, cloned: THREE.Material[]): void {
  const mats = materialsOf(m);
  if (!mats.some(mat => textures(mat).some(([, t]) => !encodable(t.image)))) return;
  const fixed = mats.map(mat => {
    const bad = textures(mat).filter(([, t]) => !encodable(t.image));
    if (!bad.length) return mat;
    const c = mat.clone();
    for (const [k] of bad) (c as unknown as AnyRecord)[k] = null;
    cloned.push(c);
    return c;
  });
  m.material = Array.isArray(m.material) ? fixed : fixed[0];
}

function prune(o: THREE.Object3D, cloned: THREE.Material[]): THREE.Object3D | null {
  if (!o.visible || isAid(o)) return null;
  const c = o.clone(false);
  if ((c as THREE.Mesh).isMesh) cleanMaterials(c as THREE.Mesh, cloned);
  for (const child of o.children) {
    const k = prune(child, cloned);
    if (k) c.add(k);
  }
  const keep = (c as THREE.Mesh).isMesh || c.children.length > 0;
  return keep ? c : null;
}

const close = (a: number, b: number) => Math.abs(a - b) <= Math.max(0.05, b * 0.02);

/** Names an engineer can find in any glTF viewer: equipment labels, buildings, walls, floor. */
function nameNodes(root: THREE.Object3D, hall: { width: number; depth: number } | null) {
  const st = useStore.getState();
  const labels = new Map(st.project.items.map(i => [i.id, i.label || i.name]));
  const buildings = new Map(st.project.buildings.map(b => [b.id, b.name]));
  const insideItem = (o: THREE.Object3D) => { for (let x: THREE.Object3D | null = o; x; x = x.parent) if (x.userData?.itemId) return true; return false; };
  const box = new THREE.Box3(), size = new THREE.Vector3();
  root.updateMatrixWorld(true);
  root.traverse(o => {
    const itemId = o.userData?.itemId as string | undefined;
    const buildingId = o.userData?.buildingId as string | undefined;
    if (itemId && labels.has(itemId)) { o.name = labels.get(itemId)!; return; }
    if (buildingId && buildings.has(buildingId)) { o.name = buildings.get(buildingId)!; return; }
    const m = o as THREE.Mesh;
    if (!hall || !m.isMesh || o.name || insideItem(o)) return;
    const g = m.geometry as THREE.BufferGeometry & { parameters?: { width?: number; depth?: number } };
    if (g.type === 'BoxGeometry' && g.parameters && close(g.parameters.width ?? 0, hall.width) && close(g.parameters.depth ?? 0, hall.depth)) {
      o.name = 'Floor slab';
      return;
    }
    if (!m.layers.isEnabled(SHADOW_LAYER)) return;
    size.copy(box.setFromObject(m).getSize(size));
    if (size.x < hall.width * 0.9 || size.z < hall.depth * 0.9) return;
    o.name = 'Walls';
    // Walls.tsx: the cap sits beside the body; door and gate sills one level up.
    const shell = o.parent;
    if (!shell || shell === root) return;
    for (const s of shell.children) if (s !== o && (s as THREE.Mesh).isMesh && !s.name) s.name = 'Wall tops';
    for (const s of shell.parent && shell.parent !== root ? shell.parent.children : []) {
      if (s !== shell && (s as THREE.Mesh).isMesh && !s.name && materialsOf(s as THREE.Mesh).some(mat => mat.vertexColors)) s.name = 'Door sills';
    }
  });
}

const slug = (n: string) => n.trim().replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '');

export async function exportGlb() {
  const scene = sceneRef.scene;
  const st = useStore.getState();
  if (!scene) { st.set({ toast: 'The 3D view is not ready yet' }); return; }
  const siteLevel = st.view === 'site' || st.view === 'world';
  const building = st.project.buildings.find(b => b.id === st.project.activeBuildingId);
  const title = siteLevel || !building || building.name === st.project.name
    ? st.project.name
    : `${st.project.name} - ${building.name}`;

  const root = new THREE.Group();
  root.name = title.trim() || 'Plan';
  const cloned: THREE.Material[] = [];
  for (const child of scene.children) {
    const c = prune(child, cloned);
    if (c) root.add(c);
  }
  if (!root.children.length) { st.set({ toast: 'Nothing to export in this view' }); return; }
  nameNodes(root, siteLevel ? null : st.project.hall);

  try {
    const result = await new GLTFExporter().parseAsync(root, { binary: true, onlyVisible: true });
    if (!(result instanceof ArrayBuffer)) throw new Error('unexpected output');
    downloadBlob(new Blob([result], { type: 'model/gltf-binary' }), `${slug(title) || 'plan'}.glb`);
  } catch (err) {
    console.warn(err);
    throw new Error('Could not write the 3D model. Try again.');
  } finally {
    // Geometry is shared with the view; only the materials cloned for the export are freed.
    cloned.forEach(m => m.dispose());
  }
}
