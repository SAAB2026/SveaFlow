import type { Material, Mesh, Object3D } from 'three';
import { SHADOW_LAYER, shadowBake } from '../scene/Shadows';

/** Opaque equipment meshes under `root` cast the baked floor shadow; the bake reruns when any newly does. */
export function castShadows(root: Object3D) {
  root.traverse(o => {
    const m = o as Mesh;
    if (!m.isMesh || m.layers.isEnabled(SHADOW_LAYER) || m.renderOrder < 0) return;
    const mat = m.material as Material | Material[];
    if (Array.isArray(mat) ? mat.some(x => x.transparent) : mat.transparent) return;
    m.layers.enable(SHADOW_LAYER);
    shadowBake.dirty = true;
  });
}
