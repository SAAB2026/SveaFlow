import { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { useStore } from '../../core/store';
import type { Underlay } from '../../core/types';
import { lift, clamp01 } from './lift';

const PALETTE = {
  light: { ground: '#dde2e9', slab: '#f3f3f0', minor: '#e6e7e5', major: '#cdd1d6' },
  dark: { ground: '#10141c', slab: '#1a1f2a', minor: '#212837', major: '#2f3748' },
};

/** One LineSegments for the whole grid: 0.5 m lines faint, whole metres stronger. */
function buildGrid(w: number, d: number, minorHex: string, majorHex: string) {
  const minor = new THREE.Color(minorHex), major = new THREE.Color(majorHex);
  const pos: number[] = [], col: number[] = [];
  const push = (x0: number, z0: number, x1: number, z1: number, c: THREE.Color) => {
    pos.push(x0, 0, z0, x1, 0, z1);
    col.push(c.r, c.g, c.b, c.r, c.g, c.b);
  };
  const nx = Math.floor(w / 0.5 + 1e-6), nz = Math.floor(d / 0.5 + 1e-6);
  for (let i = 0; i <= nx; i++) push(i * 0.5, 0, i * 0.5, d, i % 2 === 0 ? major : minor);
  for (let j = 0; j <= nz; j++) push(0, j * 0.5, w, j * 0.5, j % 2 === 0 ? major : minor);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return g;
}

function UnderlayPlane({ u }: { u: Underlay }) {
  const invalidate = useThree(s => s.invalidate);
  const [tex, setTex] = useState<THREE.Texture | null>(null);
  const mesh = useRef<THREE.Mesh>(null);
  const mat = useRef<THREE.MeshBasicMaterial>(null);

  useEffect(() => {
    let alive = true;
    new THREE.TextureLoader().load(u.url, t => {
      if (!alive) { t.dispose(); return; }
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 4;
      setTex(t);
      invalidate();
    }, undefined, () => {});
    return () => { alive = false; };
  }, [u.url, invalidate]);
  useEffect(() => () => tex?.dispose(), [tex]);

  useFrame(() => {
    if (!mesh.current || !mat.current) return;
    // During the lift the drawing shows strongly, then settles back to the user's opacity.
    const o = lift.active ? 0.9 + (u.opacity - 0.9) * clamp01((lift.t - 0.15) / 0.45) : u.opacity;
    mat.current.opacity = o;
    mesh.current.visible = o > 0.005;
  });

  if (!tex) return null;
  return (
    <mesh ref={mesh} rotation-x={-Math.PI / 2} position={[u.origin.x + u.widthM / 2, 0.005, u.origin.y + u.heightM / 2]} renderOrder={1}>
      <planeGeometry args={[u.widthM, u.heightM]} />
      <meshBasicMaterial ref={mat} map={tex} transparent opacity={u.opacity} depthWrite={false} toneMapped={false} />
    </mesh>
  );
}

export default function Floor() {
  const hall = useStore(s => s.project.hall);
  const underlay = useStore(s => s.project.underlay);
  const pal = PALETTE[useStore(s => s.theme)];
  const grid = useMemo(() => buildGrid(hall.width, hall.depth, pal.minor, pal.major), [hall.width, hall.depth, pal]);
  useEffect(() => () => grid.dispose(), [grid]);
  const cx = hall.width / 2, cz = hall.depth / 2;

  return (
    <group>
      <mesh rotation-x={-Math.PI / 2} position={[cx, -0.08, cz]}>
        <planeGeometry args={[800, 800]} />
        <meshLambertMaterial color={pal.ground} />
      </mesh>
      <mesh position={[cx, -0.04, cz]}>
        <boxGeometry args={[hall.width, 0.08, hall.depth]} />
        <meshLambertMaterial color={pal.slab} />
      </mesh>
      <lineSegments geometry={grid} position-y={0.002}>
        <lineBasicMaterial vertexColors />
      </lineSegments>
      {underlay && <UnderlayPlane u={underlay} />}
    </group>
  );
}
