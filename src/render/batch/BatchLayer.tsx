import { useEffect, useMemo } from 'react';
import { useThree } from '@react-three/fiber';
import { Group, InstancedMesh, Matrix4, type Material, type Object3D } from 'three';
import { SHADOW_LAYER } from '../scene/Shadows';
import { MIN_BATCH, batchesOf, instancedTwin, type Member, type Part } from './batches';

// Draws every batch of identical item models as instanced meshes. Just before each render (after all frame
// updates) instances take their item's placement, including the plan-to-3D rise and the drop spring, and the
// items' own meshes step aside for that render only. Outside rendering the scene is unchanged, so picking,
// bounds and export still see every item.

interface Drawn { meshes: InstancedMesh[]; parts: Part[]; members: Member[]; version: number; capacity: number }

const noRaycast = () => {};
const world = new Matrix4();
const local = new Matrix4();
const inverse = new Matrix4();

const twinOf = (m: Material | Material[]) => (Array.isArray(m) ? m.map(instancedTwin) : instancedTwin(m));
const opaque = (m: Material | Material[]) => (Array.isArray(m) ? m.every(x => !x.transparent) : !m.transparent);

/** Whether 16 stored instance floats already hold the matrix. */
function sameAt(a: Float32Array, at: number, b: number[]): boolean {
  for (let i = 0; i < 16; i++) if (a[at + i] !== Math.fround(b[i])) return false;
  return true;
}

export default function BatchLayer() {
  const scene = useThree(s => s.scene);
  const invalidate = useThree(s => s.invalidate);
  const root = useMemo(() => {
    const g = new Group();
    g.name = 'batches';
    g.userData.noExport = true;
    return g;
  }, []);

  useEffect(() => {
    const batches = batchesOf(scene);
    const drawn = new Map<string, Drawn>();
    /** Item models skipped for the render in progress. */
    const stepped: Object3D[] = [];

    /** Drawn only when the model and its parents are visible and in this scene. */
    const shown = (o: Object3D | null) => {
      for (; o; o = o.parent) {
        if (!o.visible) return false;
        if (o === scene) return true;
      }
      return false;
    };

    const restore = () => {
      for (const o of stepped) o.visible = true;
      stepped.length = 0;
    };

    const drop = (d: Drawn) => d.meshes.forEach(m => { root.remove(m); m.dispose(); });

    const create = (parts: Part[], capacity: number): Drawn => {
      const meshes = parts.map(p => {
        const m = new InstancedMesh(p.geometry, twinOf(p.material), capacity);
        m.raycast = noRaycast;
        m.count = 0;
        // Opaque parts cast the baked floor shadow, like the single meshes they stand in for.
        if (opaque(p.material)) m.layers.enable(SHADOW_LAYER);
        root.add(m);
        m.updateMatrixWorld();
        return m;
      });
      return { meshes, parts, members: [], version: -1, capacity };
    };

    const sync = () => {
      restore();
      for (const [key, d] of drawn) {
        if ((batches.groups.get(key)?.size ?? 0) < MIN_BATCH) { drop(d); drawn.delete(key); }
      }
      inverse.copy(root.matrixWorld).invert();
      for (const [key, group] of batches.groups) {
        if (group.size < MIN_BATCH) continue;
        let d = drawn.get(key);
        if (!d || d.capacity < group.size) {
          if (d) drop(d);
          const first = group.values().next().value as Member;
          d = create(first.parts, Math.max(16, 2 ** Math.ceil(Math.log2(group.size))));
          drawn.set(key, d);
        }
        if (d.version !== batches.version) { d.members = [...group]; d.version = batches.version; }
        let n = 0, moved = false;
        for (const m of d.members) {
          if (!shown(m.root)) continue;
          world.multiplyMatrices(inverse, m.root.matrixWorld);
          // Parts without a placement of their own all take the model's matrix, so one comparison covers them.
          let plain: boolean | null = null;
          for (let k = 0; k < d.meshes.length; k++) {
            const place = d.parts[k].matrix;
            const arr = d.meshes[k].instanceMatrix.array as Float32Array;
            if (place) {
              local.multiplyMatrices(world, place);
              if (!sameAt(arr, n * 16, local.elements)) { local.toArray(arr, n * 16); moved = true; }
            } else {
              plain ??= sameAt(arr, n * 16, world.elements);
              if (!plain) { world.toArray(arr, n * 16); moved = true; }
            }
          }
          m.root.visible = false;
          stepped.push(m.root);
          n++;
        }
        for (const mesh of d.meshes) {
          if (!moved && mesh.count === n) continue;
          mesh.count = n;
          mesh.instanceMatrix.needsUpdate = true;
          mesh.boundingSphere = null;
        }
      }
    };

    const before = scene.onBeforeRender, after = scene.onAfterRender;
    const beforeHook: typeof before = function (this: Object3D, ...args) {
      before.apply(this, args);
      try {
        sync();
      } catch (err) {
        // Batching only speeds things up: on any failure every item goes back to drawing itself.
        console.warn('[Batch] disabled after an error', err);
        off();
      }
    };
    const afterHook: typeof after = function (this: Object3D, ...args) {
      restore();
      after.apply(this, args);
    };
    const off = () => {
      if (scene.onBeforeRender === beforeHook) scene.onBeforeRender = before;
      if (scene.onAfterRender === afterHook) scene.onAfterRender = after;
      batches.redraw = null;
      restore();
      drawn.forEach(drop);
      drawn.clear();
    };
    scene.onBeforeRender = beforeHook;
    scene.onAfterRender = afterHook;
    batches.redraw = invalidate;
    invalidate();
    return off;
  }, [scene, root, invalidate]);

  return <primitive object={root} />;
}
