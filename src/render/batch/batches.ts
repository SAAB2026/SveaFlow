import { useLayoutEffect, useMemo } from 'react';
import { useThree } from '@react-three/fiber';
import type { BufferGeometry, Material, Matrix4, Object3D } from 'three';

// Identical items (same model, size and colour) are drawn as one instanced mesh per model part. Each item keeps
// its own meshes in the scene, so picking, bounds, hover and export work as before; the batch layer only skips
// them while it draws their batch.

/** Identical items from this many up share one batch. */
export const MIN_BATCH = 4;

/** One mesh of an item model, placed by `matrix` in the model's local space (identity when null). */
export interface Part { geometry: BufferGeometry; material: Material | Material[]; matrix: Matrix4 | null }

/** An item model a batch can draw: `root` holds all of its meshes and places it. Members with the same key look the same. */
export interface Member { key: string; parts: Part[]; root: Object3D }

/** The batchable item models of one scene, grouped by look. */
export class Batches {
  readonly groups = new Map<string, Set<Member>>();
  /** Bumped on every membership change. */
  version = 0;
  /** Set by the batch layer drawing this scene: asks it for a frame. */
  redraw: (() => void) | null = null;

  join(m: Member) {
    let g = this.groups.get(m.key);
    if (!g) this.groups.set(m.key, (g = new Set()));
    g.add(m);
    this.changed();
  }

  leave(m: Member) {
    const g = this.groups.get(m.key);
    if (!g?.delete(m)) return;
    if (!g.size) this.groups.delete(m.key);
    this.changed();
  }

  private changed() {
    this.version++;
    this.redraw?.();
  }
}

const registry = new WeakMap<Object3D, Batches>();

export function batchesOf(scene: Object3D): Batches {
  let b = registry.get(scene);
  if (!b) registry.set(scene, (b = new Batches()));
  return b;
}

/** Key shared by models made of the same geometries, materials and placements. */
export function batchKey(parts: Part[]): string {
  return parts.map(p => {
    const mats = Array.isArray(p.material) ? p.material.map(m => m.id).join('+') : p.material.id;
    const at = p.matrix ? p.matrix.elements.map(v => +v.toFixed(5)).join(' ') : '';
    return `${p.geometry.id}:${mats}:${at}`;
  }).join('|');
}

/** Offers an item model to the scene's batches while `eligible`. `root` is read once the model is mounted. */
export function useBatch(root: () => Object3D | null, eligible: boolean, parts: Part[]) {
  const scene = useThree(s => s.scene);
  const key = useMemo(() => batchKey(parts), [parts]);
  useLayoutEffect(() => {
    const r = root();
    if (!eligible || !r) return;
    const batches = batchesOf(scene);
    const m: Member = { key, parts, root: r };
    batches.join(m);
    return () => batches.leave(m);
    // `root` is a fresh getter each render; the model it points at only changes with these.
  }, [scene, eligible, key, parts]);
}

const instanced = new WeakMap<Material, Material>();

/** A copy with the same shader hooks for instanced draws, so single and instanced meshes never swap programs on one material. */
export function instancedTwin(m: Material): Material {
  let t = instanced.get(m);
  if (!t) {
    t = m.clone();
    t.onBeforeCompile = m.onBeforeCompile;
    t.customProgramCacheKey = m.customProgramCacheKey;
    t.onBeforeRender = m.onBeforeRender;
    instanced.set(m, t);
  }
  return t;
}
