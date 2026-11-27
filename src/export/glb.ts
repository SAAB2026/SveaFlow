import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import type { Object3D } from 'three';
import { sceneRef } from '../render/sceneRef';
import { useStore } from '../core/store';
import { downloadBlob } from './download';

const isHelper = (o: Object3D) => {
  const a = o as unknown as Record<string, unknown>;
  return !!o.userData?.noExport || !!a.isLine || !!a.isSprite || !!a.isPoints || /text/i.test(o.type);
};

export async function exportGlb() {
  const scene = sceneRef.scene;
  const st = useStore.getState();
  if (!scene) { st.set({ toast: 'The 3D view is not ready yet' }); return; }
  const labels = new Map(st.project.items.map(i => [i.id, i.label]));
  const hidden: Object3D[] = [];
  const renamed: [Object3D, string][] = [];
  scene.traverse(o => {
    if (isHelper(o) && o.visible) hidden.push(o);
    const id = (o.userData?.itemId ?? o.userData?.id) as string | undefined;
    if (id && labels.has(id)) { renamed.push([o, o.name]); o.name = labels.get(id)!; }
  });
  hidden.forEach(o => { o.visible = false; });
  try {
    const result = await new GLTFExporter().parseAsync(scene, { binary: true, onlyVisible: true });
    const name = st.project.name.trim().replace(/[^\w-]+/g, '_') || 'plan';
    downloadBlob(new Blob([result as ArrayBuffer], { type: 'model/gltf-binary' }), `${name}.glb`);
  } finally {
    hidden.forEach(o => { o.visible = true; });
    renamed.forEach(([o, n]) => { o.name = n; });
  }
}
