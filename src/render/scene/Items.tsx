import { useMemo, useRef, type ComponentType } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { useStore } from '../../core/store';
import { rad } from '../../core/geometry';
import type { Item } from '../../core/types';
import ItemModelImpl from '../ItemModel';
import Interaction from '../Interaction';
import { lift, clamp01, easeOutBack } from './lift';

type ItemModelProps = { item: Item; selected: boolean; hovered: boolean; ghost?: boolean };
const ItemModel = ItemModelImpl as unknown as ComponentType<ItemModelProps>;

export default function Items() {
  const items = useStore(s => s.project.items);
  const selection = useStore(s => s.selection);
  const hover = useStore(s => s.hover);
  const ghost = useStore(s => s.ghost);
  const hall = useStore(s => s.project.hall);
  const group = useRef<THREE.Group>(null);
  const lifted = useRef(false);

  useFrame(() => {
    const g = group.current;
    if (!g || (!lift.active && !lifted.current)) return;
    const reach = Math.hypot(hall.width, hall.depth) || 1;
    for (const child of g.children) {
      if (!child.userData.itemId) continue;
      // Items rise one after another, nearest the plan origin first.
      const start = 0.3 + (0.4 * Math.hypot(child.position.x, child.position.z)) / reach;
      child.scale.y = lift.active ? Math.max(0.01, easeOutBack(clamp01((lift.t - start) / 0.26))) : 1;
    }
    lifted.current = lift.active;
  });

  const nodes = useMemo(() => {
    const sel = new Set(selection);
    return items.map(it => (
      <group key={it.id} userData={{ itemId: it.id }} position={[it.position.x, it.elevation, it.position.y]} rotation={[0, rad(it.rotation), 0]}>
        <ItemModel item={it} selected={sel.has(it.id)} hovered={hover === it.id} />
      </group>
    ));
  }, [items, selection, hover]);

  return (
    <>
      <Interaction>
        <group ref={group}>{nodes}</group>
      </Interaction>
      {ghost && (
        <group>
          {ghost.items.map(it => (
            <group key={it.id} position={[it.position.x, it.elevation, it.position.y]} rotation={[0, rad(it.rotation), 0]}>
              <ItemModel item={it} selected={false} hovered={false} ghost />
            </group>
          ))}
        </group>
      )}
    </>
  );
}
