import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { Text } from '@react-three/drei';
import type { Building } from '../../core/types';
import { useStore } from '../../core/store';
import { rad } from '../../core/geometry';
import { elevationFor, levelCount } from '../../core/levels';
import { getAsset } from '../../catalog/catalog';
import ItemModel from '../ItemModel';
import { buildDecks } from './decks';

// A parking building on the site: an open multi-storey car park, decks and ramps in view, every parked car on its deck.

const PLINTH = 0.15;
/** Above this many vehicles the site shows them as simple blocks. */
const MODELS_MAX = 300;
const noRaycast = () => {};
const unitBox = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
const blockMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.55, metalness: 0.15 });

function Blocks({ b }: { b: Building }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const library = useStore(s => s.project.library);
  const items = b.doc.items;
  useLayoutEffect(() => {
    const m = ref.current;
    if (!m) return;
    const M = new THREE.Matrix4(), q = new THREE.Quaternion(), UP = new THREE.Vector3(0, 1, 0), c = new THREE.Color();
    items.forEach((it, i) => {
      M.compose(new THREE.Vector3(it.position.x, it.elevation, it.position.y), q.setFromAxisAngle(UP, rad(it.rotation)), new THREE.Vector3(it.size.w, it.size.h, it.size.d));
      m.setMatrixAt(i, M);
      m.setColorAt(i, c.set(it.color ?? getAsset(it.assetId, library)?.color ?? '#94a3b8'));
    });
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
    m.computeBoundingSphere();
  }, [items, library]);
  return <instancedMesh key={items.length} ref={ref} args={[unitBox, blockMat, items.length]} raycast={noRaycast} />;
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
      {items.length > MODELS_MAX ? <Blocks b={b} /> : items.map(it => (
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
