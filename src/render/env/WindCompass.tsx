import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useThree } from '@react-three/fiber';
import type { ClimateSummary } from '../../core/types';
import { compassToSite } from '../../env/geo';
import { wedgeGeometry } from './geom';
import { letterTex, noRaycast } from './frame';

// Floating wind rose: 16 petals x 4 speed bands, stacked so calm air sits on top in the middle and strong wind
// spreads out underneath. One instanced mesh. Petals point to where the wind comes from.

export const BAND_COLORS = ['#cfe3ff', '#7cb4ff', '#2f6fed', '#173a8f'];
const COLD_COLOR = '#67d8f0';

export default function WindRose({ climate, northDeg, centre, R, y, cold = false }: {
  climate: ClimateSummary; northDeg: number; centre: THREE.Vector3; R: number; y: number; cold?: boolean;
}) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const invalidate = useThree(s => s.invalidate);
  const geo = useMemo(() => wedgeGeometry(((2 * Math.PI) / 16) * 0.84), []);
  const mat = useMemo(() => new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0, transparent: true, opacity: 0.94 }), []);
  useEffect(() => () => { geo.dispose(); mat.dispose(); }, [geo, mat]);

  // Band stack per sector: cumulative share, calm first.
  const cells = useMemo(() => {
    const out: { sector: number; band: number; r: number }[] = [];
    if (cold) {
      const rose = climate.coldWindRose ?? [];
      const max = Math.max(1e-6, ...rose);
      rose.forEach((v, i) => { if (v > 0) out.push({ sector: i, band: 0, r: v / max }); });
      return out;
    }
    const rose = climate.windRose ?? [];
    const cum = rose.map(row => row.reduce<number[]>((a, v) => { a.push((a[a.length - 1] ?? 0) + v); return a; }, []));
    const max = Math.max(1e-6, ...cum.map(c => c[c.length - 1] ?? 0));
    cum.forEach((c, i) => c.forEach((v, k) => { if ((rose[i][k] ?? 0) > 0) out.push({ sector: i, band: k, r: v / max }); }));
    return out;
  }, [climate, cold]);

  const th = R * 0.035;
  useLayoutEffect(() => {
    const m = ref.current;
    if (!m) return;
    const o = new THREE.Object3D(), c = new THREE.Color();
    cells.forEach((cell, i) => {
      const bearing = cell.sector * 22.5;
      o.position.set(0, cold ? 0 : (3 - cell.band) * th, 0);
      o.rotation.set(0, -((bearing + northDeg) * Math.PI) / 180, 0);
      const r = Math.max(cell.r * R, R * 0.02);
      o.scale.set(r, th, r);
      o.updateMatrix();
      m.setMatrixAt(i, o.matrix);
      m.setColorAt(i, c.set(cold ? COLD_COLOR : BAND_COLORS[cell.band]));
    });
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
    m.computeBoundingSphere();
    invalidate();
  }, [cells, northDeg, R, th, cold, invalidate]);

  const disc = useMemo(() => new THREE.CircleGeometry(R * 1.08, 64).rotateX(-Math.PI / 2), [R]);
  const ring = useMemo(() => new THREE.RingGeometry(R * 1.07, R * 1.1, 96).rotateX(-Math.PI / 2), [R]);
  useEffect(() => () => { disc.dispose(); ring.dispose(); }, [disc, ring]);
  const north = compassToSite(0, 1, northDeg);
  const letters: [string, number, number][] = [['N', north.x, north.y], ['E', -north.y, north.x], ['S', -north.x, -north.y], ['W', north.y, -north.x]];

  return (
    <group position={[centre.x, y, centre.z]}>
      <mesh geometry={disc} raycast={noRaycast} position={[0, -0.05, 0]}>
        <meshBasicMaterial color={cold ? '#e0f7ff' : '#ffffff'} transparent opacity={0.35} depthWrite={false} side={THREE.DoubleSide} />
      </mesh>
      <mesh geometry={ring} raycast={noRaycast}>
        <meshBasicMaterial color={cold ? COLD_COLOR : '#2f6fed'} transparent opacity={0.55} depthWrite={false} side={THREE.DoubleSide} />
      </mesh>
      <instancedMesh key={cells.length} ref={ref} args={[geo, mat, Math.max(1, cells.length)]} raycast={noRaycast} />
      {letters.map(([ch, x, z]) => (
        <sprite key={ch} position={[x * R * 1.22, th * 2, z * R * 1.22]} scale={[R * 0.13, R * 0.13, 1]} raycast={noRaycast}>
          <spriteMaterial map={letterTex(ch)} transparent depthWrite={false} toneMapped={false} />
        </sprite>
      ))}
    </group>
  );
}
