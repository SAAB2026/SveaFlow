import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { scuffTexture, wearTexture } from './assets';
import type { WearRaster } from './bridge';

// The floor (or road) worn where the day's traffic runs: clear when quiet, scuffed when busy, darker when crowded.

const TONE = {
  hall: { busy: '#8a7a68', crowded: '#5b4a3c', busyA: 0.2, crowdedA: 0.38 },
  site: { busy: '#6f6658', crowded: '#3f3a33', busyA: 0.22, crowdedA: 0.42 },
};

export default function Wear({ raster, y, tone }: { raster: WearRaster; y: number; tone: keyof typeof TONE }) {
  const tex = useMemo(() => wearTexture(raster.levels, raster.w, raster.h, TONE[tone]), [raster, tone]);
  const W = raster.w * raster.cell, H = raster.h * raster.cell;
  const scuff = useMemo(() => {
    const t = scuffTexture().clone();
    t.repeat.set(W / 1.6, H / 1.6); // one noise tile per 1.6 m
    t.needsUpdate = true;
    return t;
  }, [W, H]);
  const mat = useMemo(() => new THREE.MeshBasicMaterial({
    map: tex, alphaMap: scuff, transparent: true, depthWrite: false, toneMapped: false, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  }), [tex, scuff]);
  useEffect(() => () => { tex.dispose(); mat.dispose(); scuff.dispose(); }, [tex, mat, scuff]);

  // Plane in XZ: texture row 0 (raster y = 0, plan north) at the far edge, so flipY stays off and v runs with plan y.
  return (
    <mesh
      position={[raster.origin.x + W / 2, y, raster.origin.y + H / 2]}
      rotation={[Math.PI / 2, 0, 0]}
      scale={[W, H, 1]}
      material={mat}
      renderOrder={1}
      raycast={() => null}
    >
      <planeGeometry args={[1, 1]} />
    </mesh>
  );
}
