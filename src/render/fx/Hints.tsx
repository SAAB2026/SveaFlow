import { useMemo, useRef, type CSSProperties } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { Html, Line } from '@react-three/drei';
import { rad } from '../../core/geometry';
import { reducedMotion, usePlaceFx } from './state';

// Small in-world hints shared by the hall and site interaction layers.

export const ACCENT = '#0b5fff';
export const VALID = '#16a34a';
export const WARN = '#e11d48';
export const noRaycast = () => {};

export interface Plate { x: number; y: number; rot: number; w: number; d: number }

const plateGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
const edgeGeo = new THREE.BufferGeometry().setFromPoints(
  [[-0.5, -0.5], [0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [0.5, 0.5], [-0.5, 0.5], [-0.5, 0.5], [-0.5, -0.5]].map(([x, z]) => new THREE.Vector3(x, 0, z)),
);
const plateMat = (color: string) => new THREE.MeshBasicMaterial({
  color, transparent: true, opacity: 0.25, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
});
const PLATE = { ok: plateMat(VALID), bad: plateMat(WARN) };
const EDGE = {
  ok: new THREE.LineBasicMaterial({ color: VALID, transparent: true, opacity: 0.8, depthWrite: false }),
  bad: new THREE.LineBasicMaterial({ color: WARN, transparent: true, opacity: 0.85, depthWrite: false }),
};

/** Footprint tint, padded so a rim stays visible around an opaque object seen from above. */
export function FootPlate({ p, bad, pad = 0.08, y = 0.012 }: { p: Plate; bad: boolean; pad?: number; y?: number }) {
  return (
    <group position={[p.x, y, p.y]} rotation-y={rad(p.rot)} scale={[p.w + 2 * pad, 1, p.d + 2 * pad]}>
      <mesh geometry={plateGeo} material={bad ? PLATE.bad : PLATE.ok} raycast={noRaycast} renderOrder={1} />
      <lineSegments geometry={edgeGeo} material={bad ? EDGE.bad : EDGE.ok} raycast={noRaycast} renderOrder={1} />
    </group>
  );
}

let blobTex: THREE.CanvasTexture | null = null;
function blob() {
  if (blobTex || typeof document === 'undefined') return blobTex;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(32, 32, 4, 32, 32, 32);
  g.addColorStop(0, 'rgba(0,0,0,0.55)');
  g.addColorStop(0.55, 'rgba(0,0,0,0.25)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  blobTex = new THREE.CanvasTexture(c);
  return blobTex;
}

/** Soft shadow under a lifted object that spreads out as it rises. */
export function CarryShadow({ p, spread = 0.5 }: { p: Plate; spread?: number }) {
  const g = useRef<THREE.Group>(null);
  const t0 = useRef(performance.now());
  const map = useMemo(blob, []);
  useFrame(({ invalidate }) => {
    if (!g.current) return;
    const k = reducedMotion() ? 1 : Math.min(1, (performance.now() - t0.current) / 200);
    const e = 1 - Math.pow(1 - k, 3);
    g.current.scale.set((p.w + spread * 2 * e) * 1.15, 1, (p.d + spread * 2 * e) * 1.15);
    if (k < 1) invalidate();
  });
  return (
    <group ref={g} position={[p.x, 0.006, p.y]} rotation-y={rad(p.rot)}>
      <mesh geometry={plateGeo} raycast={noRaycast} renderOrder={0}>
        <meshBasicMaterial map={map} transparent opacity={0.55} depthWrite={false} />
      </mesh>
    </group>
  );
}

/** Curved arrow beside the held object saying it can be turned; a one-time label teaches the wheel. */
export function RotateHint({ x, y, r, color = ACCENT }: { x: number; y: number; r: number; color?: string }) {
  const taught = usePlaceFx(s => s.taught);
  const { arc, head, mid } = useMemo(() => {
    const a0 = rad(28), a1 = rad(118), n = 24;
    // CCW from above: plan angle a maps to world (cos a, -sin a) on X/Z.
    const at = (a: number, rr = r): [number, number, number] => [Math.cos(a) * rr, 0.05, -Math.sin(a) * rr];
    const arc = Array.from({ length: n + 1 }, (_, k) => at(a0 + ((a1 - a0) * k) / n));
    const s = Math.max(0.12, r * 0.09);
    const tip = at(a1 + s / r * 1.4), l = at(a1, r - s * 0.75), rr = at(a1, r + s * 0.75);
    const head = new THREE.BufferGeometry();
    head.setAttribute('position', new THREE.Float32BufferAttribute([...tip, ...l, ...rr], 3));
    return { arc, head, mid: at((a0 + a1) / 2, r + s * 2.2) };
  }, [r]);
  return (
    <group position={[x, 0, y]}>
      <Line points={arc} color={color} lineWidth={2.5} transparent opacity={0.85} depthTest={false} renderOrder={3} />
      <mesh geometry={head} raycast={noRaycast} renderOrder={3}>
        <meshBasicMaterial color={color} transparent opacity={0.85} side={THREE.DoubleSide} depthTest={false} />
      </mesh>
      {!taught && (
        <Html position={mid} center style={{ pointerEvents: 'none' }} zIndexRange={[20, 0]}>
          <div style={tag(color)}>Scroll to rotate</div>
        </Html>
      )}
    </group>
  );
}

export const tag = (bg: string): CSSProperties => ({
  font: '600 11px Inter, system-ui, sans-serif', color: '#fff', background: bg, padding: '2px 6px',
  borderRadius: 6, whiteSpace: 'nowrap',
});
