import { useRef } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { fx } from './state';

const DURATION = 480;
const geo = new THREE.RingGeometry(0.9, 1, 64).rotateX(-Math.PI / 2);
const noRaycast = () => {};

/** One reusable floor ring that expands and fades after a drop. */
export default function DropRing() {
  const mesh = useRef<THREE.Mesh>(null);
  const mat = useRef<THREE.MeshBasicMaterial>(null);
  const shown = useRef<number>(0);

  useFrame(({ invalidate }) => {
    const m = mesh.current, r = fx.ring;
    if (!m || !mat.current) return;
    if (!r) { m.visible = false; return; }
    const k = (performance.now() - r.t0) / DURATION;
    if (k >= 1) { fx.ring = null; m.visible = false; invalidate(); return; }
    if (shown.current !== r.t0) { mat.current.color.set(r.color); shown.current = r.t0; }
    const e = 1 - Math.pow(1 - k, 3);
    m.visible = true;
    m.position.set(r.x, 0.02, r.y);
    m.scale.setScalar(r.r * (0.75 + 0.55 * e));
    mat.current.opacity = 0.5 * (1 - k);
    invalidate();
  });

  return (
    <mesh ref={mesh} geometry={geo} visible={false} raycast={noRaycast} renderOrder={2}>
      <meshBasicMaterial ref={mat} transparent opacity={0} depthWrite={false} />
    </mesh>
  );
}
