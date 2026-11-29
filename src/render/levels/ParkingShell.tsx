import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { Text } from '@react-three/drei';
import type { Building, Item } from '../../core/types';
import { useStore } from '../../core/store';
import { rad } from '../../core/geometry';
import { elevationFor, levelCount } from '../../core/levels';
import ItemModel from '../ItemModel';
import { buildDecks } from './decks';
import { ObjectSet } from '../site/outdoor/OutdoorObjects';
import { OBJECT_Y } from '../site/outdoor/models';

// A parking building on the site: an open multi-storey car park, decks and ramps in view, every parked car on its deck.

const PLINTH = 0.15;
/** Above this many vehicles the site draws them instanced. */
const MODELS_MAX = 300;
const noRaycast = () => {};

/** A full garage: identical vehicles share one instanced draw per model part, deck by deck. */
function Parked({ items }: { items: Item[] }) {
  const library = useStore(s => s.project.library);
  const decks = useMemo(() => {
    const by = new Map<number, Item[]>();
    for (const it of items) {
      const y = +it.elevation.toFixed(3);
      const list = by.get(y);
      if (list) list.push(it); else by.set(y, [it]);
    }
    return [...by];
  }, [items]);
  return <>{decks.map(([y, list]) => <ObjectSet key={y} objects={list} library={library} lift={y - OBJECT_Y} />)}</>;
}

export default function ParkingShell({ b, dark }: { b: Building; dark: boolean }) {
  const { hall, zones, items } = b.doc;
  const geo = useMemo(() => buildDecks(hall, zones, { parking: true, dark, site: { accent: b.color } }), [hall, zones, dark, b.color]);
  useEffect(() => () => { for (const g of Object.values(geo)) g?.dispose(); }, [geo]);
  const n = levelCount(hall);
  const top = elevationFor(n - 1, hall);
  const material = useMemo(() => ({
    body: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0 }),
    flat: new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }),
    marks: new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
  }), []);
  useEffect(() => () => { for (const m of Object.values(material)) m.dispose(); }, [material]);

  return (
    <group position-y={PLINTH}>
      {geo.body && <mesh geometry={geo.body} material={material.body} />}
      {geo.caps && <mesh geometry={geo.caps} material={material.flat} />}
      {geo.tops && <mesh geometry={geo.tops} material={material.flat} />}
      {geo.marks && <mesh geometry={geo.marks} material={material.marks} raycast={noRaycast} renderOrder={1} />}
      {items.length > MODELS_MAX ? <Parked items={items} /> : items.map(it => (
        <group key={it.id} position={[it.position.x, it.elevation, it.position.y]} rotation={[0, rad(it.rotation), 0]}>
          <ItemModel item={it} selected={false} hovered={false} />
        </group>
      ))}
      <Text position={[hall.width / 2, top + 0.5, hall.depth + 0.04]} fontSize={0.62} maxWidth={hall.width * 0.8} whiteSpace="nowrap"
        letterSpacing={0.08} color={b.color} anchorX="center" anchorY="middle" raycast={noRaycast}>
        {b.name.toUpperCase()}
      </Text>
    </group>
  );
}
