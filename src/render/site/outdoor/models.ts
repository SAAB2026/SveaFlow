import * as THREE from 'three';
import type { AssetDef, SiteObject } from '../../../core/types';
import { Kit, cachedModel, type Built } from '../../models/kit';
import { buildModel, resolveShape, variantFlags } from '../../models/shapes';
import { roleMaterial, type Look } from '../../models/materials';
import { instancedTwin } from '../../batch/batches';
import { OUTDOOR_BUILDERS } from './shapes';

// Geometry and materials for outdoor objects: the outdoor builders first, the equipment builders for the rest.

/** Height the objects stand at: just above every paved surface of the site and airfield. */
export const OBJECT_Y = 0.05;

export function modelOf(a: AssetDef | undefined, assetId: string, size: SiteObject['size']): Built {
  const { w, d, h } = size;
  const own = OUTDOOR_BUILDERS[assetId];
  if (own) {
    return cachedModel(`outdoor|${assetId}|${w.toFixed(3)}|${d.toFixed(3)}|${h.toFixed(3)}`, () => {
      const k = new Kit(Math.max(0.02, w), Math.max(0.02, d), Math.max(0.02, h));
      own(k);
      return k.build();
    });
  }
  const shape = resolveShape([a?.model.kind === 'procedural' ? a.model.shape : undefined, assetId, a?.name], a?.category);
  return buildModel(shape, variantFlags(a?.name ?? ''), w, d, h);
}

export type Part = [THREE.BufferGeometry, THREE.Material];

/** Parts for instanced drawing; `look` gives the selection and hover tints and the placement ghost. */
export const partsOf = (built: Built, color: string, look: Look): Part[] =>
  built.map(([role, g]) => [g, instancedTwin(roleMaterial(role, color, look))]);

const q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), at = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);

/** Placement matrix of an object standing at `y` (plan rotation in degrees CCW). */
export function placeMatrix(o: Pick<SiteObject, 'position' | 'rotation'>, y = OBJECT_Y): THREE.Matrix4 {
  return new THREE.Matrix4().compose(at.set(o.position.x, y, o.position.y), q.setFromAxisAngle(up, (o.rotation * Math.PI) / 180), one);
}

/** Soft contact shadow under an object, as a scaled unit plane. */
export function shadowMatrix(o: Pick<SiteObject, 'position' | 'rotation' | 'size'>, y: number): THREE.Matrix4 {
  return new THREE.Matrix4().compose(
    at.set(o.position.x, y, o.position.y), q.setFromAxisAngle(up, (o.rotation * Math.PI) / 180),
    new THREE.Vector3(o.size.w * 1.15 + 0.6, 1, o.size.d * 1.08 + 0.6),
  );
}

const box = new THREE.Box3(), local = new THREE.Ray(), inv = new THREE.Matrix4(), hit = new THREE.Vector3();

/** Distance along the ray to the object's box, or null when the ray misses it. */
export function rayHit(ray: THREE.Ray, o: SiteObject): number | null {
  inv.copy(placeMatrix(o)).invert();
  local.copy(ray).applyMatrix4(inv);
  box.min.set(-o.size.w / 2, 0, -o.size.d / 2);
  box.max.set(o.size.w / 2, o.size.h, o.size.d / 2);
  return local.intersectBox(box, hit) ? hit.applyMatrix4(placeMatrix(o)).distanceTo(ray.origin) : null;
}
