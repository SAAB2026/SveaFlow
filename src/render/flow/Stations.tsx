import { useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { Billboard, Text } from '@react-three/drei';
import type { Vec2 } from '../../core/types';
import { coinGeometry, poleGeometry, rimGeometry } from './assets';

export interface Coin { at: Vec2; y: number; color: string; n: number }

const m4 = new THREE.Matrix4();
const v3 = new THREE.Vector3();
const s3 = new THREE.Vector3();
const qI = new THREE.Quaternion();
const col = new THREE.Color();

/** Step numbers as floating coins on thin poles at each station port. Coins face the camera. */
export default function Stations({ coins }: { coins: Coin[] }) {
  const n = coins.length;
  const coinRef = useRef<THREE.InstancedMesh>(null);
  const rimRef = useRef<THREE.InstancedMesh>(null);
  const poleRef = useRef<THREE.InstancedMesh>(null);
  const mats = useMemo(() => ({
    coin: new THREE.MeshLambertMaterial({ emissive: '#ffffff', emissiveIntensity: 0.12 }),
    rim: new THREE.MeshLambertMaterial({ color: '#ffffff', emissive: '#ffffff', emissiveIntensity: 0.35 }),
    pole: new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.85 }),
  }), []);

  useLayoutEffect(() => {
    const c = coinRef.current, p = poleRef.current;
    if (!c || !p) return;
    coins.forEach((k, i) => {
      col.set(k.color);
      c.setColorAt(i, col);
      p.setColorAt(i, col);
      m4.compose(v3.set(k.at.x, 0.03, k.at.y), qI, s3.set(1, Math.max(0.05, k.y - 0.2), 1));
      p.setMatrixAt(i, m4);
    });
    if (c.instanceColor) c.instanceColor.needsUpdate = true;
    if (p.instanceColor) p.instanceColor.needsUpdate = true;
    p.instanceMatrix.needsUpdate = true;
  }, [coins, n]);

  const lastQ = useRef(new THREE.Quaternion(2, 0, 0, 0));
  const lastCoins = useRef<Coin[] | null>(null);
  useFrame(({ camera }) => {
    const c = coinRef.current, r = rimRef.current;
    if (!c || !r) return;
    if (lastCoins.current === coins && lastQ.current.equals(camera.quaternion)) return;
    lastQ.current.copy(camera.quaternion);
    lastCoins.current = coins;
    coins.forEach((k, i) => {
      m4.compose(v3.set(k.at.x, k.y, k.at.y), camera.quaternion, s3.set(1, 1, 1));
      c.setMatrixAt(i, m4);
      r.setMatrixAt(i, m4);
    });
    c.instanceMatrix.needsUpdate = true;
    r.instanceMatrix.needsUpdate = true;
  });

  if (!n) return null;
  return (
    <group name="flow-stations">
      <instancedMesh key={`p${n}`} ref={poleRef} args={[poleGeometry(), mats.pole, n]} frustumCulled={false} />
      <instancedMesh key={`c${n}`} ref={coinRef} args={[coinGeometry(), mats.coin, n]} frustumCulled={false} />
      <instancedMesh key={`r${n}`} ref={rimRef} args={[rimGeometry(), mats.rim, n]} frustumCulled={false} />
      {coins.map((k, i) => (
        <Billboard key={i} position={[k.at.x, k.y, k.at.y]}>
          <Text position={[0, -0.005, 0.03]} fontSize={0.17} color="#ffffff" anchorX="center" anchorY="middle"
            outlineWidth={0.006} outlineColor={k.color}>
            {String(k.n)}
          </Text>
        </Billboard>
      ))}
    </group>
  );
}
