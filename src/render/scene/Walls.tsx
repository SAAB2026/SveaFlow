import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Hall } from '../../core/types';
import { useStore } from '../../core/store';
import { lift, clamp01, easeInOut } from './lift';

/** Every wall as boxes split around its openings (with headers above), merged into one geometry. */
function buildWalls(hall: Hall): THREE.BufferGeometry | null {
  const parts: THREE.BufferGeometry[] = [];
  for (const w of hall.walls) {
    const dx = w.b.x - w.a.x, dy = w.b.y - w.a.y, L = Math.hypot(dx, dy);
    if (L < 0.01 || w.height <= 0) continue;
    const ux = dx / L, uy = dy / L, ext = w.thickness / 2, tol = w.thickness / 2 + 0.05;
    const along = (p: { x: number; y: number }) => (p.x - w.a.x) * ux + (p.y - w.a.y) * uy;
    const off = (p: { x: number; y: number }) => (p.x - w.a.x) * uy - (p.y - w.a.y) * ux;
    const box = (s0: number, s1: number, y0: number, y1: number) => {
      const len = s1 - s0, h = y1 - y0;
      if (len < 0.005 || h < 0.005) return;
      const g = new THREE.BoxGeometry(len, h, w.thickness);
      g.rotateY(Math.atan2(-uy, ux));
      const sm = (s0 + s1) / 2;
      g.translate(w.a.x + ux * sm, y0 + h / 2, w.a.y + uy * sm);
      parts.push(g);
    };

    const cuts: { s0: number; s1: number; h: number }[] = [];
    for (const o of hall.openings) {
      if (Math.abs(off(o.a)) > tol || Math.abs(off(o.b)) > tol) continue;
      const sa = along(o.a), sb = along(o.b);
      const s0 = Math.max(-ext, Math.min(sa, sb)), s1 = Math.min(L + ext, Math.max(sa, sb));
      if (s1 - s0 < 0.05) continue;
      cuts.push({ s0, s1, h: Math.min(o.height, w.height) });
    }
    cuts.sort((p, q) => p.s0 - q.s0);

    let s = -ext;
    for (const c of cuts) {
      if (c.s0 > s) box(s, c.s0, 0, w.height);
      box(Math.max(s, c.s0), c.s1, c.h, w.height);
      s = Math.max(s, c.s1);
    }
    box(s, L + ext, 0, w.height);
  }
  if (!parts.length) return null;
  const merged = mergeGeometries(parts, false);
  parts.forEach(p => p.dispose());
  return merged;
}

export default function Walls() {
  const hall = useStore(s => s.project.hall);
  const view = useStore(s => s.view);
  const xray = useStore(s => s.xray);
  const dark = useStore(s => s.theme === 'dark');
  const geo = useMemo(() => buildWalls(hall), [hall]);
  const edges = useMemo(() => (geo ? new THREE.EdgesGeometry(geo, 25) : null), [geo]);
  useEffect(() => () => { geo?.dispose(); edges?.dispose(); }, [geo, edges]);

  const group = useRef<THREE.Group>(null);
  const lifted = useRef(false);
  useFrame(() => {
    const g = group.current;
    if (!g) return;
    if (lift.active) {
      g.scale.y = Math.max(0.002, easeInOut(clamp01((lift.t - 0.16) / 0.5)));
      lifted.current = true;
    } else if (lifted.current) {
      g.scale.y = 1;
      lifted.current = false;
    }
  });

  if (!geo || !edges) return null;
  const plan = view === 'plan', walk = view === 'walk';
  const opacity = walk || plan ? 1 : xray ? 0.14 : 0.35;
  const see = opacity < 1;
  const color = plan ? (dark ? '#64748b' : '#4b5563') : dark ? '#3a4458' : '#dfe3ea';

  return (
    <group ref={group}>
      <mesh geometry={geo} renderOrder={see ? 8 : 0}>
        <meshLambertMaterial key={see ? 'see' : 'solid'} color={color} transparent={see} opacity={opacity} depthWrite={!see} />
      </mesh>
      {!walk && (
        <lineSegments geometry={edges}>
          <lineBasicMaterial color={dark ? '#8a97ad' : '#7d8896'} transparent opacity={plan ? 0.9 : 0.5} />
        </lineSegments>
      )}
    </group>
  );
}
