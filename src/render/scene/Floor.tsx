import { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { useStore } from '../../core/store';
import type { Underlay } from '../../core/types';
import { lift, clamp01 } from './lift';
import { patchLookFlat } from '../look/patchLook';

const PALETTE = {
  light: { floor: '#eceae6', side: '#d8d4cc', ground: '#e3e1dc', grid: '#4a4540', gridOp: 0.07, drop: 0.2 },
  dark: { floor: '#1b1f28', side: '#12151c', ground: '#141821', grid: '#c8d0dc', gridOp: 0.05, drop: 0.5 },
};
const SLAB = 0.06;
const DROP = 1.6; // metres of soft drop shadow around the hall

/** One LineSegments for the whole 1 m grid, inside the hall only. */
function buildGrid(w: number, d: number) {
  const pos: number[] = [];
  for (let i = 1; i < w - 1e-6; i++) pos.push(i, 0, 0, i, 0, d);
  for (let j = 1; j < d - 1e-6; j++) pos.push(0, 0, j, w, 0, j);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  return g;
}

let fade: THREE.CanvasTexture | null = null;
/** Radial white-to-black mask: the ground melts into the backdrop. */
function radialFade() {
  if (fade) return fade;
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
  g.addColorStop(0, '#fff'); g.addColorStop(0.28, '#fff'); g.addColorStop(0.62, '#555'); g.addColorStop(1, '#000');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  fade = new THREE.CanvasTexture(c);
  return fade;
}

/** Blurred rectangle mask the size of the hall plus a soft margin, drawn with a canvas shadow. */
function dropMask(w: number, d: number) {
  const W = w + DROP * 2, D = d + DROP * 2, px = 256 / W;
  const c = document.createElement('canvas');
  c.width = 256; c.height = Math.max(16, Math.round(D * px));
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, c.width, c.height);
  const big = 4000;
  ctx.shadowColor = '#fff';
  ctx.shadowBlur = DROP * 0.55 * px;
  ctx.shadowOffsetX = big;
  ctx.fillStyle = '#fff';
  ctx.fillRect(DROP * px * 0.75 - big, DROP * px * 0.75, (w + DROP * 0.5) * px, (d + DROP * 0.5) * px);
  return new THREE.CanvasTexture(c);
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
  const plan = useStore(s => s.view === 'plan');
  const pal = PALETTE[useStore(s => s.theme)];
  const grid = useMemo(() => buildGrid(hall.width, hall.depth), [hall.width, hall.depth]);
  const drop = useMemo(() => dropMask(hall.width, hall.depth), [hall.width, hall.depth]);
  useEffect(() => () => grid.dispose(), [grid]);
  useEffect(() => () => drop.dispose(), [drop]);
  const cx = hall.width / 2, cz = hall.depth / 2;
  const groundSize = (Math.max(hall.width, hall.depth) + 24) * 2.8;

  return (
    <group>
      <mesh rotation-x={-Math.PI / 2} position={[cx, -SLAB - 0.002, cz]} renderOrder={-3} raycast={() => {}}>
        <planeGeometry args={[groundSize, groundSize]} />
        <meshBasicMaterial color={pal.ground} alphaMap={radialFade()} transparent depthWrite={false} toneMapped={false} />
      </mesh>
      <mesh rotation-x={-Math.PI / 2} position={[cx, -SLAB - 0.001, cz]} renderOrder={-2} raycast={() => {}}>
        <planeGeometry args={[hall.width + DROP * 2, hall.depth + DROP * 2]} />
        <meshBasicMaterial color="#000000" alphaMap={drop} transparent opacity={pal.drop} depthWrite={false} toneMapped={false} />
      </mesh>
      <mesh name="floor" position={[cx, -SLAB / 2, cz]} raycast={() => {}}>
        <boxGeometry args={[hall.width, SLAB, hall.depth]} />
        <meshBasicMaterial attach="material-0" color={pal.side} toneMapped={false} />
        <meshBasicMaterial attach="material-1" color={pal.side} toneMapped={false} />
        <meshBasicMaterial attach="material-2" color={pal.floor} toneMapped={false} />
        <meshBasicMaterial attach="material-3" color={pal.side} toneMapped={false} />
        <meshBasicMaterial attach="material-4" color={pal.side} toneMapped={false} />
        <meshBasicMaterial attach="material-5" color={pal.side} toneMapped={false} />
      </mesh>
      <lineSegments geometry={grid} position-y={0.002} renderOrder={1} raycast={() => {}}>
        <lineBasicMaterial color={pal.grid} transparent opacity={plan ? pal.gridOp * 1.3 : pal.gridOp} depthWrite={false} toneMapped={false}
          ref={(m: THREE.LineBasicMaterial | null) => { if (m) patchLookFlat(m); }} />
      </lineSegments>
      {underlay && <UnderlayPlane u={underlay} />}
    </group>
  );
}
