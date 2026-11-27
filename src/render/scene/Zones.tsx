import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { useStore } from '../../core/store';
import type { Zone } from '../../core/types';

function dashedOutline(zone: Zone, y: number) {
  const pts = zone.polygon.map(p => new THREE.Vector3(p.x, y, p.y));
  const line = new THREE.LineLoop(
    new THREE.BufferGeometry().setFromPoints(pts),
    new THREE.LineDashedMaterial({ color: '#eab308', dashSize: 0.45, gapSize: 0.3 }),
  );
  line.computeLineDistances();
  line.renderOrder = 4;
  return line;
}

function ZoneDecal({ zone, layer }: { zone: Zone; layer: number }) {
  const y = 0.008 + layer * 0.003;
  const geo = useMemo(() => {
    const g = new THREE.ShapeGeometry(new THREE.Shape(zone.polygon.map(p => new THREE.Vector2(p.x, p.y))));
    g.rotateX(Math.PI / 2); // shape x,y -> world x,z
    return g;
  }, [zone.polygon]);
  const edge = useMemo(() => (zone.kind === 'corridor' ? dashedOutline(zone, y + 0.002) : null), [zone, y]);
  useEffect(() => () => geo.dispose(), [geo]);
  useEffect(() => () => {
    if (!edge) return;
    edge.geometry.dispose();
    (edge.material as THREE.Material).dispose();
  }, [edge]);

  return (
    <>
      <mesh geometry={geo} position-y={y} renderOrder={2 + layer}>
        <meshBasicMaterial color={zone.color} transparent opacity={0.35} depthWrite={false} side={THREE.DoubleSide}
          polygonOffset polygonOffsetFactor={-1} polygonOffsetUnits={-1 - layer} toneMapped={false} />
      </mesh>
      {edge && <primitive object={edge} />}
    </>
  );
}

export default function Zones() {
  const zones = useStore(s => s.project.zones);
  return <group>{zones.map((z, i) => <ZoneDecal key={z.id} zone={z} layer={i} />)}</group>;
}
