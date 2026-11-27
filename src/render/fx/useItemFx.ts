import { useRef, type RefObject } from 'react';
import type * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { useStore } from '../../core/store';
import type { Id } from '../../core/types';
import { lift } from '../scene/lift';
import { fx, reducedMotion } from './state';

const LIFT = 0.03;
/** Carried equipment rises 15 cm so it reads as picked up. */
const CARRY_LIFT = 0.15;
const SPRING_MS = 220;
const PENDING_MS = 600;

/** 1.06 at k = 0 settling to 1 at k = 1 with a slight undershoot. */
const spring = (k: number) => 1 + 0.06 * (1 - k) * (1 - k) * Math.cos(k * Math.PI * 1.5);

/**
 * Hover lift and drop spring, applied straight to the item groups (found by userData.itemId under `root`).
 * Only items that are lifted, settling or springing are touched, so an idle hall costs nothing per frame.
 */
export function useItemFx(root: RefObject<THREE.Group | null>) {
  const offsets = useRef(new Map<Id, number>());
  const index = useRef(new Map<Id, THREE.Object3D>());

  const rebuild = () => {
    const m = index.current;
    m.clear();
    const walk = (o: THREE.Object3D, depth: number) => {
      for (const c of o.children) {
        const id = c.userData?.itemId;
        if (typeof id === 'string') m.set(id, c);
        else if (depth < 3) walk(c, depth + 1);
      }
    };
    if (root.current) walk(root.current, 0);
  };

  const find = (id: Id): THREE.Object3D | null => {
    let o = index.current.get(id);
    if (!o || !o.parent || o.userData?.itemId !== id) { rebuild(); o = index.current.get(id); }
    return o ?? null;
  };

  useFrame(({ invalidate }, dt) => {
    const s = useStore.getState();
    const targets = new Map<Id, number>();
    if (s.hover && s.view !== 'walk' && !s.placing && s.tool === 'select') targets.set(s.hover, LIFT);
    for (const id of fx.carried) targets.set(id, CARRY_LIFT);
    if (!targets.size && !offsets.current.size && !fx.drops.size) return;

    const now = performance.now();
    const still = reducedMotion();
    const ease = 1 - Math.exp(-Math.min(dt, 0.05) * 22);
    let busy = false;
    const ids = new Set<Id>([...offsets.current.keys(), ...targets.keys(), ...fx.drops.keys()]);

    for (const id of ids) {
      const obj = find(id);
      const item = obj ? s.project.items.find(i => i.id === id) : undefined;
      const t0 = fx.drops.get(id);
      if (!obj || !item) {
        offsets.current.delete(id);
        // A freshly placed item appears a frame or two after the drop.
        if (t0 !== undefined && now - t0 < PENDING_MS) busy = true;
        else fx.drops.delete(id);
        continue;
      }

      const target = targets.get(id) ?? 0;
      let cur = offsets.current.get(id) ?? 0;
      cur = still ? target : cur + (target - cur) * ease;
      if (Math.abs(target - cur) < 5e-4) cur = target;
      else busy = true;
      obj.position.y = item.elevation + cur;
      if (cur === 0) offsets.current.delete(id);
      else offsets.current.set(id, cur);

      if (t0 !== undefined && !lift.active) {
        const k = (now - t0) / SPRING_MS;
        if (k >= 1 || still) { obj.scale.setScalar(1); fx.drops.delete(id); }
        else { obj.scale.setScalar(spring(Math.max(0, k))); busy = true; }
      }
    }
    if (busy) invalidate();
  });
}
